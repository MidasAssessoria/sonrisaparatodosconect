/**
 * Permisos y sedes de la agenda en la base (0032), como app_api: sin agenda:crear / editar / anular
 * / ver no se escribe ni se lee; en una sede que no es del usuario, tampoco (sede_no_permitida);
 * «Todas» son solo las sedes permitidas; aislamiento entre clínicas.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  cambiarEstadoTurno,
  cancelarTurno,
  choqueDeTurno,
  consultarAgenda,
  consultarDisponibilidad,
  crearTurno,
  editarTurno,
  obtenerTurno,
  sedesPermitidas,
  type TransaccionConecta,
} from '../src/index.js';
import {
  crearAgendaDePrueba,
  crearHorarioSedeDePrueba,
  crearPacienteDePrueba,
  crearProfesionalDePrueba,
  crearRolDePrueba,
  crearSedeDePrueba,
  crearTramoDePrueba,
  crearTurnoDePrueba,
  crearUsuarioDePrueba,
  type AgendaDePrueba,
} from '../src/pruebas/index.js';
import { como, enAsuncion, fallo, proximoDia, sumarDias } from './agenda-ayudas.js';
import { enTransaccion, intentar, nuevoPool, rechazo, urls } from './ayudas.js';

/** Lista de intentos que tienen que fallar (cada uno devuelve otra cosa si no falla). */
const intentos = (...fns: ((tx: TransaccionConecta) => Promise<unknown>)[]) => fns;

const admin = nuevoPool(urls().urlAdmin);
const api = nuevoPool(urls().urlApi);

let A: AgendaDePrueba;
let B: AgendaDePrueba;
let clinicaId: string;
let D: string;
let turnoA: string;
let turnoB: string;
const usuarios: Record<string, string> = {};

const datos = async (agenda: AgendaDePrueba, hora: string, extra = {}) => ({
  pacienteId: agenda.pacienteId,
  profesionalId: agenda.profesionalId,
  inicio: await enAsuncion(admin, D, hora),
  duracionMin: 30,
  sedeId: agenda.sedeId,
  confirmarPacienteOcupado: true,
  ...extra,
});
const comoQuien = <T>(quien: string, fn: (tx: TransaccionConecta) => Promise<T>) =>
  como(api, clinicaId, usuarios[quien]!, fn);

beforeAll(async () => {
  // Una clínica con dos sedes (A y B), cada una con su profesional.
  A = await crearAgendaDePrueba(admin);
  clinicaId = A.clinica.clinicaId;
  B = await crearAgendaDePrueba(admin, { clinica: A.clinica });
  D = await proximoDia(admin, 2);
  usuarios['recepcionA'] = A.recepcion.usuarioId;
  usuarios['dueno'] = A.clinica.duenoId;
  usuarios['administracion'] = (
    await crearUsuarioDePrueba(admin, { clinicaId, rol: 'administracion' })
  ).usuarioId;
  usuarios['asistente'] = (
    await crearUsuarioDePrueba(admin, { clinicaId, rol: 'asistente', sedeIds: [A.sedeId] })
  ).usuarioId;
  const sinEditar = await crearRolDePrueba(admin, {
    clinicaId,
    permisos: ['agenda:ver', 'agenda:crear', 'agenda:anular'],
  });
  usuarios['sinEditar'] = (
    await crearUsuarioDePrueba(admin, { clinicaId, rolId: sinEditar.rolId, sedeIds: [A.sedeId] })
  ).usuarioId;
  const sinVer = await crearRolDePrueba(admin, { clinicaId, permisos: ['pacientes:ver'] });
  usuarios['sinVer'] = (
    await crearUsuarioDePrueba(admin, { clinicaId, rolId: sinVer.rolId, sedeIds: [A.sedeId] })
  ).usuarioId;
  turnoA = await comoQuien('dueno', async (tx) => crearTurno(tx, await datos(A, '09:00')));
  turnoB = await comoQuien('dueno', async (tx) => crearTurno(tx, await datos(B, '09:00')));
});

