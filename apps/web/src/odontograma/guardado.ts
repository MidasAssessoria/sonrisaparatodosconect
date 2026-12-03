/**
 * Guardado optimista del odontograma. Lógica sin React (se prueba sola) que la pantalla lee con
 * `useSyncExternalStore`.
 *
 *   - Cada toque se ve al instante: lo que se dibuja es lo confirmado por la API con el resultado
 *     de los toques pendientes encima (`marca` del evento del motor).
 *   - Los toques de un mismo diente se encolan en orden: el cuerpo de cada pedido se arma recién
 *     cuando le toca, con los ids que devolvió el pedido anterior (un toque que quita lo que el
 *     anterior acaba de marcar necesita el id nuevo). Dientes distintos van en paralelo.
 *   - 409 con `actual`: el diente pasa a lo que quedó guardado, se descartan los toques que
 *     seguían en la cola de ese diente (estaban pensados sobre otro estado) y se avisa.
 *   - Cualquier otro error (red caída, 403, 500…): el diente vuelve a lo confirmado, se descartan
 *     los toques pendientes de ese diente y se avisa cuántos. Ningún toque se pierde sin aviso.
 *   - Deshacer: el último toque guardado se revierte con el cambio inverso (cerrar lo que abrió y
 *     volver a abrir con `reabre` lo que cerró, conservando quién y cuándo). Nada se borra:
 *     quedan las vigencias en la base.
 *   - El estado de un hallazgo (por realizar / realizado) pasa por la misma cola del diente; su 409
 *     con `actual` se trata igual que el de un toque.
 */
import type {
  CambioOdontograma as CuerpoCambio,
  EstadoHallazgo,
  Hallazgo,
  ResultadoCambioOdontograma,
} from '@conecta/shared';
import { ErrorConflictoOdontograma } from '../api/errores.js';
import type { EstadoOdontograma, MarcaDiente } from './motor/modelo.js';
import type { CambioOdontograma as EventoToque } from './motor/reglas.js';
import {
  cuerpoDelToque,
  estadoDeHallazgos,
  marcaDeHallazgos,
  nuevoDeHallazgo,
} from './traduccion.js';

/** Lo que el guardado necesita de la API (ya atado al paciente). */
export interface ApiGuardado {
  cambiar(cuerpo: CuerpoCambio): Promise<ResultadoCambioOdontograma>;
  cambiarEstado(hallazgoId: string, estado: EstadoHallazgo): Promise<Hallazgo>;
}

export interface OpcionesGuardado {
  /** Después de cada pedido que salió bien (o de un 409): todos los hallazgos confirmados. */
  alConfirmar?: (hallazgos: Hallazgo[]) => void;
  /** Toques que se pueden deshacer (los más viejos se olvidan). */
  maxDeshacer?: number;
}

/** Algo que la persona tiene que saber (el texto lo arma la pantalla, en su idioma). */
export type Aviso =
  | {
      tipo: 'conflicto';
      fdi: number;
      /** Toques de ese diente que no se guardaron (el que chocó y los que esperaban detrás). */
      descartados: number;
      mensaje: string;
    }
  | { tipo: 'error'; fdi: number; descartados: number; mensaje: string }
  | { tipo: 'deshecho'; fdi: number }
  | { tipo: 'estado'; fdi: number; estado: EstadoHallazgo };

export interface Instantanea {
  /** Lo que se dibuja: lo confirmado con los toques pendientes encima. */
  estado: EstadoOdontograma;
  /** Hallazgos vigentes confirmados por la API (con id). */
  hallazgos: readonly Hallazgo[];
  /** Pedidos en curso o en cola. */
  pendientes: number;
  /** Dientes con pedidos en curso o en cola. */
  dientesPendientes: ReadonlySet<number>;
  puedeDeshacer: boolean;
  /** Último aviso (`id` cambia con cada uno, para volver a anunciarlo). */
  aviso: (Aviso & { id: number }) | null;
}

interface Resultado {
  vigentes: Hallazgo[];
  cerrados: Hallazgo[];
  agregados: Hallazgo[];
}

interface Operacion {
  tipo: 'toque' | 'deshacer' | 'estado';
  fdi: number;
  /** Cómo queda el diente si se guarda (lo que se dibuja mientras tanto). */
  marca: MarcaDiente | null;
  /** Arma y manda el pedido con los vigentes confirmados de ese momento. `null` = nada que mandar. */
  ejecutar: (vigentes: Hallazgo[]) => Promise<Resultado | null>;
  /** Para deshacer: si el pedido falla sin conflicto, el toque sigue deshaciéndose después. */
  alFallar?: () => void;
  avisoAlGuardar?: Aviso;
}

