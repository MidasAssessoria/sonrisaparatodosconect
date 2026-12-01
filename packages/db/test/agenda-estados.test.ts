/**
 * Estados del turno (0031–0032), como app_api: cada transición permitida y cada prohibida, volver
 * atrás con y sin motivo, ausente antes de la hora, cancelar, y el registro de estados completo e
 * inmutable (también para el dueño de las tablas).
 */
import { ESTADOS_TURNO, type EstadoTurno } from '@conecta/shared';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  cambiarEstadoTurno,
  cancelarTurno,
  obtenerTurno,
  type TransaccionConecta,
} from '../src/index.js';
import {
  crearAgendaDePrueba,
  crearTurnoDePrueba,
  type AgendaDePrueba,
} from '../src/pruebas/index.js';
import { como, fallo, falloDe } from './agenda-ayudas.js';
import { enTransaccion, intentar, nuevoPool, rechazo, urls, valor } from './ayudas.js';

const admin = nuevoPool(urls().urlAdmin);
const api = nuevoPool(urls().urlApi);

const ACTIVOS = ['agendada', 'confirmada', 'en sala', 'atendida'] as const;
const DESTINOS = ['agendada', 'confirmada', 'en sala', 'atendida', 'ausente'] as const;

/** Lo que dice el contrato para pasar de `desde` a `hacia` (con la hora de inicio ya pasada). */
function esperado(desde: EstadoTurno, hacia: (typeof DESTINOS)[number], conMotivo: boolean) {
  if (desde === hacia) return 'sin cambio';
  if (desde === 'cancelada' || desde === 'ausente') return 'turno_estado_final';
  if (hacia === 'ausente') {
    return desde === 'agendada' || desde === 'confirmada' ? 'ok' : 'turno_transicion_invalida';
  }
  const atras = ACTIVOS.indexOf(hacia) < ACTIVOS.indexOf(desde);
  return atras && !conMotivo ? 'turno_retroceso_sin_motivo' : 'ok';
}

let A: AgendaDePrueba;
let recepcion: string;
const enA = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
  como(api, A.clinica.clinicaId, A.recepcion.usuarioId, fn);
/** Turnos en el pasado, uno cada media hora desde hace 20 días (la fábrica no mira el horario). */
let siguiente = Math.floor((Date.now() - 20 * 86_400_000) / 1_800_000) * 1_800_000;
const turnoPasado = async (estado: EstadoTurno) =>
  (
    await crearTurnoDePrueba(admin, {
      clinicaId: A.clinica.clinicaId,
      sedeId: A.sedeId,
      pacienteId: A.pacienteId,
      profesionalId: A.profesionalId,
      inicio: new Date((siguiente += 1_800_000)),
      estado,
    })
  ).turnoId;

beforeAll(async () => {
  A = await crearAgendaDePrueba(admin);
  recepcion = await enTransaccion(admin, { usuario: A.recepcion.usuarioId }, (c) =>
    valor<string>(c, 'select nombre from app.usuario where id = $1', [A.recepcion.usuarioId]),
  );
});