describe('permiso por módulo en la base', () => {
  it('administración (solo agenda:ver) lee pero no crea, no mueve, no cambia estados ni cancela', async () => {
    const agenda = await comoQuien('administracion', (tx) =>
      consultarAgenda(tx, { desde: D, hasta: D }),
    );
    expect(agenda.turnos).toHaveLength(2);
    for (const intento of intentos(
      (tx: TransaccionConecta) => datos(A, '10:00').then((d) => crearTurno(tx, d)),
      (tx: TransaccionConecta) => editarTurno(tx, turnoA, { nota: 'x' }),
      (tx: TransaccionConecta) => cambiarEstadoTurno(tx, turnoA, { estado: 'confirmada' }),
      (tx: TransaccionConecta) => cancelarTurno(tx, turnoA, 'No puede'),
    )) {
      expect(await fallo(comoQuien('administracion', intento))).toMatchObject({
        codigo: '42501',
        restriccion: 'agenda_sin_permiso',
      });
    }
  });

  it('sin agenda:editar no se mueve ni cambia de estado; sin agenda:anular no se cancela', async () => {
    const propio = await comoQuien('sinEditar', async (tx) =>
      crearTurno(tx, await datos(A, '11:00')),
    );
    for (const intento of intentos(
      (tx: TransaccionConecta) => editarTurno(tx, propio, { nota: 'x' }),
      (tx: TransaccionConecta) => cambiarEstadoTurno(tx, propio, { estado: 'confirmada' }),
    )) {
      expect((await fallo(comoQuien('sinEditar', intento))).restriccion).toBe('agenda_sin_permiso');
    }
    expect(await comoQuien('sinEditar', (tx) => cancelarTurno(tx, propio, 'Se canceló'))).toBe(
      true,
    );
    // Asistente: ver, crear y editar, pero no anular.
    const otro = await comoQuien('asistente', async (tx) =>
      crearTurno(tx, await datos(A, '11:30')),
    );
    expect(
      await comoQuien('asistente', (tx) => cambiarEstadoTurno(tx, otro, { estado: 'confirmada' })),
    ).toBe(true);
    expect(
      (await fallo(comoQuien('asistente', (tx) => cancelarTurno(tx, otro, 'Se canceló'))))
        .restriccion,
    ).toBe('agenda_sin_permiso');
  });

  it('sin agenda:ver no se lee la agenda, ni la disponibilidad, ni un turno', async () => {
    for (const intento of intentos(
      (tx: TransaccionConecta) => consultarAgenda(tx, { desde: D, hasta: D }),
      (tx: TransaccionConecta) => consultarDisponibilidad(tx, { fecha: D, duracionMin: 30 }),
      (tx: TransaccionConecta) => obtenerTurno(tx, turnoA),
    )) {
      expect(await fallo(comoQuien('sinVer', intento))).toMatchObject({
        codigo: '42501',
        restriccion: 'agenda_sin_permiso',
      });
    }
  });

  it('con un contexto sin membresía activa la base rechaza igual (la API no es la única barrera)', async () => {
    const inactiva = await crearUsuarioDePrueba(admin, {
      clinicaId,
      rol: 'recepcion',
      estado: 'inactivo',
      sedeIds: [A.sedeId],
    });
    const d = await datos(A, '12:00');
    for (const contexto of [
      { clinica: clinicaId, usuario: inactiva.usuarioId },
      { clinica: clinicaId, usuario: randomUUID() },
      { clinica: clinicaId },
      {},
    ]) {
      await enTransaccion(api, contexto, async (c) => {
        expect(
          await intentar(c, 'select app.crear_turno($1, $2, $3, $4, $5)', [
            d.pacienteId,
            d.profesionalId,
            d.inicio,
            30,
            d.sedeId,
          ]),
        ).toMatchObject(rechazo('42501', 'agenda_sin_permiso'));
        expect(
          await intentar(c, `select app.cancelar_turno($1, 'Sin permiso')`, [turnoA]),
        ).toMatchObject(rechazo('42501', 'agenda_sin_permiso'));
        expect(await intentar(c, `select app.agenda(current_date, current_date)`)).toMatchObject(
          rechazo('42501', 'agenda_sin_permiso'),
        );
      });
    }
  });
});

