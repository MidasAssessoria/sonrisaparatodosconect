/**
 * Agenda (0031–0032), como app_api: paciente ocupado (aviso con el turno existente, o sin datos si
 * es de otra sede), editar (mover, corregir, sillón al cambiar de sede, alargar un turno empezado),
 * la agenda de un rango, el detalle con sus alertas y las opciones del formulario.
 */
import {
  agendaSchema,
  opcionesAgendaSchema,
  turnoDetalleSchema,
  turnoSchema,
} from '@conecta/shared';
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
  opcionesAgenda,
  registrarAvisoPacienteOcupado,
  type TransaccionConecta,
} from '../src/index.js';
import {
  crearAgendaDePrueba,
  crearAlertaDePrueba,
  crearAnamnesisDePrueba,
  crearBloqueoDePrueba,
  crearHorarioSedeDePrueba,
  crearPacienteDePrueba,
  crearProfesionalDePrueba,
  crearRolDePrueba,
  crearSedeDePrueba,
  crearTramoDePrueba,
  crearTratamientoDePrueba,
  crearTurnoDePrueba,
  crearUsuarioDePrueba,
  type AgendaDePrueba,
} from '../src/pruebas/index.js';
import { como, enAsuncion, fallo, proximoDia, sumarDias } from './agenda-ayudas.js';
import { enTransaccion, nuevoPool, urls } from './ayudas.js';

const admin = nuevoPool(urls().urlAdmin);
const api = nuevoPool(urls().urlApi);

