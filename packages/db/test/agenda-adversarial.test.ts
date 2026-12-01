/**
 * Agenda, pasada adversarial como app_api: escribir sin pasar por las funciones, llamar a las
 * piezas internas, inventar el motivo del registro, contextos ajenos o falsos, entradas
 * malformadas (fechas infinitas, segundos, duraciones absurdas, JSON con trampas) y lecturas
 * desmedidas.
 */
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  cambiarEstadoTurno,
  crearTurno,
  obtenerTurno,
  type TransaccionConecta,
} from '../src/index.js';
import {
  crearAgendaDePrueba,
  crearTratamientoDePrueba,
  type AgendaDePrueba,
} from '../src/pruebas/index.js';
import { como, enAsuncion, fallo, proximoDia } from './agenda-ayudas.js';
import { enTransaccion, intentar, nuevoPool, rechazo, urls, valor } from './ayudas.js';

const admin = nuevoPool(urls().urlAdmin);
const api = nuevoPool(urls().urlApi);

let A: AgendaDePrueba;
let B: AgendaDePrueba;
let D: string;
let turnoA: string;
let turnoB: string;
const enA = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
  como(api, A.clinica.clinicaId, A.recepcion.usuarioId, fn);
const ctxA = () => ({ clinica: A.clinica.clinicaId, usuario: A.recepcion.usuarioId });

beforeAll(async () => {
  [A, B] = await Promise.all([crearAgendaDePrueba(admin), crearAgendaDePrueba(admin)]);
  D = await proximoDia(admin, 3);
  const datos = async (x: AgendaDePrueba) => ({
    pacienteId: x.pacienteId,
    profesionalId: x.profesionalId,
    inicio: await enAsuncion(admin, D, '09:00'),
    duracionMin: 30,
    sedeId: x.sedeId,
  });
  turnoA = await enA(async (tx) => crearTurno(tx, await datos(A)));
  turnoB = await como(api, B.clinica.clinicaId, B.recepcion.usuarioId, async (tx) =>
    crearTurno(tx, await datos(B)),
  );
});

