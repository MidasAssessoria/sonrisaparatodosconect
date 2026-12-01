/** Ayudas de las pruebas de la agenda (Sprint 5). */
import type pg from 'pg';
import { campoDeError, conContexto, crearTurno, type TransaccionConecta } from '../src/index.js';

/** Zona de las clínicas de prueba (la de app.clinica por defecto). */
export const ZONA = 'America/Asuncion';

/** Instante (ISO UTC) de una fecha y hora en Asunción. La conversión la hace la base. */
export async function enAsuncion(pool: pg.Pool, fecha: string, hora: string): Promise<string> {
  const { rows } = await pool.query<{ instante: Date }>(
    `select (($1::date + $2::time) at time zone '${ZONA}') as instante`,
    [fecha, hora],
  );
  return rows[0]!.instante.toISOString();
}

/** Fecha (AAAA-MM-DD) de dentro de 2 a 8 días, en Asunción, que cae en ese día de la semana. */
export async function proximoDia(pool: pg.Pool, dia: number): Promise<string> {
  const { rows } = await pool.query<{ fecha: string }>(
    `select to_char(d, 'YYYY-MM-DD') as fecha
     from generate_series((now() at time zone '${ZONA}')::date + 2,
                          (now() at time zone '${ZONA}')::date + 8, interval '1 day') d
     where extract(dow from d) = $1 limit 1`,
    [dia],
  );
  return rows[0]!.fecha;
}

/** Suma días a una fecha AAAA-MM-DD (calendario, sin zona). */
export function sumarDias(fecha: string, dias: number): string {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** Ejecuta `fn` como app_api con el contexto de esa persona en esa clínica (commit al final). */
export function como<T>(
  pool: pg.Pool,
  clinicaId: string,
  usuarioId: string,
  fn: (tx: TransaccionConecta) => Promise<T>,
): Promise<T> {
  return conContexto(pool, { clinicaId, usuarioId }, fn);
}

export interface Fallo {
  codigo: string;
  restriccion: string | null;
  campo: string | null;
  mensaje: string;
  error: unknown;
}

/** Código, restricción, campo y mensaje de un error de la base (también envuelto por Drizzle). */
export function falloDe(error: unknown): Fallo {
  const c = campoDeError(error);
  if (!c) throw error instanceof Error ? error : new Error(String(error));
  let mensaje = '';
  let actual: unknown = error;
  for (let i = 0; i < 5 && typeof actual === 'object' && actual !== null; i++) {
    const e = actual as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof e.code === 'string' && typeof e.message === 'string') {
      mensaje = e.message;
      break;
    }
    actual = e.cause;
  }
  return { codigo: c.codigoPg, restriccion: c.restriccion, campo: c.campo, mensaje, error };
}

/** El error de la base de una operación que tiene que fallar (código, restricción, campo). */
export async function fallo(promesa: Promise<unknown>): Promise<Fallo> {
  try {
    await promesa;
  } catch (error) {
    return falloDe(error);
  }
  throw new Error('Se esperaba un error y la operación terminó bien.');
}

/** Error para deshacer un SAVEPOINT a propósito. */
class Deshacer extends Error {}

/** ¿Se puede crear ese turno? Lo intenta en un SAVEPOINT y lo deshace siempre. */
export async function seCrea(
  tx: TransaccionConecta,
  datos: Parameters<typeof crearTurno>[1],
): Promise<boolean> {
  try {
    await tx.transaction(async (sp) => {
      await crearTurno(sp, datos);
      throw new Deshacer();
    });
  } catch (error) {
    return error instanceof Deshacer;
  }
  return false;
}