describe('paciente ocupado', () => {
  let A: AgendaDePrueba;
  let D: string;
  let otro: string;
  let sedeB: string;
  let deB: string;
  const enA = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
    como(api, A.clinica.clinicaId, A.recepcion.usuarioId, fn);
  const turno = (profesionalId: string, hora: string, extra = {}) =>
    enAsuncion(admin, D, hora).then((inicio) =>
      enA((tx) =>
        crearTurno(tx, {
          pacienteId: A.pacienteId,
          profesionalId,
          inicio,
          duracionMin: 30,
          sedeId: A.sedeId,
          ...extra,
        }),
      ),
    );

  beforeAll(async () => {
    A = await crearAgendaDePrueba(admin, { nombreProfesional: 'Dra. Primera' });
    D = await proximoDia(admin, 2);
    const clinicaId = A.clinica.clinicaId;
    ({ profesionalId: otro } = await crearProfesionalDePrueba(admin, {
      clinicaId,
      nombre: 'Dr. Segundo',
    }));
    await crearTramoDePrueba(admin, { clinicaId, profesionalId: otro, sedeId: A.sedeId });
    ({ sedeId: sedeB } = await crearSedeDePrueba(admin, clinicaId));
    ({ profesionalId: deB } = await crearProfesionalDePrueba(admin, { clinicaId }));
  });

  it('avisa con el turno que se pisa; confirmado, se guarda igual', async () => {
    const primero = await turno(A.profesionalId, '10:00');
    const f = await fallo(turno(otro, '10:15'));
    expect(f).toMatchObject({
      codigo: '23505',
      restriccion: 'turno_paciente_ocupado',
      campo: 'confirmarPacienteOcupado',
      mensaje: 'El paciente ya tiene otro turno a esa hora. Si querés agendarlo igual, confirmalo.',
    });
    const choque = choqueDeTurno(f.error);
    expect(choque).toEqual({
      restriccion: 'turno_paciente_ocupado',
      mensaje: f.mensaje,
      turnoId: primero,
      sedeId: A.sedeId,
      sedePermitida: true,
      profesionalId: null,
      sillonId: null,
    });
    // El detail, solo ids (Postgres lo escribe en su log).
    const detalle = (f.error as { cause?: { detail?: string } }).cause?.detail ?? '';
    expect(JSON.parse(detalle)).toEqual({
      restriccion: 'turno_paciente_ocupado',
      turnoId: primero,
      sedeId: A.sedeId,
      sedePermitida: true,
    });
    // Como la API: el intento en un SAVEPOINT; después, el turno existente en la misma transacción.
    const existente = await enA(async (tx) => {
      try {
        await tx.transaction(async (sp) =>
          crearTurno(sp, {
            pacienteId: A.pacienteId,
            profesionalId: otro,
            inicio: await enAsuncion(admin, D, '10:15'),
            duracionMin: 30,
            sedeId: A.sedeId,
          }),
        );
        return null;
      } catch (error) {
        const c = choqueDeTurno(error);
        return c?.turnoId ? obtenerTurno(tx, c.turnoId) : null;
      }
    });
    expect(turnoSchema.parse(existente)).toMatchObject({ id: primero });
    // No quedó nada del intento.
    const delDia = await enA((tx) => consultarAgenda(tx, { desde: D, hasta: D }));
    expect(delDia.turnos.map((t) => t.id)).toEqual([primero]);
    await turno(otro, '10:15', { confirmarPacienteOcupado: true });
    // Pegado no es ocupado.
    await turno(otro, '10:45');
  });

  it('si el otro turno es de una sede que no puede ver, no muestra sus datos', async () => {
    await crearTurnoDePrueba(admin, {
      clinicaId: A.clinica.clinicaId,
      sedeId: sedeB,
      pacienteId: A.pacienteId,
      profesionalId: deB,
      inicio: await enAsuncion(admin, D, '12:00'),
    });
    const f = await fallo(turno(A.profesionalId, '12:00'));
    expect(f.mensaje).toBe(
      'El paciente ya tiene otro turno a esa hora en otra sede. Si querés agendarlo igual, confirmalo.',
    );
    const choque = choqueDeTurno(f.error);
    expect(choque).toMatchObject({
      restriccion: 'turno_paciente_ocupado',
      sedeId: sedeB,
      sedePermitida: false,
    });
    const otroTurno = choque!.turnoId!;
    // El turno de la otra sede no se puede leer; el aviso queda en auditoría (sin datos del paciente).
    expect((await fallo(enA((tx) => obtenerTurno(tx, otroTurno)))).restriccion).toBe(
      'sede_no_permitida',
    );
    await enA((tx) => registrarAvisoPacienteOcupado(tx, otroTurno));
    const eventos = await enTransaccion(
      admin,
      { clinica: A.clinica.clinicaId, usuario: A.clinica.duenoId },
      async (c) =>
        (
          await c.query<{ accion: string; modulo: string; sede_id: string; despues: unknown }>(
            `select accion, modulo, sede_id, despues from app.audit_log
             where entidad = 'turno' and entidad_id = $1 and usuario_id = $2 and accion = 'ver'`,
            [otroTurno, A.recepcion.usuarioId],
          )
        ).rows,
    );
    expect(eventos).toEqual([
      { accion: 'ver', modulo: 'agenda', sede_id: sedeB, despues: { aviso: 'paciente_ocupado' } },
    ]);
  });

  it('un turno cancelado del paciente no cuenta; mover encima de otro avisa igual', async () => {
    const cancelado = await turno(A.profesionalId, '14:00');
    await enA((tx) => cancelarTurno(tx, cancelado, 'Pidió cambiar el día'));
    const tarde = await turno(otro, '14:00');
    const movible = await turno(A.profesionalId, '15:00');
    const inicio = await enAsuncion(admin, D, '14:15');
    const f = await fallo(enA((tx) => editarTurno(tx, movible, { inicio })));
    expect(f.restriccion).toBe('turno_paciente_ocupado');
    expect(choqueDeTurno(f.error)?.turnoId).toBe(tarde);
    expect(
      await enA((tx) => editarTurno(tx, movible, { inicio, confirmarPacienteOcupado: true })),
    ).toBe(true);
  });
});