interface Paso {
  fdi: number;
  cerrados: Hallazgo[];
  agregados: Hallazgo[];
}

/** Los hallazgos que abrió un cambio, según los ids que responde la API (`abiertos`). */
const abiertosDe = (r: ResultadoCambioOdontograma): Hallazgo[] =>
  r.abiertos.flatMap((id) => r.hallazgos.filter((h) => h.id === id));

const mismosIds = (a: readonly Hallazgo[], b: readonly Hallazgo[]) =>
  a.length === b.length && a.every((h) => b.some((x) => x.id === h.id));

export class GuardadoOdontograma {
  private confirmados: Hallazgo[];
  private readonly colas = new Map<number, Operacion[]>();
  private readonly enCurso = new Set<number>();
  private historia: Paso[] = [];
  private aviso: (Aviso & { id: number }) | null = null;
  private idAviso = 0;
  private inst: Instantanea;
  private readonly oyentes = new Set<() => void>();
  private readonly api: ApiGuardado;
  private readonly op: OpcionesGuardado;

  constructor(hallazgos: readonly Hallazgo[], api: ApiGuardado, op: OpcionesGuardado = {}) {
    this.confirmados = [...hallazgos];
    this.api = api;
    this.op = op;
    this.inst = this.calcular();
  }

  /* ---------- para useSyncExternalStore ---------- */

  readonly suscribir = (fn: () => void): (() => void) => {
    this.oyentes.add(fn);
    return () => this.oyentes.delete(fn);
  };

  readonly instantanea = (): Instantanea => this.inst;

  /* ---------- acciones ---------- */

  /** Un toque del motor (3D o marcado 2D): se ve ya y se guarda en la cola de su diente. */
  tocar(evento: EventoToque, turnoId: string | null = null): void {
    const fdi = Number(evento.fdi);
    this.encolar({
      tipo: 'toque',
      fdi,
      marca: evento.marca,
      ejecutar: async (vigentes) => {
        const cuerpo = cuerpoDelToque(evento, vigentes, turnoId);
        if (!cuerpo) return null;
        const r = await this.api.cambiar(cuerpo);
        return {
          vigentes: r.hallazgos,
          cerrados: vigentes.filter((h) => cuerpo.cerrar.includes(h.id)),
          agregados: abiertosDe(r),
        };
      },
    });
  }

  /** Deshace el último toque guardado. Espera a que no haya nada pendiente. */
  deshacer(): boolean {
    if (!this.inst.puedeDeshacer) return false;
    const paso = this.historia.pop();
    if (!paso) return false;
    const { fdi, cerrados, agregados } = paso;
    const idsAgregados = new Set(agregados.map((h) => h.id));
    const quedan = this.vigentesDe(fdi).filter((h) => !idsAgregados.has(h.id));
    this.encolar({
      tipo: 'deshacer',
      fdi,
      marca: marcaDeHallazgos([...quedan, ...cerrados]),
      ejecutar: async (vigentes) => {
        const r = await this.api.cambiar({
          fdi,
          cerrar: agregados.map((h) => h.id),
          agregar: cerrados.map(nuevoDeHallazgo),
          turnoId: null,
        });
        return {
          vigentes: r.hallazgos,
          cerrados: vigentes.filter((h) => idsAgregados.has(h.id)),
          agregados: abiertosDe(r),
        };
      },
      // Sin conflicto (p. ej. sin conexión), el toque sigue ahí: se puede volver a deshacer.
      alFallar: () => this.historia.push(paso),
      avisoAlGuardar: { tipo: 'deshecho', fdi },
    });
    return true;
  }

  /** Por realizar ↔ realizado de un hallazgo vigente confirmado (ficha del diente). */
  cambiarEstado(hallazgoId: string, estado: EstadoHallazgo): boolean {
    const h = this.confirmados.find((x) => x.id === hallazgoId);
    if (!h || h.tipo === 'ausente' || h.estado === estado) return false;
    const fdi = h.fdi;
    const otros = this.vigentesDe(fdi).map((x) => (x.id === hallazgoId ? { ...x, estado } : x));
    this.encolar({
      tipo: 'estado',
      fdi,
      marca: marcaDeHallazgos(otros),
      ejecutar: async (vigentes) => {
        const nuevo = await this.api.cambiarEstado(hallazgoId, estado);
        return {
          vigentes: vigentes.map((x) => (x.id === hallazgoId ? nuevo : x)),
          cerrados: [],
          agregados: [],
        };
      },
      avisoAlGuardar: { tipo: 'estado', fdi, estado },
    });
    return true;
  }