describe('sedes permitidas', () => {
  it('recepción de la sede A: en la sede B no crea, no toca, no lee', async () => {
    expect(await comoQuien('recepcionA', (tx) => sedesPermitidas(tx))).toEqual([A.sedeId]);
    const enB = await fallo(
      comoQuien('recepcionA', async (tx) => crearTurno(tx, await datos(B, '10:00'))),
    );
    expect(enB).toMatchObject({
      codigo: '42501',
      restriccion: 'sede_no_permitida',
      campo: 'sedeId',
    });
    // «Todas»: la sede sale del tramo, que es de B.
    const todas = await fallo(
      comoQuien('recepcionA', async (tx) =>
        crearTurno(tx, await datos(B, '10:00', { sedeId: null })),
      ),
    );
    expect(todas.restriccion).toBe('sede_no_permitida');
    for (const intento of intentos(
      (tx: TransaccionConecta) => obtenerTurno(tx, turnoB),
      (tx: TransaccionConecta) => editarTurno(tx, turnoB, { nota: 'x' }),
      (tx: TransaccionConecta) => cambiarEstadoTurno(tx, turnoB, { estado: 'confirmada' }),
      (tx: TransaccionConecta) => cancelarTurno(tx, turnoB, 'No es mía'),
      (tx: TransaccionConecta) => consultarAgenda(tx, { desde: D, hasta: D, sedeId: B.sedeId }),
      (tx: TransaccionConecta) =>
        consultarDisponibilidad(tx, { fecha: D, duracionMin: 30, sedeId: B.sedeId }),
    )) {
      expect(await fallo(comoQuien('recepcionA', intento))).toMatchObject({
        codigo: '42501',
        restriccion: 'sede_no_permitida',
      });
    }
    // Mover un turno de A a la sede B, tampoco.
    const mover = await fallo(
      comoQuien('recepcionA', async (tx) =>
        editarTurno(tx, turnoA, {
          sedeId: B.sedeId,
          profesionalId: B.profesionalId,
          inicio: await enAsuncion(admin, D, '15:00'),
        }),
      ),
    );
    expect(mover).toMatchObject({ restriccion: 'sede_no_permitida', campo: 'sedeId' });
  });

  it('«Todas» son las sedes permitidas: agenda y disponibilidad sin sede solo traen las suyas', async () => {
    const agenda = await comoQuien('recepcionA', (tx) =>
      consultarAgenda(tx, { desde: D, hasta: D }),
    );
    expect(new Set(agenda.turnos.map((t) => t.sedeId))).toEqual(new Set([A.sedeId]));
    expect(agenda.turnos.map((t) => t.id)).toContain(turnoA);
    expect(new Set(agenda.horarios.map((h) => h.sedeId))).toEqual(new Set([A.sedeId]));
    expect(agenda.profesionales.map((p) => p.id)).toEqual([A.profesionalId]);
    const huecos = await comoQuien('recepcionA', (tx) =>
      consultarDisponibilidad(tx, { fecha: D, duracionMin: 30 }),
    );
    expect(new Set(huecos.huecos.map((h) => h.sedeId))).toEqual(new Set([A.sedeId]));
    const dueno = await comoQuien('dueno', (tx) =>
      consultarDisponibilidad(tx, { fecha: D, duracionMin: 30 }),
    );
    expect(new Set(dueno.huecos.map((h) => h.sedeId))).toEqual(new Set([A.sedeId, B.sedeId]));
  });

  it('una sede dada de baja deja de estar permitida', async () => {
    const { sedeId } = await crearSedeDePrueba(admin, clinicaId);
    await crearHorarioSedeDePrueba(admin, { clinicaId, sedeId });
    const { profesionalId } = await crearProfesionalDePrueba(admin, { clinicaId });
    await crearTramoDePrueba(admin, { clinicaId, profesionalId, sedeId });
    const usuario = await crearUsuarioDePrueba(admin, {
      clinicaId,
      rol: 'recepcion',
      sedeIds: [sedeId],
    });
    const crear = async () =>
      como(api, clinicaId, usuario.usuarioId, async (tx) =>
        crearTurno(tx, {
          pacienteId: A.pacienteId,
          profesionalId,
          inicio: await enAsuncion(admin, D, '16:00'),
          duracionMin: 30,
          sedeId,
          confirmarPacienteOcupado: true,
        }),
      );
    const id = await crear();
    await enTransaccion(
      admin,
      { clinica: clinicaId, usuario: A.clinica.duenoId },
      (c) =>
        c.query("update app.sede set deleted_at = now(), motivo_baja = 'Se mudó' where id = $1", [
          sedeId,
        ]),
      { confirmar: true },
    );
    expect(await como(api, clinicaId, usuario.usuarioId, (tx) => sedesPermitidas(tx))).toEqual([]);
    expect((await fallo(crear())).restriccion).toBe('sede_no_permitida');
    expect(
      (await fallo(como(api, clinicaId, usuario.usuarioId, (tx) => cancelarTurno(tx, id, 'Baja'))))
        .restriccion,
    ).toBe('sede_no_permitida');
  });
});

