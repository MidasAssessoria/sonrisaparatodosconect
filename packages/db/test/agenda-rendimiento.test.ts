/**
 * Rendimiento de la agenda con datos realistas: 2 sedes, 8 profesionales (4 por sede, cada uno con
 * su sillón fijo), 2.000 pacientes y unos 6 meses de turnos (5 meses atrás y 1 adelante, lunes a
 * sábado, ~80 % de la grilla de 30 minutos ocupada: ~20.000 turnos). Como app_api, con RLS.
 * CONECTA_RENDIMIENTO=<archivo> agrega los tiempos y los planes a ese archivo.
 */
import { appendFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  consultarAgenda,
  consultarDisponibilidad,
  conContexto,
  obtenerTurno,
  type TransaccionConecta,
} from '../src/index.js';
import {
  crearClinicaDePrueba,
  crearUsuarioDePrueba,
  type ClinicaDePrueba,
} from '../src/pruebas/index.js';
import { seCrea, ZONA } from './agenda-ayudas.js';
import { enTransaccion, nuevoPool, urls, valor } from './ayudas.js';

const SALIDA_RENDIMIENTO = process.env['CONECTA_RENDIMIENTO'];
const admin = nuevoPool(urls().urlAdmin);
const api = nuevoPool(urls().urlApi);

let clinica: ClinicaDePrueba;
let recepcion: string;
let sedes: string[];
let profesionales: { id: string; sede: string }[];
let lunes: string;
let pacienteLibre: string;
let turnos: number;

const enClinica = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
  conContexto(api, { clinicaId: clinica.clinicaId, usuarioId: recepcion }, fn);

/** Segundo mejor de 7 corridas (ms), como la prueba de rendimiento de pacientes. */
async function medir(fn: () => Promise<unknown>): Promise<number> {
  const tiempos: number[] = [];
  await fn();
  for (let i = 0; i < 7; i++) {
    const inicio = performance.now();
    await fn();
    tiempos.push(performance.now() - inicio);
  }
  tiempos.sort((x, y) => x - y);
  return tiempos[1]!;
}