describe('transiciones de estado', () => {
  it('cada transición permitida y cada prohibida, con y sin motivo', async () => {
    const resultados: string[] = [];
    for (const desde of ESTADOS_TURNO) {
      for (const hacia of DESTINOS) {
        for (const conMotivo of [false, true]) {
          const id = await turnoPasado(desde);
          const antes = await enA((tx) => obtenerTurno(tx, id));
          const motivo = conMotivo ? 'Corrección de la prueba' : null;
          let obtenido: string;
          try {
            const cambio = await enA((tx) => cambiarEstadoTurno(tx, id, { estado: hacia, motivo }));
            obtenido = cambio ? 'ok' : 'sin cambio';
          } catch (error) {
            const f = falloDe(error);
            obtenido = f.restriccion ?? f.codigo;
          }
          const despues = await enA((tx) => obtenerTurno(tx, id));
          resultados.push(`${desde} → ${hacia}${conMotivo ? ' (con motivo)' : ''}: ${obtenido}`);
          expect({ desde, hacia, conMotivo, obtenido }).toEqual({
            desde,
            hacia,
            conMotivo,
            obtenido: esperado(desde, hacia, conMotivo),
          });
          if (obtenido === 'ok') {
            expect(despues.estado).toBe(hacia);
            expect(despues.estados).toHaveLength(antes.estados.length + 1);
            expect(despues.estados.at(-1)).toEqual({
              estadoAnterior: desde,
              estadoNuevo: hacia,
              por: recepcion,
              en: expect.any(String) as string,
              motivo,
            });
          } else {
            // Ni el estado ni el registro cambian.
            expect(despues.estado).toBe(desde);
            expect(despues.estados).toEqual(antes.estados);
          }
        }
      }
    }
    expect(resultados).toHaveLength(ESTADOS_TURNO.length * DESTINOS.length * 2);
  });

  it('ausente antes de la hora de inicio, no; «cancelada», estados inventados y motivos cortos, tampoco', async () => {
    const futuro = new Date(Math.ceil((Date.now() + 2 * 86_400_000) / 900_000) * 900_000);
    const { turnoId } = await crearTurnoDePrueba(admin, {
      clinicaId: A.clinica.clinicaId,
      sedeId: A.sedeId,
      pacienteId: A.pacienteId,
      profesionalId: A.profesionalId,
      inicio: futuro,
      estado: 'confirmada',
    });
    expect(
      await fallo(enA((tx) => cambiarEstadoTurno(tx, turnoId, { estado: 'ausente' }))),
    ).toMatchObject({
      codigo: '55000',
      restriccion: 'turno_ausente_antes_de_hora',
      campo: 'estado',
    });
    const cancelar = await fallo(
      enA((tx) =>
        tx.execute(
          sql`select app.cambiar_estado_turno(${turnoId}::uuid, 'cancelada', 'motivo largo')`,
        ),
      ),
    );
    expect(cancelar).toMatchObject({ restriccion: 'turno_transicion_invalida', campo: 'estado' });
    for (const estado of ['inventado', 'Agendada', 'en_sala', '']) {
      expect(
        await fallo(enA((tx) => cambiarEstadoTurno(tx, turnoId, { estado: estado as never }))),
      ).toMatchObject({ codigo: '22023', restriccion: 'turno_estado_invalido', campo: 'estado' });
    }
    for (const motivo of ['no', 'x'.repeat(301)]) {
      expect(
        await fallo(enA((tx) => cambiarEstadoTurno(tx, turnoId, { estado: 'agendada', motivo }))),
      ).toMatchObject({ codigo: '22023', restriccion: 'turno_motivo', campo: 'motivo' });
    }
    // Un motivo de puros espacios es no tener motivo: volver atrás lo pide.
    expect(
      await fallo(
        enA((tx) => cambiarEstadoTurno(tx, turnoId, { estado: 'agendada', motivo: '    ' })),
      ),
    ).toMatchObject({ restriccion: 'turno_retroceso_sin_motivo', campo: 'motivo' });
  });

  it('cancelar: solo agendada o confirmada, con motivo; queda quién, cuándo y por qué', async () => {
    for (const desde of ESTADOS_TURNO) {
      const id = await turnoPasado(desde);
      let obtenido: string;
      try {
        await enA((tx) => cancelarTurno(tx, id, '  El paciente avisó que no viene  '));
        obtenido = 'ok';
      } catch (error) {
        obtenido = falloDe(error).restriccion ?? '?';
      }
      expect({ desde, obtenido }).toEqual({
        desde,
        obtenido:
          desde === 'agendada' || desde === 'confirmada'
            ? 'ok'
            : desde === 'cancelada' || desde === 'ausente'
              ? 'turno_estado_final'
              : 'turno_transicion_invalida',
      });
      if (obtenido === 'ok') {
        const detalle = await enA((tx) => obtenerTurno(tx, id));
        expect(detalle.cancelacion).toEqual({
          motivo: 'El paciente avisó que no viene',
          por: recepcion,
          en: expect.any(String) as string,
        });
        expect(detalle.estados.at(-1)).toMatchObject({
          estadoAnterior: desde,
          estadoNuevo: 'cancelada',
          motivo: 'El paciente avisó que no viene',
        });
      }
    }
    const id = await turnoPasado('agendada');
    for (const motivo of ['', '  ', 'ok', 'x'.repeat(301)]) {
      expect(await fallo(enA((tx) => cancelarTurno(tx, id, motivo)))).toMatchObject({
        codigo: '22023',
        restriccion: 'turno_cancelacion_sin_motivo',
        campo: 'motivo',
      });
    }
  });
});

