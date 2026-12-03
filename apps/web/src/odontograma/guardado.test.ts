/**
 * Guardado optimista: éxito, 409 con `actual`, error de red con reversión, cola de toques por
 * diente, deshacer y estado de un hallazgo. La API es la falsa de las fábricas (con las reglas del
 * contrato), pero cada respuesta se libera a mano para ver lo que pasa en el medio.
 */
import type { CambioOdontograma as CuerpoCambio, Hallazgo } from '@conecta/shared';
import { describe, expect, it, vi } from 'vitest';
import { ErrorConecta, ErrorConflictoOdontograma } from '../api/errores.js';
import { cariesDe, hallazgoDe, servidorOdontograma } from '../test/fabricas.js';
import { GuardadoOdontograma, type ApiGuardado } from './guardado.js';
import { info, type EstadoOdontograma, type Herramienta } from './motor/modelo.js';
import { resolverToque, type CambioOdontograma as EventoToque } from './motor/reglas.js';

const esperar = () => new Promise((r) => setTimeout(r, 0));

interface Llamada {
  tipo: 'cambiar' | 'estado';
  cuerpo: unknown;
  resolver: (v: unknown) => void;
  rechazar: (e: unknown) => void;
}

/** API cuyas respuestas se liberan a mano, aplicadas sobre la API falsa con reglas. */
function apiControlada(inicial: Hallazgo[] = []) {
  const servidor = servidorOdontograma(inicial);
  const llamadas: Llamada[] = [];
  const api: ApiGuardado = {
    cambiar: (cuerpo) =>
      new Promise((resolver, rechazar) =>
        llamadas.push({
          tipo: 'cambiar',
          cuerpo,
          resolver: resolver as (v: unknown) => void,
          rechazar,
        }),
      ),
    cambiarEstado: (id, estado) =>
      new Promise((resolver, rechazar) =>
        llamadas.push({
          tipo: 'estado',
          cuerpo: { id, estado },
          resolver: resolver as (v: unknown) => void,
          rechazar,
        }),
      ),
  };
  /** Responde la llamada `i` como lo haría la API (éxito o 409 con `actual`). */
  async function responder(i: number) {
    const l = llamadas[i];
    if (!l) throw new Error(`no hay llamada ${i}`);
    const conflicto = (fdi: number) =>
      new ErrorConflictoOdontograma('Otra persona cambió este diente.', {
        fdi,
        hallazgos: servidor.estado.vigentes.filter((h) => h.fdi === fdi),
      });
    if (l.tipo === 'estado') {
      const { id, estado } = l.cuerpo as { id: string; estado: Hallazgo['estado'] };
      const r = servidor.cambiarEstado(id, estado);
      if ('estado' in r && r.estado === 409) {
        const cerrado = servidor.estado.cerrados.find((h) => h.id === id) as Hallazgo;
        l.rechazar(conflicto(cerrado.fdi));
      } else l.resolver(r.cuerpo);
    } else {
      const r = servidor.aplicar(l.cuerpo);
      if (r.tipo === 'conflicto') l.rechazar(conflicto(r.fdi));
      else if (r.tipo === 'invalido') l.rechazar(new ErrorConecta('datos_invalidos', r.mensaje));
      else l.resolver(r.resultado);
    }
    await esperar();
  }
  async function fallar(i: number, e: unknown = sinRed()) {
    llamadas[i]?.rechazar(e);
    await esperar();
  }
  return { api, servidor, llamadas, responder, fallar };
}

const sinRed = () =>
  new ErrorConecta(
    'sin_conexion',
    'No pudimos conectar con el servidor. Revisá tu conexión y probá de nuevo.',
  );