beforeAll(async () => {
  clinica = await crearClinicaDePrueba(admin);
  const datos = await enTransaccion(
    admin,
    { clinica: clinica.clinicaId },
    async (c) => {
      const id = clinica.clinicaId;
      const s = await c.query<{ id: string }>(
        `insert into app.sede (clinica_id, nombre) values ($1, 'Centro'), ($1, 'San Lorenzo') returning id`,
        [id],
      );
      const sedeIds = s.rows.map((f) => f.id);
      await c.query(
        `insert into app.sede_horario (clinica_id, sede_id, dia_semana, hora_inicio, hora_fin)
         select $1, x, d, '07:00', '20:00' from unnest($2::uuid[]) x cross join generate_series(1, 6) d`,
        [id, sedeIds],
      );
      await c.query(
        `insert into app.sillon (clinica_id, sede_id, nombre)
         select $1, x, 'Sillón ' || n from unnest($2::uuid[]) x cross join generate_series(1, 4) n`,
        [id, sedeIds],
      );
      // Profesional n: sede n % 2, sillón fijo (n / 2) + 1 de esa sede, lunes a sábado 08–18.
      const p = await c.query<{ id: string; sede_id: string }>(
        `with nuevos as (
           insert into app.profesional (clinica_id, nombre, color)
           select $1, 'Profesional ' || n, '#2E9BEC' from generate_series(0, 7) n
           returning id, nombre)
         select n.id, ($2::uuid[])[(substr(n.nombre, 13)::int % 2) + 1] as sede_id,
                substr(n.nombre, 13)::int as numero
         from nuevos n`,
        [id, sedeIds],
      );
      await c.query(
        `insert into app.profesional_disponibilidad
           (clinica_id, profesional_id, sede_id, dia_semana, hora_inicio, hora_fin, sillon_id)
         select $1, p.id, p.sede_id, d, '08:00', '18:00',
                (select x.id from app.sillon x where x.sede_id = p.sede_id
                 order by x.nombre offset (p.numero / 2) limit 1)
         from (select (e->>'id')::uuid as id, (e->>'sede_id')::uuid as sede_id, (e->>'numero')::int as numero
               from jsonb_array_elements($2::jsonb) e) p
         cross join generate_series(1, 6) d`,
        [id, JSON.stringify(p.rows)],
      );
      await c.query(
        `insert into app.paciente (clinica_id, nombres, apellidos, telefono)
         select $1, 'Paciente ' || g, 'Rendimiento', '0981' || lpad(g::text, 6, '0')
         from generate_series(1, 2000) g`,
        [id],
      );
      // Grilla de 30 minutos de 08:00 a 18:00, lunes a sábado, de hace 150 días a dentro de 30.
      await c.query(
        `insert into app.turno (clinica_id, sede_id, paciente_id, profesional_id, sillon_id, inicio,
                                duracion_min, estado, cancelado_en, motivo_cancelacion)
         select $1, d.sede_id, pac.ids[(1 + abs(hashtext(g.k)::bigint) % 2000)::int], d.profesional_id, d.sillon_id,
                g.inicio, 30, g.estado,
                case when g.estado = 'cancelada' then g.inicio - interval '1 day' end,
                case when g.estado = 'cancelada' then 'No viene' end
         from app.profesional_disponibilidad d
         cross join (select array_agg(id) as ids from app.paciente where clinica_id = $1) pac
         cross join generate_series((now() at time zone '${ZONA}')::date - 150,
                                    (now() at time zone '${ZONA}')::date + 30, interval '1 day') f
         cross join generate_series(0, 19) n
         cross join lateral (
           select d.id::text || f::text || n::text as k,
                  ((f::date + d.hora_inicio + n * interval '30 minutes') at time zone '${ZONA}') as inicio) b
         cross join lateral (
           select b.k, b.inicio,
                  case when abs(hashtext(b.k || 'e')::bigint) % 20 = 0 then 'cancelada'
                       when b.inicio < now() and abs(hashtext(b.k || 'e')::bigint) % 20 = 1 then 'ausente'
                       when b.inicio < now() then 'atendida'
                       when abs(hashtext(b.k || 'e')::bigint) % 2 = 0 then 'confirmada'
                       else 'agendada' end as estado) g
         where d.clinica_id = $1 and extract(dow from f) = d.dia_semana
           and abs(hashtext(b.k)::bigint) % 10 < 8`,
        [id],
      );
      for (const tabla of [
        'turno',
        'turno_estado_log',
        'paciente',
        'profesional',
        'profesional_disponibilidad',
        'sede_horario',
        'sillon',
      ]) {
        await c.query(`analyze app.${tabla}`);
      }
      const libre = await c.query<{ id: string }>(
        `insert into app.paciente (clinica_id, nombres) values ($1, 'Sin turnos') returning id`,
        [id],
      );
      return {
        sedes: sedeIds,
        profesionales: p.rows.map((f) => ({ id: f.id, sede: f.sede_id })),
        lunes: await valor<string>(
          c,
          `select to_char((now() at time zone '${ZONA}')::date
                          - (extract(isodow from now() at time zone '${ZONA}')::int - 1), 'YYYY-MM-DD')`,
        ),
        turnos: await valor<number>(
          c,
          'select count(*)::int from app.turno where clinica_id = $1',
          [id],
        ),
        pacienteLibre: libre.rows[0]!.id,
      };
    },
    { confirmar: true },
  );
  ({ sedes, profesionales, lunes, turnos, pacienteLibre } = datos);
  recepcion = (
    await crearUsuarioDePrueba(admin, {
      clinicaId: clinica.clinicaId,
      rol: 'recepcion',
      sedeIds: sedes,
    })
  ).usuarioId;
}, 300_000);

const sumarDias = (fecha: string, dias: number) =>
  new Date(Date.parse(`${fecha}T12:00:00Z`) + dias * 86_400_000).toISOString().slice(0, 10);

