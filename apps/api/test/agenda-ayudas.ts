/**
 * Ayudas de las pruebas de agenda y turnos (Sprint 5): fechas en la zona de la clínica (calculadas
 * por la base, para que coincidan con sus reglas) y un escenario con dos sedes abiertas, una
 * próxima, tres profesionales, pacientes y personas con cada rol.
 */
import { randomUUID } from 'node:crypto';
import {
  crearHorarioSedeDePrueba,
  crearPacienteDePrueba,
  crearProfesionalDePrueba,
  crearRolDePrueba,
  crearSedeDePrueba,
  crearTramoDePrueba,
  crearUsuarioDePrueba,
} from '@conecta/db/pruebas';
import type { RolSistema } from '@conecta/shared';
import { crearClinica, crearPersona, type Clinica, type Prueba } from './ayudas.js';

export const ZONA = 'America/Asuncion';

/** Fecha del calendario en Asunción, `dias` después de hoy («2026-12-08»). */
export async function fechaLocal(prueba: Prueba, dias: number): Promise<string> {
  const { rows } = await prueba.admin.query<{ fecha: string }>(
    `select ((now() at time zone '${ZONA}')::date + $1::int)::text as fecha`,
    [dias],
  );
  const fecha = rows[0]?.fecha;
  if (!fecha) throw new Error('La base no devolvió la fecha.');
  return fecha;
}

/** Instante UTC (ISO, «…Z») de una fecha y hora de Asunción. */
export async function instanteLocal(prueba: Prueba, fecha: string, hora: string): Promise<string> {
  const { rows } = await prueba.admin.query<{ iso: string }>(
    `select to_char((($1::date + $2::time) at time zone '${ZONA}') at time zone 'UTC',
                    'YYYY-MM-DD"T"HH24:MI:SS"Z"') as iso`,
    [fecha, hora],
  );
  const iso = rows[0]?.iso;
  if (!iso) throw new Error('La base no devolvió el instante.');
  return iso;
}

/** Mismo instante (la API puede responder con o sin milisegundos). */
export const mismoInstante = (a: string, b: string): boolean => Date.parse(a) === Date.parse(b);

export interface Profesional {
  id: string;
  nombre: string;
}

export interface Escenario {
  a: Clinica;
  /** Abiertas, horario todos los días de 08:00 a 20:00, un «Sillón 1» cada una. */
  s1: { sedeId: string; sillonId: string };
  s2: { sedeId: string; sillonId: string };
  /** Próxima (no recibe turnos), con horario. */
  s3: { sedeId: string; sillonId: string };
  /** Tramo en S1 de 08:00 a 20:00, sin sillón fijo. */
  acosta: Profesional;
  /** Tramo en S1 de 08:00 a 20:00, sin sillón fijo. */
  benitez: Profesional;
  /** Tramo en S2 de 08:00 a 20:00 con el sillón de S2 fijo. */
  rojas: Profesional;
  /** Tokens. Recepción, odontología y asistente solo con S1; `recepcion12` con S1 y S2. */
  tokens: Record<RolSistema | 'recepcion12' | 'soloAgenda' | 'sinAgenda', string>;
}

/** Token de una persona con un rol propio de la clínica (permisos `modulo:accion`). */
export async function tokenConRol(
  prueba: Prueba,
  clinicaId: string,
  permisos: string[],
  sedes: string[],
): Promise<string> {
  const { rolId } = await crearRolDePrueba(prueba.admin, { clinicaId, permisos });
  const u = await crearUsuarioDePrueba(prueba.admin, {
    clinicaId,
    rolId,
    sedeIds: sedes,
    ...(sedes[0] ? { sedeDefectoId: sedes[0] } : {}),
  });
  return prueba.token({ sub: u.usuarioId, email: u.email, aal: 'aal1', sesion: randomUUID() });
}

export async function paciente(
  prueba: Prueba,
  clinicaId: string,
  nombres = `Paciente ${randomUUID().slice(0, 6)}`,
): Promise<string> {
  return (await crearPacienteDePrueba(prueba.admin, { clinicaId, nombres, telefono: '0981123456' }))
    .pacienteId;
}

export async function armarEscenario(prueba: Prueba): Promise<Escenario> {
  const a = await crearClinica(prueba, { sedes: 2 });
  const clinicaId = a.clinicaId;
  const [s1, s2] = a.sedes as [Escenario['s1'], Escenario['s2']];
  const s3 = await crearSedeDePrueba(prueba.admin, clinicaId, {
    nombre: 'Sede Próxima',
    estado: 'proxima',
  });
  for (const s of [s1, s2, s3]) {
    await crearHorarioSedeDePrueba(prueba.admin, {
      clinicaId,
      sedeId: s.sedeId,
      desde: '08:00',
      hasta: '20:00',
    });
  }
  const profesional = async (
    nombre: string,
    sedeId: string,
    sillonId: string | null,
  ): Promise<Profesional> => {
    const { profesionalId } = await crearProfesionalDePrueba(prueba.admin, { clinicaId, nombre });
    await crearTramoDePrueba(prueba.admin, {
      clinicaId,
      profesionalId,
      sedeId,
      desde: '08:00',
      hasta: '20:00',
      sillonId,
    });
    return { id: profesionalId, nombre };
  };
  const acosta = await profesional('Dra. Acosta', s1.sedeId, null);
  const benitez = await profesional('Dra. Benítez', s1.sedeId, null);
  const rojas = await profesional('Dr. Rojas', s2.sedeId, s2.sillonId);

  const conS1 = { sedes: [s1.sedeId], sedeDefectoId: s1.sedeId };
  const tokens: Escenario['tokens'] = {
    dueno: await a.dueno.token(),
    administracion: await (
      await crearPersona(prueba, clinicaId, { rol: 'administracion' })
    ).token(),
    odontologo: await (
      await crearPersona(prueba, clinicaId, { rol: 'odontologo', ...conS1 })
    ).token(),
    asistente: await (
      await crearPersona(prueba, clinicaId, { rol: 'asistente', ...conS1 })
    ).token(),
    recepcion: await (
      await crearPersona(prueba, clinicaId, { rol: 'recepcion', ...conS1 })
    ).token(),
    recepcion12: await (
      await crearPersona(prueba, clinicaId, {
        rol: 'recepcion',
        sedes: [s1.sedeId, s2.sedeId],
        sedeDefectoId: s1.sedeId,
      })
    ).token(),
    soloAgenda: await tokenConRol(
      prueba,
      clinicaId,
      ['agenda:ver', 'agenda:crear', 'agenda:editar', 'agenda:anular'],
      [s1.sedeId],
    ),
    sinAgenda: await tokenConRol(prueba, clinicaId, ['pacientes:ver'], [s1.sedeId]),
  };
  return { a, s1, s2, s3, acosta, benitez, rojas, tokens };
}
