/**
 * Ayudas de las pruebas del odontograma (Sprint 6). Las generales están en `ayudas.ts`.
 */
import { crearEntradaHistorialDePrueba, crearHallazgoDePrueba } from '@conecta/db/pruebas';
import {
  errorConflictoOdontogramaSchema,
  odontogramaSchema,
  resultadoCambioOdontogramaSchema,
  type Odontograma,
  type ResultadoCambioOdontograma,
} from '@conecta/shared';
import { expect } from 'vitest';
import type { z } from 'zod';
import { comoSistema, segun, type Prueba } from './ayudas.js';

export type ConflictoOdontograma = z.infer<typeof errorConflictoOdontogramaSchema>;

/** Hallazgo cargado como administración (sin la API). */
export async function hallazgo(
  prueba: Prueba,
  clinicaId: string,
  pacienteId: string,
  datos: Omit<Parameters<typeof crearHallazgoDePrueba>[1], 'clinicaId' | 'pacienteId'>,
): Promise<string> {
  return (await crearHallazgoDePrueba(prueba.admin, { clinicaId, pacienteId, ...datos }))
    .hallazgoId;
}

/** Entrada del historial cargada como administración (sin la API). */
export async function entrada(
  prueba: Prueba,
  clinicaId: string,
  pacienteId: string,
  datos: Omit<Parameters<typeof crearEntradaHistorialDePrueba>[1], 'clinicaId' | 'pacienteId'>,
): Promise<string> {
  return (await crearEntradaHistorialDePrueba(prueba.admin, { clinicaId, pacienteId, ...datos }))
    .entradaId;
}

/** `POST /pacientes/:id/odontograma/cambios` (sin esperar nada). */
export function pedirCambio(prueba: Prueba, token: string, pacienteId: string, cambio: object) {
  return prueba.pedir('post', `/pacientes/${pacienteId}/odontograma/cambios`, {
    token,
    cuerpo: cambio,
  });
}

/** Un cambio que tiene que salir bien (200), validado contra el contrato. */
export async function cambio(
  prueba: Prueba,
  token: string,
  pacienteId: string,
  datos: object,
): Promise<ResultadoCambioOdontograma> {
  const respuesta = await pedirCambio(prueba, token, pacienteId, datos);
  expect(respuesta.status, JSON.stringify(respuesta.body)).toBe(200);
  return segun(resultadoCambioOdontogramaSchema, respuesta.body);
}

/** Un 409 del odontograma, validado contra `errorConflictoOdontogramaSchema`. */
export async function conflicto(pedido: PromiseLike<{ status: number; body: unknown }>) {
  const respuesta = await pedido;
  expect(respuesta.status, JSON.stringify(respuesta.body)).toBe(409);
  return segun(errorConflictoOdontogramaSchema, respuesta.body);
}

/** `GET /pacientes/:id/odontograma` (200), validado contra el contrato. */
export async function odontograma(
  prueba: Prueba,
  token: string,
  pacienteId: string,
): Promise<Odontograma> {
  const respuesta = await prueba
    .pedir('get', `/pacientes/${pacienteId}/odontograma`, { token })
    .expect(200);
  return segun(odontogramaSchema, respuesta.body);
}

/** Nombre de un usuario (lo que la base pone en `detectadoPor`, `realizadoPor`…). */
export async function nombreDe(
  prueba: Prueba,
  clinicaId: string,
  usuarioId: string,
): Promise<string> {
  const { rows } = await comoSistema<{ nombre: string }>(
    prueba.admin,
    clinicaId,
    'select nombre from app.usuario where id = $1',
    [usuarioId],
  );
  const nombre = rows[0]?.nombre;
  if (!nombre) throw new Error('No se encontró el usuario.');
  return nombre;
}

export interface EventoVer {
  usuario_id: string | null;
  modulo: string | null;
  entidad_id: string | null;
  despues: Record<string, unknown> | null;
}

/** Eventos `ver` de una entidad sobre un paciente (`detalle.pacienteId`), del más viejo al más nuevo. */
export async function eventosVer(
  prueba: Prueba,
  clinicaId: string,
  entidad: 'hallazgo_dental' | 'historial_diente',
  pacienteId: string,
): Promise<EventoVer[]> {
  const { rows } = await comoSistema<EventoVer>(
    prueba.admin,
    clinicaId,
    `select usuario_id, modulo, entidad_id, despues from app.audit_log
     where clinica_id = $1 and entidad = $2 and accion = 'ver' and despues ->> 'pacienteId' = $3
     order by fecha, id`,
    [clinicaId, entidad, pacienteId],
  );
  return rows;
}

/** ¿Sigue vigente el hallazgo? (como administración). */
export async function vigente(prueba: Prueba, clinicaId: string, id: string): Promise<boolean> {
  const { rows } = await comoSistema<{ vigente: boolean }>(
    prueba.admin,
    clinicaId,
    'select vigente_hasta is null as vigente from app.hallazgo_dental where id = $1',
    [id],
  );
  const fila = rows[0];
  if (!fila) throw new Error('No se encontró el hallazgo.');
  return fila.vigente;
}