describe('editar', () => {
  let A: AgendaDePrueba;
  let D: string;
  const enA = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
    como(api, A.clinica.clinicaId, A.recepcion.usuarioId, fn);
  const nuevo = async (hora: string, extra = {}) => {
    const { pacienteId } = await crearPacienteDePrueba(admin, { clinicaId: A.clinica.clinicaId });
    const inicio = await enAsuncion(admin, D, hora);
    return enA((tx) =>
      crearTurno(tx, {
        pacienteId,
        profesionalId: A.profesionalId,
        inicio,
        duracionMin: 30,
        sedeId: A.sedeId,
        ...extra,
      }),
    );
  };

  beforeAll(async () => {
    A = await crearAgendaDePrueba(admin);
    D = await proximoDia(admin, 5);
  });

  it('mover a un hueco libre deja el estado; corrido 15 minutos no choca consigo mismo', async () => {
    const id = await nuevo('09:00');
    await enA((tx) => cambiarEstadoTurno(tx, id, { estado: 'confirmada' }));
    const inicio = await enAsuncion(admin, D, '09:15');
    expect(await enA((tx) => editarTurno(tx, id, { inicio, duracionMin: 45 }))).toBe(true);
    const detalle = await enA((tx) => obtenerTurno(tx, id));
    expect(detalle).toMatchObject({ inicio, duracionMin: 45, estado: 'confirmada' });
    // Mover no es un cambio de estado.
    expect(detalle.estados.map((e) => e.estadoNuevo)).toEqual(['agendada', 'confirmada']);
  });

  it('mover encima de otro turno: superposición con ese turno', async () => {
    const quieto = await nuevo('11:00');
    const movil = await nuevo('12:00');
    const f = await fallo(
      enA(async (tx) => editarTurno(tx, movil, { inicio: await enAsuncion(admin, D, '11:15') })),
    );
    expect(f).toMatchObject({ codigo: '23P01', restriccion: 'turno_profesional_superpuesto' });
    expect(choqueDeTurno(f.error)?.turnoId).toBe(quieto);
  });

  it('nota, tratamiento y sillón: null los borra; sin cambios devuelve false', async () => {
    const id = await nuevo('13:00', { nota: 'Trae radiografía', sillonId: A.sillonId });
    expect(await enA((tx) => editarTurno(tx, id, { nota: 'Trae radiografía' }))).toBe(false);
    expect(await enA((tx) => editarTurno(tx, id, {}))).toBe(false);
    expect(await enA((tx) => editarTurno(tx, id, { nota: null, sillonId: null }))).toBe(true);
    expect(await enA((tx) => obtenerTurno(tx, id))).toMatchObject({ nota: null, sillon: null });
    expect(await enA((tx) => editarTurno(tx, id, { sillonId: A.sillonId }))).toBe(true);
    expect((await enA((tx) => obtenerTurno(tx, id))).sillon?.id).toBe(A.sillonId);
    const { tratamientoId } = await crearTratamientoDePrueba(admin, {
      clinicaId: A.clinica.clinicaId,
    });
    expect(await enA((tx) => editarTurno(tx, id, { tratamientoId }))).toBe(true);
    expect(await enA((tx) => editarTurno(tx, id, { tratamientoId: null }))).toBe(true);
    expect((await enA((tx) => obtenerTurno(tx, id))).tratamiento).toBeNull();
  });

  it('claves y valores inválidos dicen cuál; en sala ya no se mueve', async () => {
    const id = await nuevo('14:00');
    for (const [cambios, campo] of [
      [{ estado: 'atendida' }, 'estado'],
      [{ pacienteId: A.pacienteId }, 'pacienteId'],
      [{ sedeId: 'no-es-uuid' }, 'sedeId'],
      [{ sedeId: null }, 'sedeId'],
      [{ inicio: 'mañana' }, 'inicio'],
      [{ duracionMin: '30' }, 'duracionMin'],
      [{ duracionMin: 12.5 }, 'duracionMin'],
      [{ sillonId: 5 }, 'sillonId'],
    ] as const) {
      const f = await fallo(
        enA((tx) =>
          tx.execute(
            sql`select app.editar_turno(${id}::uuid, ${JSON.stringify(cambios)}::jsonb, false)`,
          ),
        ),
      );
      expect({ campo, restriccion: f.restriccion, columna: f.campo }).toEqual({
        campo,
        restriccion: 'turno_cambios_invalidos',
        columna: campo,
      });
    }
    await enA((tx) => cambiarEstadoTurno(tx, id, { estado: 'en sala' }));
    const f = await fallo(enA((tx) => editarTurno(tx, id, { duracionMin: 60 })));
    expect(f).toMatchObject({ codigo: '55000', restriccion: 'turno_no_editable' });
  });

  it('cambiar de sede sin sillón toma el fijo del tramo de la sede nueva', async () => {
    const clinicaId = A.clinica.clinicaId;
    const { sedeId: sedeB, sillonId: sillonB } = await crearSedeDePrueba(admin, clinicaId);
    await crearHorarioSedeDePrueba(admin, { clinicaId, sedeId: sedeB });
    const { profesionalId } = await crearProfesionalDePrueba(admin, { clinicaId });
    await crearTramoDePrueba(admin, {
      clinicaId,
      profesionalId,
      sedeId: A.sedeId,
      dias: [5],
      desde: '08:00',
      hasta: '12:00',
      sillonId: A.sillonId,
    });
    await crearTramoDePrueba(admin, {
      clinicaId,
      profesionalId,
      sedeId: sedeB,
      dias: [5],
      desde: '14:00',
      hasta: '18:00',
      sillonId: sillonB,
    });
    const dueno = A.clinica.duenoId;
    const id = await como(api, clinicaId, dueno, async (tx) =>
      crearTurno(tx, {
        pacienteId: A.pacienteId,
        profesionalId,
        inicio: await enAsuncion(admin, D, '08:00'),
        duracionMin: 30,
      }),
    );
    expect((await como(api, clinicaId, dueno, (tx) => obtenerTurno(tx, id))).sillon?.id).toBe(
      A.sillonId,
    );
    const tarde = await enAsuncion(admin, D, '15:00');
    await como(api, clinicaId, dueno, (tx) =>
      editarTurno(tx, id, { sedeId: sedeB, inicio: tarde }),
    );
    expect(await como(api, clinicaId, dueno, (tx) => obtenerTurno(tx, id))).toMatchObject({
      sedeId: sedeB,
      sillon: { id: sillonB },
    });
  });

  it('un turno en curso se puede alargar (el inicio no cambia); llevarlo al pasado, no; uno terminado no cambia de duración', async () => {
    const B = await crearAgendaDePrueba(admin, { desde: '00:00', hasta: '24:00' });
    // La clínica en una zona donde ahora son cerca de las 12:00: el turno «de hace un rato» y
    // «de recién» nunca cruzan la medianoche, sin depender del reloj.
    const desplazamiento = 12 - new Date().getUTCHours();
    const zona =
      desplazamiento === 0
        ? 'Etc/GMT'
        : `Etc/GMT${desplazamiento > 0 ? '-' : '+'}${String(Math.abs(desplazamiento))}`;
    await enTransaccion(
      admin,
      { clinica: B.clinica.clinicaId },
      (c) =>
        c.query('update app.clinica set zona_horaria = $1 where id = $2', [
          zona,
          B.clinica.clinicaId,
        ]),
      { confirmar: true },
    );
    const { rows } = await admin.query<{ piso: Date }>(
      `select date_bin('15 minutes', now(), timestamptz '2000-01-01 00:00:00+00') as piso`,
    );
    const piso = rows[0]!.piso.getTime();
    const enCurso = new Date(piso - 15 * 60_000);
    const terminado = new Date(piso - 120 * 60_000);
    const crear = async (inicio: Date) =>
      (
        await crearTurnoDePrueba(admin, {
          clinicaId: B.clinica.clinicaId,
          sedeId: B.sedeId,
          pacienteId: B.pacienteId,
          profesionalId: B.profesionalId,
          inicio,
          duracionMin: 30,
        })
      ).turnoId;
    const enB = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
      como(api, B.clinica.clinicaId, B.recepcion.usuarioId, fn);
    const enCursoId = await crear(enCurso);
    expect(await enB((tx) => editarTurno(tx, enCursoId, { duracionMin: 60 }))).toBe(true);
    expect(await enB((tx) => editarTurno(tx, enCursoId, { sillonId: B.sillonId }))).toBe(true);
    const f = await fallo(
      enB((tx) =>
        editarTurno(tx, enCursoId, { inicio: new Date(enCurso.getTime() - 15 * 60_000) }),
      ),
    );
    expect(f).toMatchObject({ restriccion: 'turno_en_el_pasado', campo: 'inicio' });
    // Terminado: no cambia de duración, sede, profesional ni sillón; la nota sí, y llevarlo a otro
    // horario (futuro) también.
    const terminadoId = await crear(terminado);
    const { profesionalId: otro } = await crearProfesionalDePrueba(admin, {
      clinicaId: B.clinica.clinicaId,
    });
    await crearTramoDePrueba(admin, {
      clinicaId: B.clinica.clinicaId,
      profesionalId: otro,
      sedeId: B.sedeId,
      desde: '00:00',
      hasta: '24:00',
    });
    for (const [cambios, campo] of [
      [{ duracionMin: 45 }, 'duracionMin'],
      [{ profesionalId: otro }, 'profesionalId'],
      [{ sillonId: B.sillonId }, 'sillonId'],
    ] as const) {
      expect(await fallo(enB((tx) => editarTurno(tx, terminadoId, cambios)))).toMatchObject({
        codigo: '55000',
        restriccion: 'turno_terminado',
        campo,
      });
    }
    expect(
      await enB((tx) => editarTurno(tx, terminadoId, { nota: 'No vino, se reprograma' })),
    ).toBe(true);
    expect(await enB((tx) => editarTurno(tx, terminadoId, { sillonId: null }))).toBe(false);
    expect(
      await enB((tx) => editarTurno(tx, terminadoId, { inicio: new Date(piso + 60 * 60_000) })),
    ).toBe(true);
  });

  it('mover vuelve a validar que el paciente esté activo', async () => {
    const { pacienteId } = await crearPacienteDePrueba(admin, { clinicaId: A.clinica.clinicaId });
    const id = await enA(async (tx) =>
      crearTurno(tx, {
        pacienteId,
        profesionalId: A.profesionalId,
        inicio: await enAsuncion(admin, D, '16:00'),
        duracionMin: 30,
        sedeId: A.sedeId,
      }),
    );
    await enTransaccion(
      admin,
      { clinica: A.clinica.clinicaId },
      (c) =>
        c.query("update app.paciente set activo = false, motivo_baja = 'Se mudó' where id = $1", [
          pacienteId,
        ]),
      { confirmar: true },
    );
    expect(await enA((tx) => editarTurno(tx, id, { nota: 'Llamar antes' }))).toBe(true);
    const f = await fallo(
      enA(async (tx) => editarTurno(tx, id, { inicio: await enAsuncion(admin, D, '16:30') })),
    );
    expect(f).toMatchObject({ restriccion: 'turno_paciente_inactivo', campo: 'pacienteId' });
    // Cancelarlo sí se puede.
    expect(await enA((tx) => cancelarTurno(tx, id, 'Se dio de baja'))).toBe(true);
  });
});