describe('pasada adversarial como app_api', () => {
  it('no se escribe turno ni su registro sin pasar por las funciones, tampoco en la propia clínica', async () => {
    const inicio = await enAsuncion(admin, D, '10:00');
    await enTransaccion(api, ctxA(), async (c) => {
      for (const [texto, parametros] of [
        [
          `insert into app.turno (clinica_id, sede_id, paciente_id, profesional_id, inicio, duracion_min)
           values ($1, $2, $3, $4, $5, 30)`,
          [A.clinica.clinicaId, A.sedeId, A.pacienteId, A.profesionalId, inicio],
        ],
        [`update app.turno set estado = 'atendida' where id = $1`, [turnoA]],
        [`update app.turno set inicio = inicio + interval '1 day' where id = $1`, [turnoA]],
        [`delete from app.turno where id = $1`, [turnoA]],
        [
          `insert into app.turno_estado_log (clinica_id, turno_id, estado_nuevo) values ($1, $2, 'atendida')`,
          [A.clinica.clinicaId, turnoA],
        ],
        [`update app.turno_estado_log set motivo = 'x' where turno_id = $1`, [turnoA]],
      ] as const) {
        expect(await intentar(c, texto, [...parametros])).toMatchObject(rechazo('42501'));
      }
    });
  });

  it('las piezas internas no se pueden llamar', async () => {
    await enTransaccion(api, ctxA(), async (c) => {
      for (const llamada of [
        `select app.validar_horario_turno(null, null, now(), 30)`,
        `select app.validar_tratamiento_turno(null)`,
        `select app.validar_paciente_turno(null)`,
        `select app.normalizar_nota_turno('x')`,
        `select app.bloquear_agenda_turno(gen_random_uuid(), null)`,
        `select app.sillon_fijo_turno(null, null, now())`,
        `select app.lanzar_superposicion('x', null, null, null, null)`,
        // Piezas comunes: ven toda la clínica (sin el filtro de sede de app_api), solo las usan las
        // funciones de la agenda.
        `select * from app.ventanas_turno(current_date)`,
        `select * from app.turnos_detallados()`,
        `select app.iso_utc(now())`,
        `select app.rango_turno(now(), 30)`,
        `select app.revisar_paciente_ocupado(gen_random_uuid(), false)`,
        `select app.exigir_permiso_agenda('ver')`,
        `select app.proteger_turno()`,
        `select app.registrar_estado_turno()`,
      ]) {
        expect({ llamada, r: await intentar(c, llamada) }).toMatchObject({
          llamada,
          r: rechazo('42501'),
        });
      }
    });
  });

  it('fijar app.motivo_estado a mano no cambia nada: el motivo lo pone la función', async () => {
    await enA(async (tx) => {
      await tx.execute(sql`select set_config('app.motivo_estado', 'Motivo inventado', true)`);
      expect(await cambiarEstadoTurno(tx, turnoA, { estado: 'confirmada' })).toBe(true);
    });
    const detalle = await enA((tx) => obtenerTurno(tx, turnoA));
    expect(detalle.estados.at(-1)).toMatchObject({ estadoNuevo: 'confirmada', motivo: null });
    // Tampoco en el alta de un turno.
    const nuevo = await enA(async (tx) => {
      await tx.execute(sql`select set_config('app.motivo_estado', 'Motivo inventado', true)`);
      return crearTurno(tx, {
        pacienteId: A.pacienteId,
        profesionalId: A.profesionalId,
        inicio: await enAsuncion(admin, D, '15:00'),
        duracionMin: 30,
        sedeId: A.sedeId,
      });
    });
    expect((await enA((tx) => obtenerTurno(tx, nuevo))).estados).toMatchObject([
      { estadoAnterior: null, estadoNuevo: 'agendada', motivo: null },
    ]);
  });

  it('con la clínica de otro en el contexto, o un usuario de otra clínica, no hay agenda', async () => {
    // Usuario de A que fija la clínica B: sin membresía ahí.
    await enTransaccion(
      api,
      { clinica: B.clinica.clinicaId, usuario: A.recepcion.usuarioId },
      async (c) => {
        for (const llamada of [
          [`select app.cancelar_turno($1, 'Ajeno')`, [turnoB]],
          [`select app.cambiar_estado_turno($1, 'confirmada')`, [turnoB]],
          [`select app.editar_turno($1, '{}'::jsonb)`, [turnoB]],
          [`select app.turno_detalle($1)`, [turnoB]],
          [`select app.agenda(current_date, current_date + 6)`, []],
          [`select * from app.disponibilidad(current_date, 30)`, []],
        ] as const) {
          expect(await intentar(c, llamada[0], [...llamada[1]])).toMatchObject(
            rechazo('42501', 'agenda_sin_permiso'),
          );
        }
        expect(await valor(c, 'select cardinality(app.sedes_permitidas())')).toBe(0);
        expect(await valor(c, 'select app.sede_permitida($1)', [B.sedeId])).toBe(false);
      },
    );
    // Con su propia clínica, el turno de B no existe.
    expect(
      (await fallo(enA((tx) => cambiarEstadoTurno(tx, turnoB, { estado: 'confirmada' }))))
        .restriccion,
    ).toBe('turno_no_encontrado');
    // Contextos rotos.
    for (const contexto of [
      {},
      { clinica: 'no-es-uuid', usuario: A.recepcion.usuarioId },
      { clinica: "' or 1=1 --", usuario: "' or 1=1 --" },
    ]) {
      await enTransaccion(api, contexto, async (c) => {
        expect(await intentar(c, `select app.cancelar_turno($1, 'x x x')`, [turnoA])).toMatchObject(
          rechazo('42501', 'agenda_sin_permiso'),
        );
        expect(await valor(c, 'select count(*)::int from app.turno')).toBe(0);
      });
    }
  });

  it('entradas malformadas: fechas infinitas, segundos, duraciones absurdas, nulos', async () => {
    const base = [A.pacienteId, A.profesionalId];
    await enTransaccion(api, ctxA(), async (c) => {
      for (const [inicio, duracion, restriccion] of [
        ['infinity', 30, 'turno_inicio_paso'],
        ['-infinity', 30, 'turno_inicio_paso'],
        [null, 30, 'turno_inicio_paso'],
        [await enAsuncion(admin, D, '10:00:01'), 30, 'turno_inicio_paso'],
        [await enAsuncion(admin, D, '10:07'), 30, 'turno_inicio_paso'],
        [await enAsuncion(admin, D, '10:00'), null, 'turno_duracion'],
        [await enAsuncion(admin, D, '10:00'), -15, 'turno_duracion'],
        [await enAsuncion(admin, D, '10:00'), 2_000_000_000, 'turno_duracion'],
        ['5000-01-01 03:00:00+00', 30, 'turno_fuera_de_horario_sede'],
        ['1999-01-01 10:00:00+00', 30, 'turno_en_el_pasado'],
      ] as const) {
        expect({
          inicio,
          duracion,
          r: await intentar(c, 'select app.crear_turno($1, $2, $3, $4, $5)', [
            ...base,
            inicio,
            duracion,
            A.sedeId,
          ]),
        }).toMatchObject({ inicio, duracion, r: { ok: false, restriccion } });
      }
      expect(
        await intentar(c, `select app.crear_turno(null, $1, $2, 30)`, [
          A.profesionalId,
          await enAsuncion(admin, D, '10:00'),
        ]),
      ).toMatchObject(rechazo('P0002', 'paciente_no_encontrado'));
      expect(
        await intentar(
          c,
          `select app.crear_turno($1, $2, $3, 30, null, null, null, null, false, 'pirata')`,
          [...base, await enAsuncion(admin, D, '10:00')],
        ),
      ).toMatchObject(rechazo('22023', 'turno_origen'));
      for (const llamada of [
        `select app.agenda(current_date, current_date + 1000)`,
        `select app.agenda(current_date, current_date - 1)`,
        `select app.agenda('infinity', 'infinity')`,
        `select app.agenda(null, current_date)`,
        `select * from app.disponibilidad('infinity', 30)`,
        `select * from app.disponibilidad(null, 30)`,
      ]) {
        expect({ llamada, r: await intentar(c, llamada) }).toMatchObject({
          llamada,
          r: rechazo('22023', 'agenda_rango'),
        });
      }
      expect(await intentar(c, `select * from app.disponibilidad(current_date, 7)`)).toMatchObject(
        rechazo('22023', 'turno_duracion'),
      );
    });
  });

  it('JSON de edición con trampas: claves de más, tipos cambiados, sillón y tratamiento ajenos', async () => {
    const { tratamientoId: ajeno } = await crearTratamientoDePrueba(admin, {
      clinicaId: B.clinica.clinicaId,
    });
    await enTransaccion(api, ctxA(), async (c) => {
      for (const [cambios, restriccion] of [
        ['[]', 'turno_cambios_invalidos'],
        ['"texto"', 'turno_cambios_invalidos'],
        ['null', 'turno_cambios_invalidos'],
        ['{"clinica_id": "x"}', 'turno_cambios_invalidos'],
        ['{"estado": "atendida"}', 'turno_cambios_invalidos'],
        ['{"rango": "[,)"}', 'turno_cambios_invalidos'],
        ['{"inicio": "infinity"}', 'turno_inicio_paso'],
        ['{"inicio": 1700000000}', 'turno_cambios_invalidos'],
        ['{"duracionMin": 1e10}', 'turno_cambios_invalidos'],
        ['{"duracionMin": 7}', 'turno_duracion'],
        [`{"sillonId": "${B.sillonId}"}`, 'turno_sillon_invalido'],
        [`{"tratamientoId": "${ajeno}"}`, 'turno_tratamiento_invalido'],
        [`{"profesionalId": "${B.profesionalId}"}`, 'profesional_no_encontrado'],
        [`{"sedeId": "${B.sedeId}"}`, 'sede_no_permitida'],
        [`{"nota": "${'x'.repeat(501)}"}`, 'turno_nota'],
      ] as const) {
        expect({
          cambios: cambios.slice(0, 40),
          r: await intentar(c, 'select app.editar_turno($1, $2::jsonb)', [turnoA, cambios]),
        }).toMatchObject({ cambios: cambios.slice(0, 40), r: { ok: false, restriccion } });
      }
      // Lo que parece SQL en la nota se guarda tal cual.
      const nota = `'); delete from app.turno; --`;
      expect(
        await intentar(c, 'select app.editar_turno($1, $2::jsonb)', [
          turnoA,
          JSON.stringify({ nota }),
        ]),
      ).toMatchObject({ ok: true });
      expect(await valor(c, 'select nota from app.turno where id = $1', [turnoA])).toBe(nota);
    });
  });

  it('un turno de otra clínica no se ve ni por la tabla, ni por el detalle, ni por la disponibilidad', async () => {
    await enTransaccion(api, ctxA(), async (c) => {
      expect(await valor(c, 'select count(*)::int from app.turno where id = $1', [turnoB])).toBe(0);
      expect(await valor(c, 'select count(*)::int from app.turno')).toBeGreaterThan(0);
      expect(await intentar(c, 'select app.turno_detalle($1)', [turnoB])).toMatchObject(
        rechazo('P0002', 'turno_no_encontrado'),
      );
      expect(
        await valor(
          c,
          'select count(*)::int from app.disponibilidad($1::date, 30, null, $2::uuid)',
          [D, B.profesionalId],
        ),
      ).toBe(0);
    });
  });
});