  /**
   * Datos nuevos de la API (otra carga del odontograma). Solo se toman los dientes sin pedidos en
   * curso; un diente que cambió por fuera ya no se puede deshacer.
   */
  sincronizar(hallazgos: readonly Hallazgo[]): void {
    const nuevos = new Map<number, Hallazgo[]>();
    for (const h of hallazgos) nuevos.set(h.fdi, [...(nuevos.get(h.fdi) ?? []), h]);
    const fdis = new Set([...nuevos.keys(), ...this.confirmados.map((h) => h.fdi)]);
    let cambio = false;
    for (const fdi of fdis) {
      if (this.colas.get(fdi)?.length) continue;
      const antes = this.vigentesDe(fdi);
      const despues = nuevos.get(fdi) ?? [];
      const igual =
        mismosIds(antes, despues) &&
        antes.every((h) => despues.find((x) => x.id === h.id)?.estado === h.estado);
      if (igual) continue;
      this.reemplazarDiente(fdi, despues);
      this.historia = this.historia.filter((p) => p.fdi !== fdi);
      cambio = true;
    }
    if (cambio) this.actualizar();
  }

  /** Cierra el aviso visible. */
  descartarAviso(): void {
    if (!this.aviso) return;
    this.aviso = null;
    this.actualizar();
  }

  /* ---------- cola ---------- */

  private vigentesDe(fdi: number): Hallazgo[] {
    return this.confirmados.filter((h) => h.fdi === fdi);
  }

  private reemplazarDiente(fdi: number, vigentes: readonly Hallazgo[]): void {
    this.confirmados = [
      ...this.confirmados.filter((h) => h.fdi !== fdi),
      ...vigentes.filter((h) => h.fdi === fdi),
    ];
  }

  private avisar(a: Aviso): void {
    this.aviso = { ...a, id: ++this.idAviso };
  }

  private encolar(o: Operacion): void {
    const cola = this.colas.get(o.fdi);
    if (cola) cola.push(o);
    else this.colas.set(o.fdi, [o]);
    this.actualizar();
    if (!this.enCurso.has(o.fdi)) void this.procesar(o.fdi);
  }

  private async procesar(fdi: number): Promise<void> {
    this.enCurso.add(fdi);
    try {
      for (;;) {
        const cola = this.colas.get(fdi);
        const o = cola?.[0];
        if (!cola || !o) break;
        const antes = this.vigentesDe(fdi);
        try {
          const r = await o.ejecutar(antes);
          cola.shift();
          if (r) {
            this.reemplazarDiente(fdi, r.vigentes);
            if (o.tipo === 'toque') {
              this.historia.push({ fdi, cerrados: r.cerrados, agregados: r.agregados });
              const max = this.op.maxDeshacer ?? 30;
              if (this.historia.length > max) this.historia.splice(0, this.historia.length - max);
            }
            this.op.alConfirmar?.([...this.confirmados]);
          }
          if (o.avisoAlGuardar) this.avisar(o.avisoAlGuardar);
        } catch (e) {
          const descartados = cola.length;
          cola.length = 0;
          if (e instanceof ErrorConflictoOdontograma) {
            this.reemplazarDiente(fdi, e.actual.hallazgos);
            this.historia = this.historia.filter((p) => p.fdi !== fdi);
            this.op.alConfirmar?.([...this.confirmados]);
            this.avisar({ tipo: 'conflicto', fdi, descartados, mensaje: e.message });
          } else {
            o.alFallar?.();
            const mensaje = e instanceof Error ? e.message : '';
            this.avisar({ tipo: 'error', fdi, descartados, mensaje });
          }
        }
        this.actualizar();
      }
    } finally {
      this.enCurso.delete(fdi);
      this.colas.delete(fdi);
    }
  }

  /* ---------- instantánea ---------- */

  private calcular(): Instantanea {
    const estado = estadoDeHallazgos(this.confirmados);
    const dientesPendientes = new Set<number>();
    let pendientes = 0;
    for (const [fdi, cola] of this.colas) {
      const ultima = cola[cola.length - 1];
      if (!ultima) continue;
      pendientes += cola.length;
      dientesPendientes.add(fdi);
      if (ultima.marca) estado[String(fdi)] = ultima.marca;
      else delete estado[String(fdi)];
    }
    return {
      estado,
      hallazgos: this.confirmados,
      pendientes,
      dientesPendientes,
      puedeDeshacer: pendientes === 0 && this.historia.length > 0,
      aviso: this.aviso,
    };
  }

  private actualizar(): void {
    this.inst = this.calcular();
    for (const fn of [...this.oyentes]) fn();
  }
}