describe('sillón al mover', () => {
  let clinicaId: string;
  let dueno: string;
  let D: string;
  let sedeA: string;
  let sedeB: string;
  let sillonA1: string;
  let sillonA2: string;
  let sillonB: string;
  let profesional1: string;
  let profesional2: string;
  let paciente: string;
  const enC = <T>(fn: (tx: TransaccionConecta) => Promise<T>) => como(api, clinicaId, dueno, fn);
  const crear = async (profesionalId: string, hora: string, extra = {}) =>
    enC(async (tx) =>
      crearTurno(tx, {
        pacienteId: paciente,
        profesionalId,
        inicio: await enAsuncion(admin, D, hora),
        duracionMin: 30,
        confirmarPacienteOcupado: true,
        ...extra,
      }),
    );
  const sillonDe = async (id: string) =>
    (await enC((tx) => obtenerTurno(tx, id))).sillon?.id ?? null;

  beforeAll(async () => {
    const A = await crearAgendaDePrueba(admin, { desde: '07:00', hasta: '21:00' });
    clinicaId = A.clinica.clinicaId;
    dueno = A.clinica.duenoId;
    sedeA = A.sedeId;
    sillonA1 = A.sillonId;
    paciente = A.pacienteId;
    D = await proximoDia(admin, 2);
    sillonA2 = await enTransaccion(
      admin,
      { clinica: clinicaId },
      async (c) =>
        (
          await c.query<{ id: string }>(
            `insert into app.sillon (clinica_id, sede_id, nombre) values ($1, $2, 'Sillón 2') returning id`,
            [clinicaId, sedeA],
          )
        ).rows[0]!.id,
      { confirmar: true },
    );
    ({ sedeId: sedeB, sillonId: sillonB } = await crearSedeDePrueba(admin, clinicaId));
    await crearHorarioSedeDePrueba(admin, {
      clinicaId,
      sedeId: sedeB,
      desde: '07:00',
      hasta: '21:00',
    });
    // Profesional 1: mañana en A con el Sillón 1, tarde en A con el Sillón 2, noche en B.
    ({ profesionalId: profesional1 } = await crearProfesionalDePrueba(admin, { clinicaId }));
    for (const [sede, desde, hasta, sillon] of [
      [sedeA, '08:00', '12:00', sillonA1],
      [sedeA, '14:00', '17:00', sillonA2],
      [sedeB, '18:00', '20:00', sillonB],
    ] as const) {
      await crearTramoDePrueba(admin, {
        clinicaId,
        profesionalId: profesional1,
        sedeId: sede,
        dias: [2],
        desde,
        hasta,
        sillonId: sillon,
      });
    }
    // Profesional 2: mañana en A con el Sillón 2.
    ({ profesionalId: profesional2 } = await crearProfesionalDePrueba(admin, { clinicaId }));
    await crearTramoDePrueba(admin, {
      clinicaId,
      profesionalId: profesional2,
      sedeId: sedeA,
      dias: [2],
      desde: '08:00',
      hasta: '12:00',
      sillonId: sillonA2,
    });
  });

  it('el fijo del tramo viejo pasa al fijo del tramo nuevo: otro profesional y otro tramo', async () => {
    // A con el Sillón 1 → B (otro profesional) con el Sillón 2.
    const id = await crear(profesional1, '09:00');
    expect(await sillonDe(id)).toBe(sillonA1);
    await enC((tx) => editarTurno(tx, id, { profesionalId: profesional2 }));
    expect(await sillonDe(id)).toBe(sillonA2);
    // Mañana (Sillón 1) → tarde (Sillón 2), mismo profesional.
    const otro = await crear(profesional1, '10:00');
    expect(await sillonDe(otro)).toBe(sillonA1);
    await enC(async (tx) => editarTurno(tx, otro, { inicio: await enAsuncion(admin, D, '15:00') }));
    expect(await sillonDe(otro)).toBe(sillonA2);
    // Y a otra sede: el fijo del tramo de allá.
    await enC(async (tx) =>
      editarTurno(tx, otro, { sedeId: sedeB, inicio: await enAsuncion(admin, D, '18:30') }),
    );
    expect(await sillonDe(otro)).toBe(sillonB);
  });

  it('uno elegido a mano se conserva; null vuelve al fijo del tramo', async () => {
    // A la mañana el fijo es el Sillón 1: el 2 es elegido a mano y se conserva al moverlo.
    const id = await crear(profesional1, '11:00', { sillonId: sillonA2 });
    expect(await sillonDe(id)).toBe(sillonA2);
    await enC(async (tx) => editarTurno(tx, id, { inicio: await enAsuncion(admin, D, '09:30') }));
    expect(await sillonDe(id)).toBe(sillonA2);
    await enC(async (tx) => editarTurno(tx, id, { duracionMin: 45 }));
    expect(await sillonDe(id)).toBe(sillonA2);
    expect(await enC((tx) => editarTurno(tx, id, { sillonId: null }))).toBe(true);
    expect(await sillonDe(id)).toBe(sillonA1);
    // Un turno de un tramo con sillón fijo no queda sin sillón (no se reserva dos veces).
    expect(await enC((tx) => editarTurno(tx, id, { sillonId: null }))).toBe(false);
    expect(await sillonDe(id)).toBe(sillonA1);
  });
});