describe('la sede también en la base', () => {
  it('app_api solo ve en app.turno (y en su registro de estados) los turnos de sus sedes', async () => {
    const contar = (quien: string) =>
      comoQuien(quien, async (tx) => {
        const { rows } = await tx.execute<{ id: string; estados: number }>(sql`
          select t.id, (select count(*)::int from app.turno_estado_log l where l.turno_id = t.id) as estados
          from app.turno t where t.id in (${turnoA}::uuid, ${turnoB}::uuid) order by t.id`);
        return rows;
      });
    expect((await contar('recepcionA')).map((f) => f.id)).toEqual([turnoA]);
    expect((await contar('dueno')).map((f) => f.id).sort()).toEqual([turnoA, turnoB].sort());
    await comoQuien('recepcionA', async (tx) => {
      const { rows } = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from app.turno_estado_log where turno_id = ${turnoB}::uuid`,
      );
      expect(rows[0]?.n).toBe(0);
    });
  });

  it('superposición con un turno de una sede que no ve: sin horario ni nombres', async () => {
    // El profesional de A tiene un turno en B (cargado a mano) a la hora de su tramo en A.
    const { pacienteId } = await crearPacienteDePrueba(admin, { clinicaId });
    const { turnoId: enB } = await crearTurnoDePrueba(admin, {
      clinicaId,
      sedeId: B.sedeId,
      pacienteId,
      profesionalId: A.profesionalId,
      inicio: await enAsuncion(admin, D, '13:00'),
    });
    const f = await fallo(
      comoQuien('recepcionA', async (tx) => crearTurno(tx, await datos(A, '13:00'))),
    );
    expect(f).toMatchObject({
      codigo: '23P01',
      restriccion: 'turno_profesional_superpuesto',
      mensaje: 'Ese profesional ya tiene un turno a esa hora en otra sede.',
    });
    expect(choqueDeTurno(f.error)).toMatchObject({
      turnoId: enB,
      sedeId: B.sedeId,
      sedePermitida: false,
    });
    // excluirTurnoId de una sede que no ve se ignora: el hueco sigue ocupado. El dueño sí lo excluye.
    const trece = await enAsuncion(admin, D, '13:00');
    const consulta = {
      fecha: D,
      duracionMin: 30,
      sedeId: A.sedeId,
      profesionalId: A.profesionalId,
      excluirTurnoId: enB,
    };
    const recepcion = await comoQuien('recepcionA', (tx) => consultarDisponibilidad(tx, consulta));
    expect(recepcion.huecos.map((h) => h.inicio)).not.toContain(trece);
    const dueno = await comoQuien('dueno', (tx) => consultarDisponibilidad(tx, consulta));
    expect(dueno.huecos.map((h) => h.inicio)).toContain(trece);
  });

  it('la agenda se pide de a una semana como máximo, igual que el contrato', async () => {
    expect(
      (await comoQuien('dueno', (tx) => consultarAgenda(tx, { desde: D, hasta: sumarDias(D, 6) })))
        .desde,
    ).toBe(D);
    expect(
      await fallo(
        comoQuien('dueno', (tx) => consultarAgenda(tx, { desde: D, hasta: sumarDias(D, 7) })),
      ),
    ).toMatchObject({ restriccion: 'agenda_rango', campo: 'hasta' });
  });
});

describe('aislamiento entre clínicas', () => {
  it('desde otra clínica, los turnos, pacientes, profesionales y sedes de esta no existen', async () => {
    const X = await crearAgendaDePrueba(admin);
    const enX = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
      como(api, X.clinica.clinicaId, X.clinica.duenoId, fn);
    for (const intento of intentos(
      (tx: TransaccionConecta) => obtenerTurno(tx, turnoA),
      (tx: TransaccionConecta) => editarTurno(tx, turnoA, { nota: 'x' }),
      (tx: TransaccionConecta) => cambiarEstadoTurno(tx, turnoA, { estado: 'confirmada' }),
      (tx: TransaccionConecta) => cancelarTurno(tx, turnoA, 'Ajeno'),
    )) {
      expect(await fallo(enX(intento))).toMatchObject({
        codigo: 'P0002',
        restriccion: 'turno_no_encontrado',
      });
    }
    const propio = await datos(X, '10:00');
    expect(
      (await fallo(enX((tx) => crearTurno(tx, { ...propio, pacienteId: A.pacienteId }))))
        .restriccion,
    ).toBe('paciente_no_encontrado');
    expect(
      (await fallo(enX((tx) => crearTurno(tx, { ...propio, profesionalId: A.profesionalId }))))
        .restriccion,
    ).toBe('profesional_no_encontrado');
    expect(
      (await fallo(enX((tx) => crearTurno(tx, { ...propio, sedeId: A.sedeId })))).restriccion,
    ).toBe('sede_no_permitida');
    expect(
      (await fallo(enX((tx) => crearTurno(tx, { ...propio, sillonId: A.sillonId })))).restriccion,
    ).toBe('turno_sillon_invalido');
    expect(
      (await fallo(enX((tx) => consultarAgenda(tx, { desde: D, hasta: D, sedeId: A.sedeId }))))
        .restriccion,
    ).toBe('sede_no_permitida');
    const agenda = await enX((tx) => consultarAgenda(tx, { desde: D, hasta: D }));
    expect(agenda.turnos).toEqual([]);
    const huecos = await enX((tx) =>
      consultarDisponibilidad(tx, { fecha: D, duracionMin: 30, profesionalId: A.profesionalId }),
    );
    expect(huecos.huecos).toEqual([]);
    // Leyendo la tabla, tampoco.
    const visibles = await enX((tx) =>
      tx.execute<{ turnos: number; estados: number }>(sql`
        select (select count(*)::int from app.turno where id = ${turnoA}::uuid) as turnos,
               (select count(*)::int from app.turno_estado_log where turno_id = ${turnoA}::uuid) as estados`),
    );
    expect(visibles.rows[0]).toEqual({ turnos: 0, estados: 0 });
    // Y un turno de la otra clínica no se puede crear con datos de esta ni siquiera como dueño.
    const { pacienteId } = await crearPacienteDePrueba(admin, { clinicaId: X.clinica.clinicaId });
    const { turnoId } = await crearTurnoDePrueba(admin, {
      clinicaId: X.clinica.clinicaId,
      sedeId: X.sedeId,
      pacienteId,
      profesionalId: X.profesionalId,
      inicio: await enAsuncion(admin, D, '18:00'),
    });
    expect((await fallo(comoQuien('dueno', (tx) => obtenerTurno(tx, turnoId)))).restriccion).toBe(
      'turno_no_encontrado',
    );
  });
});
