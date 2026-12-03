/**
 * Capa de traducción: hallazgos del contrato ↔ estado del motor, y toque del motor → cuerpo de
 * `POST /pacientes/:id/odontograma/cambios`, para cada regla del doc 12. Cada cuerpo se valida con
 * el esquema del contrato y se aplica en una API falsa con sus reglas: lo que queda vigente tiene
 * que ser exactamente lo que dibujó el motor.
 */
import {
  CARAS,
  CLASES_BLACK,
  cambioOdontogramaSchema,
  fdisDe,
  motivoClaseInvalida,
} from '@conecta/shared';
import { describe, expect, it } from 'vitest';
import { cariesDe, hallazgoDe, servidorOdontograma } from '../test/fabricas.js';
import {
  canon,
  info,
  normM,
  type ClaseElegida,
  type EstadoHallazgo,
  type EstadoOdontograma,
  type Herramienta,
} from './motor/modelo.js';
import {
  puntoDeCara,
  resolverToque,
  type CambioOdontograma as EventoToque,
  type PuntoCara,
} from './motor/reglas.js';
import {
  claveHallazgo,
  cuerpoDelToque,
  estadoDeHallazgos,
  hallazgosDeEstado,
  marcaDeHallazgos,
} from './traduccion.js';

// regiones: 0 oclusal/incisal · 1 mesial · 2 distal · 3 vestibular · 4 lingual/palatina
const OCLUSAL: PuntoCara = { reg: 0, t: 0.95, u: 0.1, w: 0.1 };

function tocar(
  estado: EstadoOdontograma,
  fdi: number,
  herramienta: Herramienta,
  op: { punto?: PuntoCara | null; estadoNuevo?: EstadoHallazgo; clase?: ClaseElegida } = {},
): EventoToque {
  const r = resolverToque(
    estado[String(fdi)],
    info(fdi),
    { fdi, cara: op.punto === undefined ? OCLUSAL : op.punto },
    { herramienta, estadoNuevo: op.estadoNuevo ?? 'por_realizar', clase: op.clase ?? 'auto' },
  );
  if (r.tipo !== 'cambio') throw new Error(`se esperaba un cambio: ${r.mensaje}`);
  return r.evento;
}

/**
 * Un toque de punta a punta: el motor lo resuelve sobre lo que dibuja, se traduce a un cuerpo
 * válido del contrato, la API falsa lo aplica y lo vigente vuelve a ser lo que mostró el motor.
 */
function toqueCompleto(
  api: ReturnType<typeof servidorOdontograma>,
  fdi: number,
  herramienta: Herramienta,
  op: Parameters<typeof tocar>[3] = {},
) {
  const antes = [...api.estado.vigentes];
  const ev = tocar(estadoDeHallazgos(antes), fdi, herramienta, op);
  const cuerpo = cuerpoDelToque(ev, antes);
  if (!cuerpo) throw new Error('el toque no generó pedido');
  expect(cambioOdontogramaSchema.safeParse(cuerpo).success).toBe(true);
  const r = api.aplicar(cuerpo);
  if (r.tipo !== 'ok') throw new Error(`la API falsa rechazó el cambio: ${JSON.stringify(r)}`);
  // los ids abiertos son los nuevos, en el orden de `agregar`
  expect(r.resultado.abiertos).toHaveLength(cuerpo.agregar.length);
  // lo vigente en la API es exactamente lo que dibujó el motor
  expect(canon(normM(estadoDeHallazgos(api.estado.vigentes)[String(fdi)]))).toBe(
    canon(normM(ev.marca)),
  );
  const cerrados = antes.filter((h) => cuerpo.cerrar.includes(h.id));
  return { ev, cuerpo, cerrados };
}

