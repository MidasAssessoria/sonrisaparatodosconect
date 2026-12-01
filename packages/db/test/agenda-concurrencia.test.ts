/**
 * Concurrencia de la agenda contra Postgres real (R6 del plan): 50 pedidos simultáneos al mismo
 * hueco crean exactamente uno, por profesional y por sillón; los demás reciben el error de
 * superposición tipado con el turno que ganó (nunca un deadlock ni un error genérico). También con
 * inicios distintos que se pisan, con una cancelación en medio y con dos movimientos a la vez.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cancelarTurno,
  choqueDeTurno,
  conContexto,
  crearPool,
  crearTurno,
  editarTurno,
  type TransaccionConecta,
} from '../src/index.js';
import { crearAgendaDePrueba, type AgendaDePrueba } from '../src/pruebas/index.js';
import { enAsuncion, proximoDia } from './agenda-ayudas.js';
import { enTransaccion, nuevoPool, urls, valor } from './ayudas.js';

const admin = nuevoPool(urls().urlAdmin);
const PEDIDOS = 50;
const pool = crearPool(urls().urlApi, { max: PEDIDOS });

let A: AgendaDePrueba;
let D: string;
let pacientes: string[];
let profesionales: string[];

const enA = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
  conContexto(pool, { clinicaId: A.clinica.clinicaId, usuarioId: A.recepcion.usuarioId }, fn);

/** Abre las 50 conexiones antes, así los pedidos salen de verdad juntos. */
async function calentar(): Promise<void> {
  const clientes = await Promise.all(Array.from({ length: PEDIDOS }, () => pool.connect()));
  for (const cliente of clientes) cliente.release();
}

interface Resumen {
  creados: string[];
  choques: { restriccion: string | null; turnoId: string | null; codigo: string }[];
  otros: unknown[];
}

function resumir(resultados: PromiseSettledResult<string>[]): Resumen {
  const resumen: Resumen = { creados: [], choques: [], otros: [] };
  for (const r of resultados) {
    if (r.status === 'fulfilled') {
      resumen.creados.push(r.value);
      continue;
    }
    const choque = choqueDeTurno(r.reason);
    if (choque) {
      let codigo = '?';
      for (let e: unknown = r.reason, i = 0; i < 5 && e; i++) {
        const x = e as { code?: unknown; cause?: unknown };
        if (typeof x.code === 'string') {
          codigo = x.code;
          break;
        }
        e = x.cause;
      }
      resumen.choques.push({ restriccion: choque.restriccion, turnoId: choque.turnoId, codigo });
    } else {
      resumen.otros.push(r.reason);
    }
  }
  return resumen;
}

beforeAll(async () => {
  A = await crearAgendaDePrueba(admin);
  D = await proximoDia(admin, 4);
  // 50 pacientes y 50 profesionales con tramo todos los días en la sede (de un saque).
  ({ pacientes, profesionales } = await enTransaccion(
    admin,
    { clinica: A.clinica.clinicaId },
    async (c) => {
      const p = await c.query<{ id: string }>(
        `insert into app.paciente (clinica_id, nombres)
         select $1, 'Concurrente ' || g from generate_series(1, $2) g returning id`,
        [A.clinica.clinicaId, PEDIDOS],
      );
      const q = await c.query<{ id: string }>(
        `insert into app.profesional (clinica_id, nombre, color)
         select $1, 'Profesional ' || g, '#2E9BEC' from generate_series(1, $2) g returning id`,
        [A.clinica.clinicaId, PEDIDOS],
      );
      await c.query(
        `insert into app.profesional_disponibilidad
           (clinica_id, profesional_id, sede_id, dia_semana, hora_inicio, hora_fin)
         select $1, q, $2, d, '06:00', '22:00' from unnest($3::uuid[]) q cross join generate_series(0, 6) d`,
        [A.clinica.clinicaId, A.sedeId, q.rows.map((f) => f.id)],
      );
      return { pacientes: p.rows.map((f) => f.id), profesionales: q.rows.map((f) => f.id) };
    },
    { confirmar: true },
  ));
  await calentar();
}, 120_000);

afterAll(async () => {
  await pool.end();
});

async function activosEntre(desde: string, hasta: string, filtro: string): Promise<number> {
  return enTransaccion(admin, { clinica: A.clinica.clinicaId }, (c) =>
    valor<number>(
      c,
      `select count(*)::int from app.turno
       where estado in ('agendada', 'confirmada', 'en sala', 'atendida')
         and rango && tstzrange($1, $2) and ${filtro}`,
      [desde, hasta],
    ),
  );
}

