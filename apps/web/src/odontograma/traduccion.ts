/**
 * Capa de traducción entre el contrato de la API y el motor del odontograma. Lógica pura, sin
 * three.js: la usan el 3D, el resumen 2D y el guardado.
 *
 *   - API → motor: los hallazgos vigentes (filas con id, `hallazgo_dental`) se vuelven el
 *     `EstadoOdontograma` que dibuja el motor (`car`, `ext`, `per`, `mk`, `rea`, `mov` por diente).
 *   - motor → API: un toque (`CambioOdontograma` de `reglas.ts`, con su cambio principal y sus
 *     `efectos`) se vuelve el cuerpo de `POST /pacientes/:id/odontograma/cambios`: `cerrar` son los
 *     ids de los hallazgos vigentes que el toque quita (también los que quita por efecto: «ausente»
 *     limpia caries, extracción y periodontal; otra clase en la misma cara reemplaza la caries;
 *     movilidad sube de grado cerrando el anterior; «sano» quita todo) y `agregar` los nuevos.
 *
 * Un diente tiene a lo sumo un hallazgo vigente por «clave» (la base lo hace cumplir): una caries
 * por cara y uno de cada otro tipo. Con eso alcanza para encontrar el id de lo que se quita.
 */
import type {
  CambioOdontograma as CuerpoCambio,
  Cara,
  ClaseBlack,
  EstadoHallazgo,
  Hallazgo,
  NuevoHallazgo,
  TipoHallazgo,
} from '@conecta/shared';
import {
  TIPO_DE_MARCADOR,
  conEstado,
  esFdiValido,
  estaSano,
  marcadorDeTipo,
  normM,
  type EstadoOdontograma,
  type MarcaDiente,
} from './motor/modelo.js';
import type { CambioHallazgo, CambioOdontograma as EventoToque } from './motor/reglas.js';

/** Lo mínimo de un hallazgo para ubicarlo dentro de su diente. */
interface ConClave {
  tipo: TipoHallazgo;
  cara?: Cara | null | undefined;
}

/** «caries:O», «movilidad», «ausente»… Un hallazgo vigente por clave y por diente. */
export function claveHallazgo(h: ConClave): string {
  return h.tipo === 'caries' ? `caries:${h.cara ?? '?'}` : h.tipo;
}

/** Hallazgos vigentes agrupados por diente (fdi numérico), en el orden en que llegaron. */
export function porDiente(hallazgos: readonly Hallazgo[]): Map<number, Hallazgo[]> {
  const m = new Map<number, Hallazgo[]>();
  for (const h of hallazgos) {
    const lista = m.get(h.fdi);
    if (lista) lista.push(h);
    else m.set(h.fdi, [h]);
  }
  return m;
}

/**
 * Un diente del motor a partir de sus hallazgos vigentes (`null` = sano). Lo que el motor no sabe
 * representar (una caries sin cara o sin clase) se ignora: la base no lo deja guardar.
 */
export function marcaDeHallazgos(hallazgos: readonly Hallazgo[]): MarcaDiente | null {
  const m: MarcaDiente = { car: [], ext: false, per: false, mk: [], rea: [], mov: 0 };
  for (const h of hallazgos) {
    const hecho = h.estado === 'realizado';
    switch (h.tipo) {
      case 'caries': {
        if (!h.cara || !h.claseBlack) break;
        const cara = h.cara;
        m.car = m.car.filter((l) => l.cara !== cara);
        m.car.push({ cl: h.claseBlack, cara });
        if (hecho) m.rea.push(`car:${cara}`);
        break;
      }
      case 'extraccion_indicada':
        m.ext = true;
        if (hecho) m.rea.push('ext');
        break;
      case 'periodontal':
        m.per = true;
        if (hecho) m.rea.push('per');
        break;
      default: {
        const id = marcadorDeTipo(h.tipo);
        if (!id) break;
        if (!m.mk.includes(id)) m.mk.push(id);
        if (id === 'movilidad') m.mov = h.gradoMovilidad ?? 1;
        if (hecho && conEstado(id)) m.rea.push(id);
      }
    }
  }
  const n = normM(m);
  return estaSano(n) ? null : n;
}

/** Hallazgos vigentes (de cualquier dentición) → estado del motor. */
export function estadoDeHallazgos(hallazgos: readonly Hallazgo[]): EstadoOdontograma {
  const out: EstadoOdontograma = {};
  for (const [fdi, lista] of porDiente(hallazgos)) {
    if (!esFdiValido(fdi)) continue;
    const m = marcaDeHallazgos(lista);
    if (m) out[String(fdi)] = m;
  }
  return out;
}