describe('API → motor: hallazgos vigentes a estado', () => {
  it('cada tipo va a su lugar del modelo del motor, con su estado de tratamiento', () => {
    const e = estadoDeHallazgos([
      cariesDe(36, 'O', 'I'),
      cariesDe(36, 'V', 'V', { estado: 'realizado' }),
      hallazgoDe({ fdi: 36, tipo: 'fistula' }),
      hallazgoDe({ fdi: 28, tipo: 'extraccion_indicada' }),
      hallazgoDe({ fdi: 31, tipo: 'periodontal', estado: 'realizado' }),
      hallazgoDe({ fdi: 31, tipo: 'movilidad', gradoMovilidad: 2 }),
      hallazgoDe({ fdi: 46, tipo: 'lesion_periapical' }),
      hallazgoDe({ fdi: 46, tipo: 'corona', estado: 'realizado' }),
      hallazgoDe({ fdi: 37, tipo: 'ausente' }),
      hallazgoDe({ fdi: 55, tipo: 'sellante' }),
    ]);
    expect(Object.keys(e).sort()).toEqual(['28', '31', '36', '37', '46', '55']);
    expect(e['36']).toEqual({
      car: [
        { cl: 'I', cara: 'O' },
        { cl: 'V', cara: 'V' },
      ],
      ext: false,
      per: false,
      mk: ['fistula'],
      rea: ['car:V'],
      mov: 0,
    });
    expect(e['28']).toMatchObject({ ext: true, rea: [] });
    expect(e['31']).toMatchObject({ per: true, mk: ['movilidad'], mov: 2, rea: ['per'] });
    expect(e['46']).toMatchObject({ mk: ['periapical', 'corona'], rea: ['corona'] });
    expect(e['37']).toMatchObject({ mk: ['ausente'], rea: [] });
    // las dos denticiones conviven en el mismo estado (el motor dibuja la que muestra)
    expect(e['55']).toMatchObject({ mk: ['sellante'] });
  });

  it('sin hallazgos el diente no figura; ida y vuelta por la lista visible da lo mismo', () => {
    expect(marcaDeHallazgos([])).toBeNull();
    const lista = [
      cariesDe(11, 'M', 'III'),
      hallazgoDe({ fdi: 11, tipo: 'fractura', estado: 'realizado' }),
      hallazgoDe({ fdi: 41, tipo: 'movilidad', gradoMovilidad: 3 }),
    ];
    const visibles = hallazgosDeEstado(estadoDeHallazgos(lista));
    expect(visibles).toEqual([
      {
        fdi: 11,
        tipo: 'caries',
        cara: 'M',
        claseBlack: 'III',
        gradoMovilidad: null,
        estado: 'por_realizar',
      },
      {
        fdi: 11,
        tipo: 'fractura',
        cara: null,
        claseBlack: null,
        gradoMovilidad: null,
        estado: 'realizado',
      },
      {
        fdi: 41,
        tipo: 'movilidad',
        cara: null,
        claseBlack: null,
        gradoMovilidad: 3,
        estado: 'por_realizar',
      },
    ]);
  });

  it('la clave de un hallazgo: una caries por cara y uno de cada otro tipo por diente', () => {
    expect(claveHallazgo(cariesDe(16, 'O', 'I'))).toBe('caries:O');
    expect(claveHallazgo(hallazgoDe({ fdi: 16, tipo: 'movilidad', gradoMovilidad: 1 }))).toBe(
      'movilidad',
    );
  });
});