describe(`${PEDIDOS} pedidos simultáneos`, () => {
  it('al mismo hueco del mismo profesional: queda exactamente uno; el resto, superposición con ese', async () => {
    const inicio = await enAsuncion(admin, D, '10:00');
    const resultados = await Promise.allSettled(
      pacientes.map((pacienteId) =>
        enA((tx) =>
          crearTurno(tx, {
            pacienteId,
            profesionalId: A.profesionalId,
            inicio,
            duracionMin: 30,
            sedeId: A.sedeId,
          }),
        ),
      ),
    );
    const r = resumir(resultados);
    expect(r.otros).toEqual([]);
    expect(r.creados).toHaveLength(1);
    expect(r.choques).toHaveLength(PEDIDOS - 1);
    expect(
      r.choques.every(
        (c) =>
          c.codigo === '23P01' &&
          c.restriccion === 'turno_profesional_superpuesto' &&
          c.turnoId === r.creados[0],
      ),
    ).toBe(true);
    expect(
      await activosEntre(
        inicio,
        await enAsuncion(admin, D, '10:30'),
        `profesional_id = '${A.profesionalId}'`,
      ),
    ).toBe(1);
  });

  it('al mismo sillón con profesionales distintos: queda exactamente uno', async () => {
    const inicio = await enAsuncion(admin, D, '12:00');
    const resultados = await Promise.allSettled(
      profesionales.map((profesionalId, i) =>
        enA((tx) =>
          crearTurno(tx, {
            pacienteId: pacientes[i]!,
            profesionalId,
            inicio,
            duracionMin: 45,
            sedeId: A.sedeId,
            sillonId: A.sillonId,
          }),
        ),
      ),
    );
    const r = resumir(resultados);
    expect(r.otros).toEqual([]);
    expect(r.creados).toHaveLength(1);
    expect(
      r.choques.every(
        (c) =>
          c.codigo === '23P01' &&
          c.restriccion === 'turno_sillon_superpuesto' &&
          c.turnoId === r.creados[0],
      ),
    ).toBe(true);
    expect(
      await activosEntre(
        inicio,
        await enAsuncion(admin, D, '12:45'),
        `sillon_id = '${A.sillonId}'`,
      ),
    ).toBe(1);
  });

  it('con inicios distintos que se pisan: lo que queda no se superpone y nadie recibe otro error', async () => {
    // 50 turnos de una hora que empiezan cada 15 minutos desde las 06:00 (hasta las 18:15).
    const base = Date.parse(await enAsuncion(admin, D, '06:00'));
    const profesionalId = profesionales[0]!;
    const resultados = await Promise.allSettled(
      pacientes.map((pacienteId, i) =>
        enA((tx) =>
          crearTurno(tx, {
            pacienteId,
            profesionalId,
            inicio: new Date(base + i * 15 * 60_000),
            duracionMin: 60,
            sedeId: A.sedeId,
            // Los pacientes pueden tener turnos de las pruebas de arriba: no es lo que se prueba.
            confirmarPacienteOcupado: true,
          }),
        ),
      ),
    );
    const r = resumir(resultados);
    expect(r.otros).toEqual([]);
    // Cada turno de una hora tapa a lo sumo 7 inicios (3 antes, el suyo, 3 después).
    expect(r.creados.length).toBeGreaterThanOrEqual(Math.ceil(PEDIDOS / 7));
    expect(r.choques.every((c) => c.restriccion === 'turno_profesional_superpuesto')).toBe(true);
    const pisados = await enTransaccion(admin, { clinica: A.clinica.clinicaId }, (c) =>
      valor<number>(
        c,
        `select count(*)::int from app.turno a join app.turno b
           on a.profesional_id = b.profesional_id and a.id < b.id and a.rango && b.rango
         where a.profesional_id = $1
           and a.estado in ('agendada', 'confirmada', 'en sala', 'atendida')
           and b.estado in ('agendada', 'confirmada', 'en sala', 'atendida')`,
        [profesionalId],
      ),
    );
    expect(pisados).toBe(0);
  });

  it('una cancelación en medio de muchos pedidos al mismo hueco: nunca quedan dos', async () => {
    const inicio = await enAsuncion(admin, D, '20:00');
    const profesionalId = profesionales[1]!;
    const datos = (pacienteId: string) => ({
      pacienteId,
      profesionalId,
      inicio,
      duracionMin: 30,
      sedeId: A.sedeId,
      confirmarPacienteOcupado: true,
    });
    const ocupado = await enA((tx) => crearTurno(tx, datos(pacientes[0]!)));
    const antes = pacientes
      .slice(1, 11)
      .map((pacienteId) => enA((tx) => crearTurno(tx, datos(pacienteId))));
    const cancelacion = enA((tx) => cancelarTurno(tx, ocupado, 'Se liberó el hueco')).then(
      () => 'cancelado',
    );
    const despues = pacientes
      .slice(11, 30)
      .map((pacienteId) => enA((tx) => crearTurno(tx, datos(pacienteId))));
    const r = resumir(await Promise.allSettled([...antes, cancelacion, ...despues]));
    expect(r.otros).toEqual([]);
    expect(r.choques.every((c) => c.restriccion === 'turno_profesional_superpuesto')).toBe(true);
    expect(
      await activosEntre(
        inicio,
        await enAsuncion(admin, D, '20:30'),
        `profesional_id = '${profesionalId}'`,
      ),
    ).toBeLessThanOrEqual(1);
    // La cancelación siempre termina bien.
    expect(r.creados).toContain('cancelado');
  });

  it('dos movimientos al mismo hueco a la vez: gana uno', async () => {
    const profesionalId = profesionales[2]!;
    const crear = async (hora: string, paciente: string) =>
      enA(async (tx) =>
        crearTurno(tx, {
          pacienteId: paciente,
          profesionalId,
          inicio: await enAsuncion(admin, D, hora),
          duracionMin: 30,
          // Los pacientes ya tienen turnos de las pruebas de arriba: no es lo que se prueba acá.
          confirmarPacienteOcupado: true,
          sedeId: A.sedeId,
        }),
      );
    const turnos = await Promise.all(
      // Antes de las 12:00: a esa hora este profesional pudo ganar la carrera del sillón.
      ['06:00', '07:00', '08:00', '09:00', '10:00', '11:00'].map((hora, i) =>
        crear(hora, pacientes[i]!),
      ),
    );
    const destino = await enAsuncion(admin, D, '15:00');
    const r = resumir(
      await Promise.allSettled(
        turnos.map((id) =>
          enA((tx) =>
            editarTurno(tx, id, { inicio: destino, confirmarPacienteOcupado: true }),
          ).then(() => id),
        ),
      ),
    );
    expect(r.otros).toEqual([]);
    expect(r.creados).toHaveLength(1);
    expect(r.choques.every((c) => c.turnoId === r.creados[0])).toBe(true);
  });
});