/** Un cambio «agregar» del motor → hallazgo nuevo del contrato. */
export function nuevoDeCambio(c: CambioHallazgo): NuevoHallazgo {
  const caries = c.tipo === 'caries';
  return {
    tipo: c.tipo,
    cara: caries ? (c.cara ?? null) : null,
    claseBlack: caries ? (c.clase ?? null) : null,
    gradoMovilidad: c.tipo === 'movilidad' ? (c.grado ?? 1) : null,
    estado: c.tipo === 'ausente' ? null : (c.estado ?? 'por_realizar'),
    nota: null,
    reabre: null,
  };
}

/**
 * Un hallazgo que se cerró, vuelto a abrir igual (deshacer). Con `reabre` la API copia quién y
 * cuándo lo detectó y lo realizó, y lo audita como restauración.
 */
export function nuevoDeHallazgo(h: Hallazgo): NuevoHallazgo {
  return {
    tipo: h.tipo,
    cara: h.tipo === 'caries' ? h.cara : null,
    claseBlack: h.tipo === 'caries' ? h.claseBlack : null,
    gradoMovilidad: h.tipo === 'movilidad' ? h.gradoMovilidad : null,
    estado: h.tipo === 'ausente' ? null : (h.estado ?? 'por_realizar'),
    nota: h.nota,
    reabre: h.id,
  };
}

/**
 * Un toque del motor → cuerpo de `POST /pacientes/:id/odontograma/cambios`. `vigentes` son los
 * hallazgos vigentes de ESE diente, con los ids que conoce la pantalla. Devuelve `null` si no hay
 * nada para mandar (lo que el toque quita ya no está vigente y no agrega nada).
 */
export function cuerpoDelToque(
  evento: EventoToque,
  vigentes: readonly Hallazgo[],
  turnoId: string | null = null,
): CuerpoCambio | null {
  const fdi = Number(evento.fdi);
  const delDiente = vigentes.filter((h) => h.fdi === fdi);
  const cerrar: string[] = [];
  const agregar: NuevoHallazgo[] = [];
  for (const c of [evento, ...evento.efectos]) {
    if (c.accion === 'agregar') {
      agregar.push(nuevoDeCambio(c));
      continue;
    }
    const clave = claveHallazgo(c);
    for (const h of delDiente)
      if (claveHallazgo(h) === clave && !cerrar.includes(h.id)) cerrar.push(h.id);
  }
  if (!cerrar.length && !agregar.length) return null;
  return { fdi, cerrar, agregar, turnoId };
}

/** Un hallazgo tal como se ve (vigente o recién marcado, todavía sin id). */
export interface HallazgoVisible {
  fdi: number;
  tipo: TipoHallazgo;
  cara: Cara | null;
  claseBlack: ClaseBlack | null;
  gradoMovilidad: number | null;
  /** `null` solo para «ausente». */
  estado: EstadoHallazgo | null;
}

/** El estado que dibuja el motor como lista de hallazgos (resumen 2D, conteos, lista por tipo). */
export function hallazgosDeEstado(estado: EstadoOdontograma): HallazgoVisible[] {
  const out: HallazgoVisible[] = [];
  const fdis = Object.keys(estado)
    .map(Number)
    .filter((f) => esFdiValido(f))
    .sort((a, b) => a - b);
  for (const fdi of fdis) {
    const m = normM(estado[String(fdi)]);
    const est = (clave: string): EstadoHallazgo =>
      m.rea.includes(clave) ? 'realizado' : 'por_realizar';
    const base = { fdi, cara: null, claseBlack: null, gradoMovilidad: null };
    for (const l of m.car)
      out.push({
        ...base,
        tipo: 'caries',
        cara: l.cara,
        claseBlack: l.cl,
        estado: est(`car:${l.cara}`),
      });
    if (m.ext) out.push({ ...base, tipo: 'extraccion_indicada', estado: est('ext') });
    if (m.per) out.push({ ...base, tipo: 'periodontal', estado: est('per') });
    for (const id of m.mk) {
      out.push({
        ...base,
        tipo: TIPO_DE_MARCADOR[id],
        gradoMovilidad: id === 'movilidad' ? m.mov : null,
        estado: conEstado(id) ? est(id) : null,
      });
    }
  }
  return out;
}