function toque(
  estado: EstadoOdontograma,
  fdi: number,
  herramienta: Herramienta,
  cara: { reg: number; t: number; u: number; w: number } | null = null,
): EventoToque {
  const r = resolverToque(
    estado[String(fdi)],
    info(fdi),
    { fdi, cara },
    { herramienta, estadoNuevo: 'por_realizar' },
  );
  if (r.tipo !== 'cambio') throw new Error(r.mensaje);
  return r.evento;
}
const OCLUSAL = { reg: 0, t: 0.95, u: 0, w: 0 };

describe('GuardadoOdontograma', () => {
  it('éxito: el toque se ve al instante, se guarda y queda para deshacer', async () => {
    const a = apiControlada();
    const alConfirmar = vi.fn();
    const g = new GuardadoOdontograma([], a.api, { alConfirmar });
    const oyente = vi.fn();
    g.suscribir(oyente);

    g.tocar(toque(g.instantanea().estado, 36, 'caries', OCLUSAL));
    // se ve ya, antes de que responda la API
    expect(g.instantanea().estado['36']?.car).toEqual([{ cl: 'I', cara: 'O' }]);
    expect(g.instantanea().pendientes).toBe(1);
    expect(g.instantanea().dientesPendientes.has(36)).toBe(true);
    expect(g.instantanea().puedeDeshacer).toBe(false);
    expect(oyente).toHaveBeenCalled();
    expect(a.llamadas).toHaveLength(1);
    expect(a.llamadas[0]?.cuerpo).toMatchObject({ fdi: 36, cerrar: [] });

    await a.responder(0);
    const inst = g.instantanea();
    expect(inst.pendientes).toBe(0);
    expect(inst.hallazgos).toEqual([
      expect.objectContaining({ fdi: 36, tipo: 'caries', cara: 'O', claseBlack: 'I' }),
    ]);
    expect(inst.estado['36']?.car).toEqual([{ cl: 'I', cara: 'O' }]);
    expect(inst.puedeDeshacer).toBe(true);
    expect(inst.aviso).toBeNull();
    expect(alConfirmar).toHaveBeenLastCalledWith(inst.hallazgos);
  });

  it('cola: los toques al mismo diente salen en orden y el segundo usa el id que devolvió el primero', async () => {
    const a = apiControlada();
    const g = new GuardadoOdontograma([], a.api);
    g.tocar(toque(g.instantanea().estado, 36, 'caries', OCLUSAL));
    // segundo toque igual: sobre lo que se ve, quita la caries recién marcada
    g.tocar(toque(g.instantanea().estado, 36, 'caries', OCLUSAL));
    // tercero: fístula en el mismo diente
    g.tocar(toque(g.instantanea().estado, 36, 'fistula'));
    // otro diente: sale en paralelo, sin esperar al 36
    g.tocar(toque(g.instantanea().estado, 11, 'corona'));
    expect(g.instantanea().estado['36']).toMatchObject({ car: [], mk: ['fistula'] });
    expect(g.instantanea().pendientes).toBe(4);
    expect(a.llamadas.map((l) => (l.cuerpo as CuerpoCambio).fdi)).toEqual([36, 11]);

    await a.responder(0);
    const idCaries = g.instantanea().hallazgos.find((h) => h.tipo === 'caries')?.id;
    expect(idCaries).toBeDefined();
    // recién ahora sale el segundo del 36, con el id nuevo
    expect(a.llamadas[2]?.cuerpo).toMatchObject({ fdi: 36, cerrar: [idCaries], agregar: [] });
    await a.responder(2);
    expect(a.llamadas[3]?.cuerpo).toMatchObject({ fdi: 36, agregar: [{ tipo: 'fistula' }] });
    await a.responder(3);
    await a.responder(1);
    const inst = g.instantanea();
    expect(inst.pendientes).toBe(0);
    expect(inst.hallazgos.map((h) => `${h.fdi}:${h.tipo}`).sort()).toEqual([
      '11:corona',
      '36:fistula',
    ]);
    expect(a.servidor.estado.vigentes.map((h) => h.id).sort()).toEqual(
      inst.hallazgos.map((h) => h.id).sort(),
    );
  });

  it('409 con actual: el diente pasa a lo guardado, se descartan sus toques en cola y se avisa', async () => {
    const vieja = cariesDe(36, 'O', 'I');
    const a = apiControlada([vieja]);
    const g = new GuardadoOdontograma([vieja], a.api);
    g.tocar(toque(g.instantanea().estado, 11, 'corona'));
    // quita la caries (cierra `vieja`) y después marca sellante
    g.tocar(toque(g.instantanea().estado, 36, 'caries', OCLUSAL));
    g.tocar(toque(g.instantanea().estado, 36, 'sellante'));
    expect(g.instantanea().estado['36']).toMatchObject({ car: [], mk: ['sellante'] });

    // otra persona cambió el 36 en el medio: cerró la caries y marcó una fractura
    const fractura = hallazgoDe({ fdi: 36, tipo: 'fractura' });
    a.servidor.estado.vigentes = [fractura];
    await a.responder(1);
    const inst = g.instantanea();
    expect(inst.estado['36']).toMatchObject({ car: [], mk: ['fractura'] });
    expect(inst.hallazgos).toEqual([fractura]);
    expect(inst.aviso).toMatchObject({ tipo: 'conflicto', fdi: 36, descartados: 2 });
    // el sellante que esperaba detrás no salió
    expect(a.llamadas).toHaveLength(2);
    expect(inst.dientesPendientes.has(36)).toBe(false);
    // el otro diente sigue su camino
    expect(inst.dientesPendientes.has(11)).toBe(true);
    await a.responder(0);
    expect(g.instantanea().estado['11']).toMatchObject({ mk: ['corona'] });
  });

  it('error de red: el diente vuelve a lo confirmado, se descartan sus toques y se avisa con el motivo', async () => {
    const vieja = cariesDe(36, 'O', 'I');
    const a = apiControlada([vieja]);
    const g = new GuardadoOdontograma([vieja], a.api);
    g.tocar(toque(g.instantanea().estado, 36, 'ausente'));
    g.tocar(toque(g.instantanea().estado, 36, 'corona'));
    expect(g.instantanea().estado['36']).toMatchObject({ car: [], mk: ['ausente', 'corona'] });

    await a.fallar(0);
    const inst = g.instantanea();
    // revertido: la caries de antes, sin ausente ni corona
    expect(inst.estado['36']).toMatchObject({ car: [{ cl: 'I', cara: 'O' }], mk: [] });
    expect(inst.hallazgos).toEqual([vieja]);
    expect(inst.pendientes).toBe(0);
    expect(inst.aviso).toMatchObject({
      tipo: 'error',
      fdi: 36,
      descartados: 2,
      mensaje: expect.stringContaining('Revisá tu conexión') as unknown,
    });
    expect(a.llamadas).toHaveLength(1);
    // el aviso queda hasta que se cierra
    g.descartarAviso();
    expect(g.instantanea().aviso).toBeNull();
  });

  it('deshacer: manda el cambio inverso (cierra lo que abrió, reabre lo que cerró)', async () => {
    const caries = cariesDe(46, 'O', 'I', {
      estado: 'realizado',
      nota: 'Obturada en 2025',
      detectadoEn: '2025-03-10T13:00:00Z',
      detectadoPor: 'Dr. Esteban Rojas',
      realizadoEn: '2025-04-02T14:00:00Z',
      realizadoPor: 'Dr. Esteban Rojas',
    });
    const per = hallazgoDe({ fdi: 46, tipo: 'periodontal' });
    const a = apiControlada([caries, per]);
    const g = new GuardadoOdontograma([caries, per], a.api);
    g.tocar(toque(g.instantanea().estado, 46, 'ausente'));
    await a.responder(0);
    const ausente = g.instantanea().hallazgos.find((h) => h.tipo === 'ausente') as Hallazgo;
    expect(g.instantanea().puedeDeshacer).toBe(true);

    expect(g.deshacer()).toBe(true);
    // se ve ya como antes
    expect(g.instantanea().estado['46']).toMatchObject({
      car: [{ cl: 'I', cara: 'O' }],
      per: true,
      mk: [],
      rea: ['car:O'],
    });
    expect(g.instantanea().puedeDeshacer).toBe(false);
    const cuerpo = a.llamadas[1]?.cuerpo as CuerpoCambio;
    expect(cuerpo.cerrar).toEqual([ausente.id]);
    expect(cuerpo.agregar).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tipo: 'caries',
          cara: 'O',
          claseBlack: 'I',
          estado: 'realizado',
          nota: 'Obturada en 2025',
          reabre: caries.id,
        }),
        expect.objectContaining({ tipo: 'periodontal', estado: 'por_realizar', reabre: per.id }),
      ]),
    );
    await a.responder(1);
    const inst = g.instantanea();
    expect(inst.aviso).toMatchObject({ tipo: 'deshecho', fdi: 46 });
    // nada se borró: son hallazgos nuevos (otro id) y lo cerrado quedó en la API
    expect(inst.hallazgos.map((h) => h.tipo).sort()).toEqual(['caries', 'periodontal']);
    expect(inst.hallazgos.some((h) => h.id === caries.id)).toBe(false);
    // `reabre` conserva quién y cuándo lo detectó y lo realizó
    expect(inst.hallazgos.find((h) => h.tipo === 'caries')).toMatchObject({
      detectadoEn: '2025-03-10T13:00:00Z',
      detectadoPor: 'Dr. Esteban Rojas',
      realizadoEn: '2025-04-02T14:00:00Z',
      realizadoPor: 'Dr. Esteban Rojas',
    });
    expect(a.servidor.estado.cerrados.map((h) => h.tipo).sort()).toEqual([
      'ausente',
      'caries',
      'periodontal',
    ]);
    // deshacer no se deshace
    expect(inst.puedeDeshacer).toBe(false);
  });

  it('deshacer sin conexión: el toque sigue y se puede volver a deshacer', async () => {
    const a = apiControlada();
    const g = new GuardadoOdontograma([], a.api);
    g.tocar(toque(g.instantanea().estado, 21, 'implante'));
    await a.responder(0);
    g.deshacer();
    expect(g.instantanea().estado['21']).toBeUndefined();
    await a.fallar(1);
    expect(g.instantanea().estado['21']).toMatchObject({ mk: ['implante'] });
    expect(g.instantanea().aviso).toMatchObject({ tipo: 'error', fdi: 21, descartados: 1 });
    expect(g.instantanea().puedeDeshacer).toBe(true);
  });

  it('deshacer espera a que no haya nada pendiente y apila: deshace del último al primero', async () => {
    const a = apiControlada();
    const g = new GuardadoOdontograma([], a.api);
    g.tocar(toque(g.instantanea().estado, 11, 'corona'));
    expect(g.deshacer()).toBe(false);
    await a.responder(0);
    g.tocar(toque(g.instantanea().estado, 12, 'corona'));
    await a.responder(1);
    g.deshacer();
    expect((a.llamadas[2]?.cuerpo as CuerpoCambio).fdi).toBe(12);
    await a.responder(2);
    g.deshacer();
    expect((a.llamadas[3]?.cuerpo as CuerpoCambio).fdi).toBe(11);
    await a.responder(3);
    expect(g.instantanea().hallazgos).toEqual([]);
    expect(g.instantanea().puedeDeshacer).toBe(false);
  });

  it('un 409 olvida lo que se podía deshacer en ese diente', async () => {
    const a = apiControlada();
    const g = new GuardadoOdontograma([], a.api);
    g.tocar(toque(g.instantanea().estado, 36, 'corona'));
    await a.responder(0);
    // otra persona cierra la corona; el toque siguiente (quitarla) choca
    a.servidor.estado.vigentes = [];
    g.tocar(toque(g.instantanea().estado, 36, 'corona'));
    await a.responder(1);
    expect(g.instantanea().aviso).toMatchObject({ tipo: 'conflicto', descartados: 1 });
    expect(g.instantanea().puedeDeshacer).toBe(false);
  });

  it('estado de un hallazgo: se ve ya, pasa por la cola del diente y se revierte si falla', async () => {
    const caries = cariesDe(16, 'O', 'I');
    const ausente = hallazgoDe({ fdi: 17, tipo: 'ausente' });
    const a = apiControlada([caries, ausente]);
    const g = new GuardadoOdontograma([caries, ausente], a.api);
    // «ausente» no tiene estado
    expect(g.cambiarEstado(ausente.id, 'realizado')).toBe(false);
    expect(g.cambiarEstado(caries.id, 'realizado')).toBe(true);
    expect(g.instantanea().estado['16']?.rea).toEqual(['car:O']);
    expect(a.llamadas[0]).toMatchObject({
      tipo: 'estado',
      cuerpo: { id: caries.id, estado: 'realizado' },
    });
    await a.responder(0);
    expect(g.instantanea().hallazgos.find((h) => h.id === caries.id)?.estado).toBe('realizado');
    expect(g.instantanea().aviso).toMatchObject({ tipo: 'estado', fdi: 16, estado: 'realizado' });

    g.cambiarEstado(caries.id, 'por_realizar');
    expect(g.instantanea().estado['16']?.rea).toEqual([]);
    await a.fallar(1);
    expect(g.instantanea().estado['16']?.rea).toEqual(['car:O']);
    expect(g.instantanea().aviso).toMatchObject({ tipo: 'error', fdi: 16 });
  });

  it('estado de un hallazgo que otra persona quitó: 409 con actual, el diente se pone al día', async () => {
    const caries = cariesDe(16, 'O', 'I');
    const a = apiControlada([caries]);
    const g = new GuardadoOdontograma([caries], a.api);
    g.cambiarEstado(caries.id, 'realizado');
    // otra persona cerró la caries y marcó un sellante
    const sellante = hallazgoDe({ fdi: 16, tipo: 'sellante' });
    a.servidor.estado.vigentes = [sellante];
    a.servidor.estado.cerrados = [caries];
    await a.responder(0);
    const inst = g.instantanea();
    expect(inst.hallazgos).toEqual([sellante]);
    expect(inst.estado['16']).toMatchObject({ car: [], mk: ['sellante'] });
    expect(inst.aviso).toMatchObject({ tipo: 'conflicto', fdi: 16, descartados: 1 });
  });

  it('los agregados de un toque son los ids que la API dice que abrió (`abiertos`)', async () => {
    const a = apiControlada();
    const g = new GuardadoOdontograma([], a.api);
    g.tocar(toque(g.instantanea().estado, 31, 'movilidad'));
    await a.responder(0);
    const abierto = g.instantanea().hallazgos[0] as Hallazgo;
    g.deshacer();
    expect((a.llamadas[1]?.cuerpo as CuerpoCambio).cerrar).toEqual([abierto.id]);
  });

  it('sincronizar toma lo nuevo de la API, salvo en los dientes con pedidos en curso', async () => {
    const a = apiControlada();
    const g = new GuardadoOdontograma([], a.api);
    g.tocar(toque(g.instantanea().estado, 36, 'corona'));
    const deOtro = [
      hallazgoDe({ fdi: 11, tipo: 'fractura' }),
      hallazgoDe({ fdi: 36, tipo: 'implante' }),
    ];
    g.sincronizar(deOtro);
    const inst = g.instantanea();
    expect(inst.estado['11']).toMatchObject({ mk: ['fractura'] });
    // el 36 tiene un toque en curso: se sigue viendo lo que marcó la persona
    expect(inst.estado['36']).toMatchObject({ mk: ['corona'] });
    await a.responder(0);
    expect(g.instantanea().estado['36']).toMatchObject({ mk: ['corona'] });
  });
});
