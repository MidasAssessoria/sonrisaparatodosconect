/**
 * Agenda (0031–0032), como app_api: crear con lo mínimo, turnos pegados y superposición (por
 * profesional y por sillón, con quién atiende y de qué hora a qué hora), cancelado y ausente liberan
 * el hueco (y no se reactivan), «Todas» (sede del tramo, sillón fijo), validaciones de los datos.
 * Bordes de horario y zona: agenda-horario.test.ts; paciente ocupado, editar, agenda y detalle:
 * agenda-edicion.test.ts; estados: agenda-estados.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { disponibilidadSchema, turnoDetalleSchema } from '@conecta/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  cambiarEstadoTurno,
  cancelarTurno,
  choqueDeTurno,
  consultarDisponibilidad,
  crearTurno,
  editarTurno,
  obtenerTurno,
  type TransaccionConecta,
} from '../src/index.js';
import {
  crearAgendaDePrueba,
  crearHorarioSedeDePrueba,
  crearPacienteDePrueba,
  crearProfesionalDePrueba,
  crearSedeDePrueba,
  crearTramoDePrueba,
  crearTratamientoDePrueba,
  crearTurnoDePrueba,
  crearUsuarioDePrueba,
  type AgendaDePrueba,
} from '../src/pruebas/index.js';
import { como, enAsuncion, fallo, proximoDia } from './agenda-ayudas.js';
import { enTransaccion, nuevoPool, urls, valor } from './ayudas.js';

const admin = nuevoPool(urls().urlAdmin);
const api = nuevoPool(urls().urlApi);

async function nombreDe(usuarioId: string): Promise<string> {
  return enTransaccion(admin, { usuario: usuarioId }, (c) =>
    valor<string>(c, 'select nombre from app.usuario where id = $1', [usuarioId]),
  );
}

describe('crear turnos', () => {
  let A: AgendaDePrueba;
  let D: string;
  const enA = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
    como(api, A.clinica.clinicaId, A.recepcion.usuarioId, fn);
  const pacientes: string[] = [];

  beforeAll(async () => {
    A = await crearAgendaDePrueba(admin, { nombreProfesional: 'Dra. Acosta' });
    D = await proximoDia(admin, 3);
    for (let i = 0; i < 6; i++) {
      pacientes.push(
        (await crearPacienteDePrueba(admin, { clinicaId: A.clinica.clinicaId })).pacienteId,
      );
    }
  });

  it('recepción crea un turno con lo mínimo y lo ve completo, con su registro y su auditoría', async () => {
    const inicio = await enAsuncion(admin, D, '10:00');
    const id = await enA((tx) =>
      crearTurno(tx, {
        pacienteId: A.pacienteId,
        profesionalId: A.profesionalId,
        inicio,
        duracionMin: 30,
        sedeId: A.sedeId,
        nota: '  Primera consulta  ',
      }),
    );
    const detalle = await enA((tx) => obtenerTurno(tx, id));
    expect(turnoDetalleSchema.parse(detalle)).toEqual(detalle);
    const recepcion = await nombreDe(A.recepcion.usuarioId);
    expect(detalle).toMatchObject({
      id,
      sedeId: A.sedeId,
      paciente: { id: A.pacienteId, conAlerta: false },
      profesional: { id: A.profesionalId, nombre: 'Dra. Acosta' },
      sillon: null,
      tratamiento: null,
      inicio,
      fin: new Date(Date.parse(inicio) + 30 * 60_000).toISOString(),
      duracionMin: 30,
      estado: 'agendada',
      origen: 'recepcion',
      nota: 'Primera consulta',
      cancelacion: null,
      creadoPor: recepcion,
      alertas: [],
    });
    expect(detalle.estados).toEqual([
      {
        estadoAnterior: null,
        estadoNuevo: 'agendada',
        por: recepcion,
        en: expect.any(String) as string,
        motivo: null,
      },
    ]);
    const auditoria = await enTransaccion(
      admin,
      { clinica: A.clinica.clinicaId, usuario: A.clinica.duenoId },
      async (c) =>
        (
          await c.query<{ accion: string; modulo: string; sede_id: string; usuario_id: string }>(
            `select accion, modulo, sede_id, usuario_id from app.audit_log
             where entidad = 'turno' and entidad_id = $1`,
            [id],
          )
        ).rows,
    );
    expect(auditoria).toEqual([
      { accion: 'crear', modulo: 'agenda', sede_id: A.sedeId, usuario_id: A.recepcion.usuarioId },
    ]);
  });

  it('turnos pegados sí; si se pisan, el error dice quién atiende y de qué hora a qué hora', async () => {
    const enD = (hora: string) => enAsuncion(admin, D, hora);
    const crear = (hora: string, paciente: string, duracionMin = 30) =>
      enD(hora).then((inicio) =>
        enA((tx) =>
          crearTurno(tx, {
            pacienteId: paciente,
            profesionalId: A.profesionalId,
            inicio,
            duracionMin,
            sedeId: A.sedeId,
          }),
        ),
      );
    const primero = await crear('11:00', pacientes[0]!);
    await crear('11:30', pacientes[1]!); // pegado después
    await crear('10:30', pacientes[2]!); // pegado antes
    for (const [hora, duracion] of [
      ['11:15', 30],
      ['10:45', 30],
      ['10:45', 90],
      ['11:00', 15],
    ] as const) {
      const f = await fallo(crear(hora, pacientes[3]!, duracion));
      expect({ hora, codigo: f.codigo, restriccion: f.restriccion, campo: f.campo }).toEqual({
        hora,
        codigo: '23P01',
        restriccion: 'turno_profesional_superpuesto',
        campo: 'inicio',
      });
      const choque = choqueDeTurno(f.error);
      expect(choque).toMatchObject({
        restriccion: 'turno_profesional_superpuesto',
        sedeId: A.sedeId,
        sedePermitida: true,
        profesionalId: A.profesionalId,
        sillonId: null,
      });
      // Choca con el primero que encuentra en orden de inicio.
      expect(f.mensaje).toMatch(
        /^Ese horario ya está ocupado: Dra\. Acosta atiende de 1[01]:[03]0 a 1[01]:[03]0\.$/,
      );
    }
    const f = await fallo(crear('11:15', pacientes[3]!));
    expect(f.mensaje).toBe('Ese horario ya está ocupado: Dra. Acosta atiende de 11:00 a 11:30.');
    // El detail lleva solo ids: nada del paciente ni del horario.
    const detalle = (f.error as { cause?: { detail?: string } }).cause?.detail ?? '';
    expect(Object.keys(JSON.parse(detalle) as object).sort()).toEqual(
      ['profesionalId', 'restriccion', 'sedeId', 'sedePermitida', 'sillonId', 'turnoId'].sort(),
    );
    expect(choqueDeTurno(f.error)?.turnoId).toBe(primero);
  });

  it('el sillón no se pisa aunque atiendan profesionales distintos', async () => {
    const { profesionalId: otro } = await crearProfesionalDePrueba(admin, {
      clinicaId: A.clinica.clinicaId,
      nombre: 'Dr. Rojas',
    });
    await crearTramoDePrueba(admin, {
      clinicaId: A.clinica.clinicaId,
      profesionalId: otro,
      sedeId: A.sedeId,
    });
    await enA(async (tx) =>
      crearTurno(tx, {
        pacienteId: pacientes[0]!,
        profesionalId: A.profesionalId,
        inicio: await enAsuncion(admin, D, '12:00'),
        duracionMin: 30,
        sedeId: A.sedeId,
        sillonId: A.sillonId,
      }),
    );
    const f = await fallo(
      enA(async (tx) =>
        crearTurno(tx, {
          pacienteId: pacientes[1]!,
          profesionalId: otro,
          inicio: await enAsuncion(admin, D, '12:15'),
          duracionMin: 30,
          sedeId: A.sedeId,
          sillonId: A.sillonId,
        }),
      ),
    );
    expect(f).toMatchObject({
      codigo: '23P01',
      restriccion: 'turno_sillon_superpuesto',
      campo: 'sillonId',
      mensaje: 'Ese sillón ya está ocupado: Dra. Acosta atiende en Sillón 1 de 12:00 a 12:30.',
    });
    expect(choqueDeTurno(f.error)).toMatchObject({ sillonId: A.sillonId, sedePermitida: true });
    // Sin sillón, el otro profesional sí puede atender a esa hora.
    await enA(async (tx) =>
      crearTurno(tx, {
        pacienteId: pacientes[1]!,
        profesionalId: otro,
        inicio: await enAsuncion(admin, D, '12:15'),
        duracionMin: 30,
        sedeId: A.sedeId,
      }),
    );
  });

  it('cancelado y ausente liberan el hueco; reactivar no existe', async () => {
    const inicio = await enAsuncion(admin, D, '13:00');
    const datos = {
      pacienteId: pacientes[4]!,
      profesionalId: A.profesionalId,
      inicio,
      duracionMin: 30,
      sedeId: A.sedeId,
    };
    const cancelado = await enA((tx) => crearTurno(tx, datos));
    expect(await enA((tx) => cancelarTurno(tx, cancelado, 'El paciente avisó'))).toBe(true);
    const nuevo = await enA((tx) => crearTurno(tx, { ...datos, pacienteId: pacientes[5]! }));
    expect(nuevo).not.toBe(cancelado);

    // Ausente: un turno que ya pasó.
    const pasado = new Date(Math.floor((Date.now() - 2 * 86_400_000) / 900_000) * 900_000);
    const { turnoId: ausente } = await crearTurnoDePrueba(admin, {
      clinicaId: A.clinica.clinicaId,
      sedeId: A.sedeId,
      pacienteId: pacientes[4]!,
      profesionalId: A.profesionalId,
      inicio: pasado,
    });
    expect(await enA((tx) => cambiarEstadoTurno(tx, ausente, { estado: 'ausente' }))).toBe(true);
    // El hueco queda libre: la exclusión deja otro turno ahí.
    await crearTurnoDePrueba(admin, {
      clinicaId: A.clinica.clinicaId,
      sedeId: A.sedeId,
      pacienteId: pacientes[5]!,
      profesionalId: A.profesionalId,
      inicio: pasado,
    });

    for (const id of [cancelado, ausente]) {
      for (const estado of ['agendada', 'confirmada', 'en sala', 'atendida'] as const) {
        expect(
          (await fallo(enA((tx) => cambiarEstadoTurno(tx, id, { estado, motivo: 'Reactivar' }))))
            .restriccion,
        ).toBe('turno_estado_final');
      }
      expect((await fallo(enA((tx) => cancelarTurno(tx, id, 'Otra vez')))).restriccion).toBe(
        'turno_estado_final',
      );
      expect((await fallo(enA((tx) => editarTurno(tx, id, { nota: 'x' })))).restriccion).toBe(
        'turno_no_editable',
      );
    }
  });

  it('cancelado y ausente: el mismo estado no es un cambio (false), cualquier otro es final', async () => {
    const pasado = new Date(Math.floor((Date.now() - 3 * 86_400_000) / 900_000) * 900_000);
    const { turnoId } = await crearTurnoDePrueba(admin, {
      clinicaId: A.clinica.clinicaId,
      sedeId: A.sedeId,
      pacienteId: pacientes[3]!,
      profesionalId: A.profesionalId,
      inicio: pasado,
      estado: 'ausente',
    });
    expect(await enA((tx) => cambiarEstadoTurno(tx, turnoId, { estado: 'ausente' }))).toBe(false);
  });

  it('«Todas»: la sede sale del tramo del profesional; el sillón, del fijo del tramo', async () => {
    const clinicaId = A.clinica.clinicaId;
    const { sedeId: sedeB, sillonId: sillonB } = await crearSedeDePrueba(admin, clinicaId, {
      nombre: 'San Lorenzo',
    });
    await crearHorarioSedeDePrueba(admin, {
      clinicaId,
      sedeId: sedeB,
      desde: '08:00',
      hasta: '20:00',
    });
    const { profesionalId: viajero } = await crearProfesionalDePrueba(admin, {
      clinicaId,
      nombre: 'Dra. Duarte',
    });
    const dia = 3;
    await crearTramoDePrueba(admin, {
      clinicaId,
      profesionalId: viajero,
      sedeId: A.sedeId,
      dias: [dia],
      desde: '08:00',
      hasta: '12:00',
    });
    await crearTramoDePrueba(admin, {
      clinicaId,
      profesionalId: viajero,
      sedeId: sedeB,
      dias: [dia],
      desde: '14:00',
      hasta: '18:00',
      sillonId: sillonB,
    });
    const ambas = await crearUsuarioDePrueba(admin, {
      clinicaId,
      rol: 'recepcion',
      sedeIds: [A.sedeId, sedeB],
    });
    const comoAmbas = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
      como(api, clinicaId, ambas.usuarioId, fn);
    const crear = (hora: string, paciente: string) =>
      enAsuncion(admin, D, hora).then((inicio) =>
        comoAmbas((tx) =>
          crearTurno(tx, { pacienteId: paciente, profesionalId: viajero, inicio, duracionMin: 30 }),
        ),
      );
    const manana = await crear('09:00', pacientes[0]!);
    const tarde = await crear('15:00', pacientes[1]!);
    expect(await comoAmbas((tx) => obtenerTurno(tx, manana))).toMatchObject({
      sedeId: A.sedeId,
      sillon: null,
    });
    expect(await comoAmbas((tx) => obtenerTurno(tx, tarde))).toMatchObject({
      sedeId: sedeB,
      sillon: { id: sillonB, nombre: 'Sillón 1' },
    });
    expect(await fallo(crear('13:00', pacientes[2]!))).toMatchObject({
      codigo: '22023',
      restriccion: 'turno_sin_tramo',
      campo: 'sedeId',
    });
    // Empieza en el tramo de la mañana pero no entra entero: la sede es esa y el error, el tramo.
    expect(await fallo(crear('11:45', pacientes[2]!))).toMatchObject({
      restriccion: 'turno_fuera_de_tramo',
      campo: 'inicio',
    });
    // Con la sede equivocada para esa hora: fuera de tramo.
    const f = await fallo(
      enAsuncion(admin, D, '09:30').then((inicio) =>
        comoAmbas((tx) =>
          crearTurno(tx, {
            pacienteId: pacientes[2]!,
            profesionalId: viajero,
            inicio,
            duracionMin: 30,
            sedeId: sedeB,
          }),
        ),
      ),
    );
    expect(f).toMatchObject({ restriccion: 'turno_fuera_de_tramo', campo: 'inicio' });
    expect(f.mensaje).toContain('14:00 a 18:00');
    // Disponibilidad «Todas»: las dos sedes, cada una en su tramo; la tarde con el sillón fijo.
    const disponibles = await comoAmbas((tx) =>
      consultarDisponibilidad(tx, { fecha: D, duracionMin: 30, profesionalId: viajero }),
    );
    expect(disponibilidadSchema.parse(disponibles)).toEqual(disponibles);
    const porSede = (sede: string) => disponibles.huecos.filter((h) => h.sedeId === sede);
    expect(porSede(A.sedeId).map((h) => h.inicio)[0]).toBe(await enAsuncion(admin, D, '08:00'));
    expect(porSede(A.sedeId).every((h) => h.sillonId === null)).toBe(true);
    expect(porSede(sedeB).every((h) => h.sillonId === sillonB)).toBe(true);
    expect(porSede(sedeB).at(-1)?.inicio).toBe(await enAsuncion(admin, D, '17:30'));
    // 08:00–12:00 y 14:00–18:00 dan 15 + 15 inicios de 30 minutos cada 15; cada turno de 30 quita
    // 3 (el que empieza 15 antes, el suyo y el que empieza 15 después).
    expect(disponibles.huecos).toHaveLength(24);
    const nueve = await enAsuncion(admin, D, '09:00');
    expect(disponibles.huecos.some((h) => h.inicio === nueve)).toBe(false);
  });

  it('sillón de otra sede o inactivo; pasos de 15; duración', async () => {
    const clinicaId = A.clinica.clinicaId;
    const { sillonId: ajeno } = await crearSedeDePrueba(admin, clinicaId);
    const inicio = await enAsuncion(admin, D, '16:00');
    const base = {
      pacienteId: pacientes[0]!,
      profesionalId: A.profesionalId,
      inicio,
      duracionMin: 30,
      sedeId: A.sedeId,
    };
    expect(await fallo(enA((tx) => crearTurno(tx, { ...base, sillonId: ajeno })))).toMatchObject({
      codigo: '22023',
      restriccion: 'turno_sillon_invalido',
      campo: 'sillonId',
    });
    const inactivo = await enTransaccion(
      admin,
      { clinica: clinicaId, usuario: A.clinica.duenoId },
      (c) =>
        valor<string>(
          c,
          `insert into app.sillon (clinica_id, sede_id, nombre, activo) values ($1, $2, 'Viejo', false)
           returning id`,
          [clinicaId, A.sedeId],
        ),
      { confirmar: true },
    );
    expect(
      (await fallo(enA((tx) => crearTurno(tx, { ...base, sillonId: inactivo })))).restriccion,
    ).toBe('turno_sillon_invalido');
    for (const [cambio, restriccion, campo] of [
      [{ inicio: await enAsuncion(admin, D, '16:10') }, 'turno_inicio_paso', 'inicio'],
      [{ inicio: await enAsuncion(admin, D, '16:00:30') }, 'turno_inicio_paso', 'inicio'],
      [{ duracionMin: 20 }, 'turno_duracion', 'duracionMin'],
      [{ duracionMin: 0 }, 'turno_duracion', 'duracionMin'],
      [{ duracionMin: 495 }, 'turno_duracion', 'duracionMin'],
      [{ nota: 'x'.repeat(501) }, 'turno_nota', 'nota'],
    ] as const) {
      expect(await fallo(enA((tx) => crearTurno(tx, { ...base, ...cambio })))).toMatchObject({
        codigo: '22023',
        restriccion,
        campo,
      });
    }
  });

  it('paciente, profesional y tratamiento: activos y de la clínica', async () => {
    const clinicaId = A.clinica.clinicaId;
    const inicio = await enAsuncion(admin, D, '17:00');
    const base = {
      pacienteId: pacientes[0]!,
      profesionalId: A.profesionalId,
      inicio,
      duracionMin: 30,
      sedeId: A.sedeId,
    };
    const { pacienteId: dadoDeBaja } = await crearPacienteDePrueba(admin, {
      clinicaId,
      activo: false,
    });
    expect(
      await fallo(enA((tx) => crearTurno(tx, { ...base, pacienteId: dadoDeBaja }))),
    ).toMatchObject({
      codigo: '22023',
      restriccion: 'turno_paciente_inactivo',
      campo: 'pacienteId',
    });
    expect(
      await fallo(enA((tx) => crearTurno(tx, { ...base, pacienteId: randomUUID() }))),
    ).toMatchObject({
      codigo: 'P0002',
      restriccion: 'paciente_no_encontrado',
      campo: 'pacienteId',
    });
    expect(
      await fallo(enA((tx) => crearTurno(tx, { ...base, profesionalId: randomUUID() }))),
    ).toMatchObject({
      codigo: 'P0002',
      restriccion: 'profesional_no_encontrado',
      campo: 'profesionalId',
    });
    const { profesionalId: inactivo } = await crearProfesionalDePrueba(admin, { clinicaId });
    await crearTramoDePrueba(admin, { clinicaId, profesionalId: inactivo, sedeId: A.sedeId });
    await enTransaccion(
      admin,
      { clinica: clinicaId, usuario: A.clinica.duenoId },
      (c) => c.query('update app.profesional set activo = false where id = $1', [inactivo]),
      { confirmar: true },
    );
    expect(
      await fallo(enA((tx) => crearTurno(tx, { ...base, profesionalId: inactivo }))),
    ).toMatchObject({
      codigo: '22023',
      restriccion: 'turno_profesional_inactivo',
      campo: 'profesionalId',
    });
    const { tratamientoId } = await crearTratamientoDePrueba(admin, {
      clinicaId,
      nombre: 'Limpieza',
    });
    const { tratamientoId: viejo } = await crearTratamientoDePrueba(admin, { clinicaId });
    await enTransaccion(
      admin,
      { clinica: clinicaId, usuario: A.clinica.duenoId },
      (c) => c.query('update app.tratamiento set activo = false where id = $1', [viejo]),
      { confirmar: true },
    );
    expect(
      await fallo(enA((tx) => crearTurno(tx, { ...base, tratamientoId: viejo }))),
    ).toMatchObject({
      codigo: '22023',
      restriccion: 'turno_tratamiento_invalido',
      campo: 'tratamientoId',
    });
    const id = await enA((tx) => crearTurno(tx, { ...base, tratamientoId }));
    expect((await enA((tx) => obtenerTurno(tx, id))).tratamiento).toEqual({
      id: tratamientoId,
      nombre: 'Limpieza',
    });
  });
});