describe('motor → API: un toque es un pedido atómico por diente (doc 12)', () => {
  it('caries: la clase de Black sale de la cara y nace con el estado del interruptor', () => {
    const api = servidorOdontograma();
    const { cuerpo } = toqueCompleto(api, 36, 'caries', { estadoNuevo: 'realizado' });
    expect(cuerpo).toEqual({
      fdi: 36,
      cerrar: [],
      agregar: [
        {
          tipo: 'caries',
          cara: 'O',
          claseBlack: 'I',
          gradoMovilidad: null,
          estado: 'realizado',
          nota: null,
          reabre: null,
        },
      ],
      turnoId: null,
    });
    // en un incisivo, la cara proximal da clase III (o IV con el ángulo incisal)
    const { cuerpo: c11 } = toqueCompleto(api, 11, 'caries', {
      punto: { reg: 1, t: 0.5, u: 0.5, w: 0 },
    });
    expect(c11.agregar[0]).toMatchObject({ tipo: 'caries', cara: 'M', claseBlack: 'III' });
  });

  it('caries: tocar de nuevo la misma clase la quita (cierra su hallazgo)', () => {
    const vieja = cariesDe(36, 'O', 'I');
    const api = servidorOdontograma([vieja]);
    const { cuerpo } = toqueCompleto(api, 36, 'caries');
    expect(cuerpo).toMatchObject({ cerrar: [vieja.id], agregar: [] });
    expect(api.estado.vigentes).toEqual([]);
    expect(api.estado.cerrados).toEqual([vieja]);
  });

  it('caries: otra clase en la misma cara cierra la anterior y abre la nueva (molar)', () => {
    // 36 con caries clase V en vestibular (tercio cervical); tocar la fosa vestibular da clase I
    const vieja = cariesDe(36, 'V', 'V');
    const otra = cariesDe(36, 'O', 'I');
    const api = servidorOdontograma([vieja, otra]);
    const { ev, cuerpo } = toqueCompleto(api, 36, 'caries', {
      punto: { reg: 3, t: 0.7, u: 0, w: 1 },
    });
    expect(ev).toMatchObject({ cara: 'V', clase: 'I', accion: 'agregar' });
    expect(cuerpo.cerrar).toEqual([vieja.id]);
    expect(cuerpo.agregar).toEqual([
      expect.objectContaining({ tipo: 'caries', cara: 'V', claseBlack: 'I' }),
    ]);
    // la caries de la otra cara sigue vigente
    expect(api.estado.vigentes.map((h) => h.id)).toContain(otra.id);
  });

  it('caries: una clase a mano que no corresponde al diente se rechaza sin pedido', () => {
    const r = resolverToque(
      undefined,
      info(11),
      { fdi: 11, cara: { reg: 1, t: 0.5, u: 0.5, w: 0 } },
      { herramienta: 'caries', estadoNuevo: 'por_realizar', clase: 'II' },
    );
    expect(r).toEqual({
      tipo: 'rechazo',
      fdi: '11',
      mensaje: 'La clase II es para premolares y molares',
    });
  });

  it('caries: reemplazo en la misma cara (el motor cierra la vieja como efecto)', () => {
    // 11 con caries III mesial; tocar la misma cara cerca del borde incisal da IV mesial
    const vieja = cariesDe(11, 'M', 'III');
    const api = servidorOdontograma([vieja]);
    const { ev, cuerpo } = toqueCompleto(api, 11, 'caries', {
      punto: { reg: 1, t: 0.9, u: 0.5, w: 0 },
    });
    expect(ev.efectos).toEqual([
      { tipo: 'caries', cara: 'M', clase: 'III', estado: 'por_realizar', accion: 'quitar' },
    ]);
    expect(cuerpo.cerrar).toEqual([vieja.id]);
    expect(cuerpo.agregar).toEqual([
      expect.objectContaining({ tipo: 'caries', cara: 'M', claseBlack: 'IV' }),
    ]);
  });

  it('movilidad: I → II → III → se quita, cerrando el grado anterior en cada toque', () => {
    const api = servidorOdontograma();
    const g1 = toqueCompleto(api, 31, 'movilidad', { punto: null, estadoNuevo: 'realizado' });
    expect(g1.cuerpo).toMatchObject({
      cerrar: [],
      agregar: [{ tipo: 'movilidad', gradoMovilidad: 1, estado: 'realizado' }],
    });
    const id1 = api.estado.vigentes[0]?.id;
    const g2 = toqueCompleto(api, 31, 'movilidad', { punto: null });
    // subir de grado conserva el estado del hallazgo anterior
    expect(g2.cuerpo).toMatchObject({
      cerrar: [id1],
      agregar: [{ tipo: 'movilidad', gradoMovilidad: 2, estado: 'realizado' }],
    });
    const id2 = api.estado.vigentes[0]?.id;
    const g3 = toqueCompleto(api, 31, 'movilidad', { punto: null });
    expect(g3.cuerpo).toMatchObject({ cerrar: [id2], agregar: [{ gradoMovilidad: 3 }] });
    const id3 = api.estado.vigentes[0]?.id;
    const quita = toqueCompleto(api, 31, 'movilidad', { punto: null });
    expect(quita.cuerpo).toMatchObject({ cerrar: [id3], agregar: [] });
    expect(api.estado.vigentes).toEqual([]);
    expect(api.estado.cerrados.map((h) => h.gradoMovilidad)).toEqual([1, 2, 3]);
  });

  it('«ausente» limpia caries, extracción y periodontal del diente (y no lleva estado)', () => {
    const caries = cariesDe(46, 'O', 'I');
    const ext = hallazgoDe({ fdi: 46, tipo: 'extraccion_indicada' });
    const per = hallazgoDe({ fdi: 46, tipo: 'periodontal' });
    const corona = hallazgoDe({ fdi: 46, tipo: 'corona' });
    const api = servidorOdontograma([caries, ext, per, corona]);
    const { cuerpo } = toqueCompleto(api, 46, 'ausente', {
      punto: null,
      estadoNuevo: 'realizado',
    });
    expect([...cuerpo.cerrar].sort()).toEqual([caries.id, ext.id, per.id].sort());
    expect(cuerpo.agregar).toEqual([
      {
        tipo: 'ausente',
        cara: null,
        claseBlack: null,
        gradoMovilidad: null,
        estado: null,
        nota: null,
        reabre: null,
      },
    ]);
    // la corona no se toca
    expect(api.estado.vigentes.map((h) => h.tipo).sort()).toEqual(['ausente', 'corona']);
  });

  it('extracción indicada limpia las caries del diente', () => {
    const c1 = cariesDe(26, 'O', 'I');
    const c2 = cariesDe(26, 'D', 'II');
    const api = servidorOdontograma([c1, c2]);
    const { cuerpo } = toqueCompleto(api, 26, 'extraccion_indicada', { punto: null });
    expect([...cuerpo.cerrar].sort()).toEqual([c1.id, c2.id].sort());
    expect(cuerpo.agregar).toEqual([
      expect.objectContaining({ tipo: 'extraccion_indicada', estado: 'por_realizar' }),
    ]);
  });

  it('la base no deja extracción indicada con caries vigentes: un cuerpo que lo intente choca', () => {
    const api = servidorOdontograma([cariesDe(26, 'O', 'I')]);
    const r = api.aplicar({
      fdi: 26,
      cerrar: [],
      agregar: [{ tipo: 'extraccion_indicada', estado: 'por_realizar' }],
    });
    expect(r).toEqual({ tipo: 'conflicto', fdi: 26 });
  });

  it('«sano» cierra todo lo vigente del diente y no abre nada', () => {
    const todos = [
      cariesDe(16, 'O', 'I'),
      hallazgoDe({ fdi: 16, tipo: 'sellante', estado: 'realizado' }),
      hallazgoDe({ fdi: 16, tipo: 'movilidad', gradoMovilidad: 2 }),
      hallazgoDe({ fdi: 16, tipo: 'periodontal' }),
    ];
    const otroDiente = hallazgoDe({ fdi: 17, tipo: 'corona' });
    const api = servidorOdontograma([...todos, otroDiente]);
    const { cuerpo } = toqueCompleto(api, 16, 'sano', { punto: null });
    expect([...cuerpo.cerrar].sort()).toEqual(todos.map((h) => h.id).sort());
    expect(cuerpo.agregar).toEqual([]);
    expect(api.estado.vigentes).toEqual([otroDiente]);
  });

  it('interruptor por diente: un segundo toque de un marcador lo quita', () => {
    const api = servidorOdontograma();
    toqueCompleto(api, 21, 'implante', { punto: null, estadoNuevo: 'realizado' });
    expect(api.estado.vigentes).toEqual([
      expect.objectContaining({ tipo: 'implante', estado: 'realizado' }),
    ]);
    const id = api.estado.vigentes[0]?.id;
    const { cuerpo } = toqueCompleto(api, 21, 'implante', { punto: null });
    expect(cuerpo).toMatchObject({ cerrar: [id], agregar: [] });
  });

  it('estado por realizar / realizado: cada hallazgo nuevo nace con el del interruptor', () => {
    for (const estadoNuevo of ['por_realizar', 'realizado'] as const) {
      const api = servidorOdontograma();
      for (const h of ['endodoncia', 'protesis', 'fistula', 'periodontal'] as const)
        toqueCompleto(api, 36, h, { punto: null, estadoNuevo });
      expect(api.estado.vigentes.map((h) => h.estado)).toEqual([
        estadoNuevo,
        estadoNuevo,
        estadoNuevo,
        estadoNuevo,
      ]);
    }
  });

  it('lo que el toque quita y ya no está vigente no se manda; sin nada que mandar, null', () => {
    const ev = tocar(estadoDeHallazgos([hallazgoDe({ fdi: 36, tipo: 'fistula' })]), 36, 'fistula', {
      punto: null,
    });
    expect(cuerpoDelToque(ev, [])).toBeNull();
  });

  it('el turno viaja en el pedido', () => {
    const ev = tocar({}, 36, 'sellante', { punto: null });
    const turno = '00000000-0000-4000-8000-000000000999';
    expect(cuerpoDelToque(ev, [], turno)?.turnoId).toBe(turno);
  });

  it('secuencia larga de toques sobre un diente: la API y el motor nunca se separan', () => {
    const api = servidorOdontograma();
    const pasos: [Herramienta, PuntoCara | null, ClaseElegida?][] = [
      ['caries', OCLUSAL],
      ['caries', { reg: 1, t: 0.5, u: 0.5, w: 0 }],
      ['caries', { reg: 3, t: 0.2, u: 0, w: 1 }],
      ['sellante', null],
      ['movilidad', null],
      ['movilidad', null],
      ['periodontal', null],
      ['caries', OCLUSAL],
      ['ausente', null],
      ['ausente', null],
      ['fractura', null],
      ['extraccion_indicada', null],
      ['caries', { reg: 2, t: 0.5, u: -0.5, w: 0 }, 'II'],
      ['sano', null],
    ];
    for (const [h, punto, clase] of pasos) {
      const e = estadoDeHallazgos(api.estado.vigentes);
      const r = resolverToque(
        e['46'],
        info(46),
        { fdi: 46, cara: punto },
        { herramienta: h, estadoNuevo: 'por_realizar', clase: clase ?? 'auto' },
      );
      if (r.tipo === 'rechazo') continue; // p. ej. caries en un diente marcado para extracción
      toqueCompleto(api, 46, h, { punto, ...(clase ? { clase } : {}) });
    }
    expect(api.estado.vigentes).toEqual([]);
  });
});

describe('marcado sin 3D: un toque sintético en el centro de la cara', () => {
  it('con la clase a mano da exactamente esa cara y esa clase, en todo diente y combinación válida', () => {
    let probadas = 0;
    for (const fdi of [...fdisDe('adulto'), ...fdisDe('temporal')])
      for (const cara of CARAS)
        for (const clase of CLASES_BLACK) {
          if (motivoClaseInvalida(fdi, cara, clase)) continue;
          const r = resolverToque(
            undefined,
            info(fdi),
            { fdi, cara: puntoDeCara(cara) },
            { herramienta: 'caries', estadoNuevo: 'por_realizar', clase },
          );
          expect(r.tipo, `${fdi} ${cara} ${clase}`).toBe('cambio');
          if (r.tipo === 'cambio') expect([r.evento.cara, r.evento.clase]).toEqual([cara, clase]);
          probadas++;
        }
    expect(probadas).toBeGreaterThan(200);
  });
});