describe('registro de estados', () => {
  it('cada cambio queda con quién, cuándo y motivo, en orden; la auditoría ve la cancelación como anulación', async () => {
    const id = await turnoPasado('agendada');
    const pasos: [EstadoTurno, string | null][] = [
      ['confirmada', null],
      ['en sala', null],
      ['atendida', null],
      ['confirmada', 'Se marcó atendida por error'],
      ['atendida', 'Ahora sí'],
    ];
    for (const [estado, motivo] of pasos) {
      if (estado === 'ausente' || estado === 'cancelada') continue;
      expect(await enA((tx) => cambiarEstadoTurno(tx, id, { estado, motivo }))).toBe(true);
    }
    const detalle = await enA((tx) => obtenerTurno(tx, id));
    expect(detalle.estados.map((e) => [e.estadoAnterior, e.estadoNuevo, e.motivo, e.por])).toEqual([
      [null, 'agendada', null, null],
      ['agendada', 'confirmada', null, recepcion],
      ['confirmada', 'en sala', null, recepcion],
      ['en sala', 'atendida', null, recepcion],
      ['atendida', 'confirmada', 'Se marcó atendida por error', recepcion],
      ['confirmada', 'atendida', 'Ahora sí', recepcion],
    ]);
    const instantes = detalle.estados.map((e) => Date.parse(e.en));
    expect([...instantes].sort((x, y) => x - y)).toEqual(instantes);

    const cancelado = await turnoPasado('confirmada');
    await enA((tx) => cancelarTurno(tx, cancelado, 'No viene'));
    const acciones = await enTransaccion(
      admin,
      { clinica: A.clinica.clinicaId, usuario: A.clinica.duenoId },
      async (c) =>
        (
          await c.query<{ accion: string; modulo: string }>(
            `select accion, modulo from app.audit_log
             where entidad = 'turno' and entidad_id = $1 order by fecha, id`,
            [cancelado],
          )
        ).rows,
    );
    expect(acciones.map((a) => a.accion)).toEqual(['crear', 'editar', 'anular']);
    expect(new Set(acciones.map((a) => a.modulo))).toEqual(new Set(['agenda']));
  });

  it('es inmutable: app_api no lo escribe y nadie lo edita ni lo borra (tampoco el dueño de las tablas)', async () => {
    const id = await turnoPasado('confirmada');
    const filas = async () =>
      enTransaccion(admin, { clinica: A.clinica.clinicaId, usuario: A.clinica.duenoId }, (c) =>
        valor<number>(c, 'select count(*)::int from app.turno_estado_log where turno_id = $1', [
          id,
        ]),
      );
    expect(await filas()).toBe(2);
    await enTransaccion(
      api,
      { clinica: A.clinica.clinicaId, usuario: A.recepcion.usuarioId },
      async (c) => {
        for (const sentencia of [
          `update app.turno_estado_log set motivo = 'tocado' where turno_id = '${id}'`,
          `delete from app.turno_estado_log where turno_id = '${id}'`,
          `insert into app.turno_estado_log (clinica_id, turno_id, estado_nuevo)
           values ('${A.clinica.clinicaId}', '${id}', 'atendida')`,
          `update app.turno set estado = 'atendida' where id = '${id}'`,
          `delete from app.turno where id = '${id}'`,
        ]) {
          expect(await intentar(c, sentencia)).toMatchObject(rechazo('42501'));
        }
      },
    );
    await enTransaccion(
      admin,
      { clinica: A.clinica.clinicaId, usuario: A.clinica.duenoId },
      async (c) => {
        expect(
          await intentar(
            c,
            `update app.turno_estado_log set motivo = 'tocado' where turno_id = $1`,
            [id],
          ),
        ).toMatchObject(rechazo('42501'));
        expect(
          await intentar(c, 'delete from app.turno_estado_log where turno_id = $1', [id]),
        ).toMatchObject(rechazo('42501'));
        expect(await intentar(c, 'truncate app.turno_estado_log')).toMatchObject(rechazo('42501'));
        expect(await intentar(c, 'delete from app.turno where id = $1', [id])).toMatchObject(
          rechazo('42501'),
        );
      },
    );
    expect(await filas()).toBe(2);
  });
});