describe('rendimiento de la agenda (~20.000 turnos en 6 meses)', () => {
  it('la semana de una sede, la de todas, la disponibilidad de un día y crear responden rápido', async () => {
    expect(turnos).toBeGreaterThan(15_000);
    const semana = { desde: lunes, hasta: sumarDias(lunes, 5) };
    const deUnaSede = await enClinica((tx) =>
      consultarAgenda(tx, { ...semana, sedeId: sedes[0]! }),
    );
    // 4 profesionales × 6 días × ~16 turnos (sin los cancelados).
    expect(deUnaSede.turnos.length).toBeGreaterThan(250);
    expect(deUnaSede.profesionales).toHaveLength(4);
    const resultados: Record<string, number> = {};
    resultados['agenda semana una sede'] = await medir(() =>
      enClinica((tx) => consultarAgenda(tx, { ...semana, sedeId: sedes[0]! })),
    );
    resultados['agenda semana todas'] = await medir(() =>
      enClinica((tx) => consultarAgenda(tx, semana)),
    );
    resultados['agenda día con cancelados'] = await medir(() =>
      enClinica((tx) =>
        consultarAgenda(tx, { desde: lunes, hasta: lunes, incluirCancelados: true }),
      ),
    );
    const dia = sumarDias(lunes, 9); // miércoles de la semana que viene
    resultados['disponibilidad día una sede'] = await medir(() =>
      enClinica((tx) =>
        consultarDisponibilidad(tx, { fecha: dia, duracionMin: 30, sedeId: sedes[0]! }),
      ),
    );
    resultados['disponibilidad día todas'] = await medir(() =>
      enClinica((tx) => consultarDisponibilidad(tx, { fecha: dia, duracionMin: 60 })),
    );
    const profesional = profesionales[0]!;
    resultados['disponibilidad un profesional'] = await medir(() =>
      enClinica((tx) =>
        consultarDisponibilidad(tx, { fecha: dia, duracionMin: 30, profesionalId: profesional.id }),
      ),
    );
    const huecos = await enClinica((tx) =>
      consultarDisponibilidad(tx, { fecha: dia, duracionMin: 30, profesionalId: profesional.id }),
    );
    const hueco = huecos.huecos[0];
    if (hueco) {
      resultados['crear (y deshacer)'] = await medir(() =>
        enClinica((tx) =>
          seCrea(tx, {
            pacienteId: pacienteLibre,
            profesionalId: profesional.id,
            inicio: hueco.inicio,
            duracionMin: 30,
            sedeId: hueco.sedeId,
          }),
        ),
      );
    }
    const unTurno = deUnaSede.turnos[0]!.id;
    resultados['detalle de un turno'] = await medir(() =>
      enClinica((tx) => obtenerTurno(tx, unTurno)),
    );
    if (SALIDA_RENDIMIENTO) {
      appendFileSync(
        SALIDA_RENDIMIENTO,
        `Agenda, segundo mejor de 7 corridas (ms), ${String(turnos)} turnos:\n${JSON.stringify(resultados, null, 2)}\n\n`,
      );
    }
    for (const [consulta, ms] of Object.entries(resultados)) {
      expect({ consulta, rapido: ms < 300 }).toEqual({ consulta, rapido: true });
    }
  });

  it('las consultas de la agenda salen por índice (nunca un recorrido de turno)', async () => {
    // Como el dueño de las funciones (las de la agenda son SECURITY DEFINER y estas piezas no las
    // ejecuta app_api), con el contexto de recepción.
    await enTransaccion(admin, { clinica: clinica.clinicaId, usuario: recepcion }, async (c) => {
      const plan = (sentencia: string, parametros: unknown[]) =>
        c
          .query<{ 'QUERY PLAN': string }>(`explain (costs off) ${sentencia}`, parametros)
          .then((r) => r.rows.map((f) => f['QUERY PLAN']).join('\n'));
      const semana = await plan(
        `select d.datos from app.turnos_detallados() d
         where d.sede_id = any ($1::uuid[]) and d.inicio >= $2::timestamptz and d.inicio < $3::timestamptz`,
        [[sedes[0]], `${lunes} 00:00-03`, `${sumarDias(lunes, 6)} 00:00-03`],
      );
      const ventanas = await plan(
        `select * from app.ventanas_turno($1::date, $2::uuid, null, true, null, null, now())`,
        [sumarDias(lunes, 9), sedes[0]],
      );
      if (SALIDA_RENDIMIENTO) {
        appendFileSync(
          SALIDA_RENDIMIENTO,
          `EXPLAIN semana:\n${semana}\n\nEXPLAIN ventanas:\n${ventanas}\n\n`,
        );
      }
      // Por sede y rango de inicio, o por profesional y rango de inicio (según las estadísticas).
      expect(semana).toMatch(
        /(Index Scan using|Bitmap Index Scan on) turno_(sede|profesional)_inicio_idx/,
      );
      expect(semana).not.toMatch(/Seq Scan on turno /);
      expect(ventanas).toMatch(/turno_profesional_superpuesto|turno_profesional_inicio_idx/);
      expect(ventanas).not.toMatch(/Seq Scan on turno /);
    });
  });
});