describe('agenda, detalle y opciones', () => {
  let A: AgendaDePrueba;
  let D: string;
  let sedeB: string;
  let profesionalB: string;
  let odontologo: string;
  let soloVer: string;
  const enA = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
    como(api, A.clinica.clinicaId, A.recepcion.usuarioId, fn);

  beforeAll(async () => {
    A = await crearAgendaDePrueba(admin, { sillonFijo: true, nombreProfesional: 'Dra. Fija' });
    D = await proximoDia(admin, 6);
    const clinicaId = A.clinica.clinicaId;
    ({ sedeId: sedeB } = await crearSedeDePrueba(admin, clinicaId));
    await crearHorarioSedeDePrueba(admin, { clinicaId, sedeId: sedeB });
    ({ profesionalId: profesionalB } = await crearProfesionalDePrueba(admin, { clinicaId }));
    await crearTramoDePrueba(admin, { clinicaId, profesionalId: profesionalB, sedeId: sedeB });
    odontologo = (
      await crearUsuarioDePrueba(admin, { clinicaId, rol: 'odontologo', sedeIds: [A.sedeId] })
    ).usuarioId;
    const { rolId } = await crearRolDePrueba(admin, { clinicaId, permisos: ['agenda:ver'] });
    soloVer = (await crearUsuarioDePrueba(admin, { clinicaId, rolId, sedeIds: [A.sedeId] }))
      .usuarioId;
    // Alérgico a la penicilina (anamnesis) y con una alerta manual.
    await crearAnamnesisDePrueba(admin, {
      clinicaId,
      pacienteId: A.pacienteId,
      respuestas: [{ codigo: 'alergias', opciones: ['penicilina'], detalle: 'urticaria' }],
    });
    await crearAlertaDePrueba(admin, {
      clinicaId,
      pacienteId: A.pacienteId,
      tipo: 'condicion',
      texto: 'Toma anticoagulantes',
    });
    await crearBloqueoDePrueba(admin, {
      clinicaId,
      profesionalId: A.profesionalId,
      desde: await enAsuncion(admin, D, '16:00'),
      hasta: await enAsuncion(admin, sumarDias(D, 1), '09:00'),
      motivo: 'Congreso',
    });
  });

  it('la agenda trae turnos (sin cancelados salvo que se pidan), tramos con su sillón, bloqueos y horarios', async () => {
    const clinicaId = A.clinica.clinicaId;
    const t1 = await enA(async (tx) =>
      crearTurno(tx, {
        pacienteId: A.pacienteId,
        profesionalId: A.profesionalId,
        inicio: await enAsuncion(admin, D, '10:00'),
        duracionMin: 30,
        sedeId: A.sedeId,
      }),
    );
    const { pacienteId: otro } = await crearPacienteDePrueba(admin, { clinicaId });
    const t2 = await enA(async (tx) =>
      crearTurno(tx, {
        pacienteId: otro,
        profesionalId: A.profesionalId,
        inicio: await enAsuncion(admin, D, '08:00'),
        duracionMin: 60,
        sedeId: A.sedeId,
      }),
    );
    await enA((tx) => cancelarTurno(tx, t2, 'Se enfermó'));
    // Un turno de la otra sede (que recepción no ve).
    await crearTurnoDePrueba(admin, {
      clinicaId,
      sedeId: sedeB,
      pacienteId: otro,
      profesionalId: profesionalB,
      inicio: await enAsuncion(admin, D, '11:00'),
    });
    const agenda = await enA((tx) => consultarAgenda(tx, { desde: D, hasta: sumarDias(D, 1) }));
    expect(agendaSchema.parse(agenda)).toEqual(agenda);
    expect(agenda.desde).toBe(D);
    expect(agenda.hasta).toBe(sumarDias(D, 1));
    expect(agenda.turnos.map((t) => t.id)).toEqual([t1]);
    expect(agenda.turnos[0]).toMatchObject({
      paciente: { id: A.pacienteId, conAlerta: true },
      sillon: { id: A.sillonId, nombre: 'Sillón 1' },
    });
    const conCancelados = await enA((tx) =>
      consultarAgenda(tx, { desde: D, hasta: D, incluirCancelados: true }),
    );
    expect(conCancelados.turnos.map((t) => [t.id, t.estado])).toEqual([
      [t2, 'cancelada'],
      [t1, 'agendada'],
    ]);
    expect(conCancelados.turnos[0]?.cancelacion).toMatchObject({ motivo: 'Se enfermó' });
    // Solo la sede de recepción: su profesional, con un tramo por día y el sillón fijo con nombre.
    expect(agenda.profesionales).toHaveLength(1);
    const sillon = { id: A.sillonId, nombre: 'Sillón 1' };
    expect(agenda.profesionales[0]).toMatchObject({
      id: A.profesionalId,
      nombre: 'Dra. Fija',
      tramos: [
        { fecha: D, sedeId: A.sedeId, horaInicio: '06:00', horaFin: '22:00', sillon },
        { fecha: sumarDias(D, 1), sedeId: A.sedeId, horaInicio: '06:00', horaFin: '22:00', sillon },
      ],
      // Recepción no tiene personal:ver: el bloqueo sin su motivo (puede ser una licencia médica).
      bloqueos: [
        {
          desde: await enAsuncion(admin, D, '16:00'),
          hasta: await enAsuncion(admin, sumarDias(D, 1), '09:00'),
          motivo: null,
        },
      ],
    });
    expect(agenda.horarios.map((h) => [h.sedeId, h.fecha])).toEqual([
      [A.sedeId, D],
      [A.sedeId, sumarDias(D, 1)],
    ]);
    // El dueño ve las dos sedes; con sedeId, solo esa.
    const dueno = await como(api, clinicaId, A.clinica.duenoId, (tx) =>
      consultarAgenda(tx, { desde: D, hasta: D }),
    );
    expect(dueno.turnos).toHaveLength(2);
    expect(
      dueno.profesionales.find((p) => p.id === A.profesionalId)?.bloqueos.map((b) => b.motivo),
    ).toEqual(['Congreso']);
    expect(dueno.profesionales).toHaveLength(2);
    const soloB = await como(api, clinicaId, A.clinica.duenoId, (tx) =>
      consultarAgenda(tx, { desde: D, hasta: D, sedeId: sedeB }),
    );
    expect(soloB.turnos.map((t) => t.sedeId)).toEqual([sedeB]);
    // El bloqueo de las 16:00 quita esos huecos; el sillón del hueco es el fijo del tramo.
    const huecos = await enA((tx) =>
      consultarDisponibilidad(tx, { fecha: D, duracionMin: 30, profesionalId: A.profesionalId }),
    );
    expect(huecos.huecos.at(-1)?.inicio).toBe(await enAsuncion(admin, D, '15:30'));
    expect(huecos.huecos.every((h) => h.sillonId === A.sillonId)).toBe(true);
  });

  it('excluirTurnoId: al mover un turno, su propio lugar cuenta como libre', async () => {
    const id = await enA(async (tx) =>
      crearTurno(tx, {
        pacienteId: A.pacienteId,
        profesionalId: A.profesionalId,
        inicio: await enAsuncion(admin, D, '13:00'),
        duracionMin: 60,
        sedeId: A.sedeId,
        confirmarPacienteOcupado: true,
      }),
    );
    const consulta = { fecha: D, duracionMin: 60, profesionalId: A.profesionalId };
    const trece = await enAsuncion(admin, D, '13:00');
    const sin = await enA((tx) => consultarDisponibilidad(tx, consulta));
    expect(sin.huecos.map((h) => h.inicio)).not.toContain(trece);
    const con = await enA((tx) => consultarDisponibilidad(tx, { ...consulta, excluirTurnoId: id }));
    expect(con.huecos.map((h) => h.inicio)).toContain(trece);
    expect(con.huecos.map((h) => h.inicio)).toContain(await enAsuncion(admin, D, '13:30'));
  });

  it('el detalle muestra las alertas con el criterio de la ficha', async () => {
    const id = await enA(async (tx) =>
      crearTurno(tx, {
        pacienteId: A.pacienteId,
        profesionalId: A.profesionalId,
        inicio: await enAsuncion(admin, D, '12:00'),
        duracionMin: 30,
        sedeId: A.sedeId,
        confirmarPacienteOcupado: true,
      }),
    );
    const recepcion = await enA((tx) => obtenerTurno(tx, id));
    expect(recepcion.alertas).toEqual([
      { origen: 'anamnesis', texto: 'Alergia a la penicilina', tipo: 'alergia', detalle: null },
      { origen: 'manual', texto: 'Toma anticoagulantes', tipo: 'condicion', detalle: null },
    ]);
    const clinico = await como(api, A.clinica.clinicaId, odontologo, (tx) => obtenerTurno(tx, id));
    expect(clinico.alertas[0]).toEqual({
      origen: 'anamnesis',
      texto: 'Alergia a la penicilina',
      tipo: 'alergia',
      detalle: 'urticaria',
    });
    const sinPacientes = await como(api, A.clinica.clinicaId, soloVer, (tx) =>
      obtenerTurno(tx, id),
    );
    expect(sinPacientes.alertas).toEqual([]);
    // Sin pacientes:ver, ni el teléfono ni si tiene alerta.
    expect(sinPacientes.paciente).toMatchObject({ telefono: null, conAlerta: false });
    expect(recepcion.paciente.conAlerta).toBe(true);
    expect(turnoDetalleSchema.parse(sinPacientes)).toEqual(sinPacientes);
    const agendaSinPacientes = await como(api, A.clinica.clinicaId, soloVer, (tx) =>
      consultarAgenda(tx, { desde: D, hasta: D }),
    );
    expect(
      agendaSinPacientes.turnos.every((t) => !t.paciente.conAlerta && t.paciente.telefono === null),
    ).toBe(true);
  });

  it('las opciones del formulario: sedes permitidas y abiertas con sillones, duración en pasos de 15', async () => {
    const clinicaId = A.clinica.clinicaId;
    await crearTratamientoDePrueba(admin, { clinicaId, nombre: 'Corto', duracionMin: 5 });
    await crearTratamientoDePrueba(admin, { clinicaId, nombre: 'Raro', duracionMin: 50 });
    const opciones = await enA((tx) => opcionesAgenda(tx));
    expect(opcionesAgendaSchema.parse(opciones)).toEqual(opciones);
    expect(opciones.sedes.map((s) => s.id)).toEqual([A.sedeId]);
    expect(opciones.sedes[0]?.sillones).toEqual([{ id: A.sillonId, nombre: 'Sillón 1' }]);
    const duraciones = Object.fromEntries(
      opciones.tratamientos.map((t) => [t.nombre, t.duracionMin]),
    );
    expect(duraciones).toMatchObject({ Corto: 15, Raro: 60 });
    expect(opciones.profesionales.length).toBeGreaterThanOrEqual(2);
    const dueno = await como(api, clinicaId, A.clinica.duenoId, (tx) =>
      opcionesAgenda(tx, { sedeId: sedeB }),
    );
    expect(dueno.sedes.map((s) => s.id)).toEqual([sedeB]);
  });
});
