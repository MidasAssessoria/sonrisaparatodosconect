/**
 * Rendimiento del odontograma: un paciente con años de historia (cientos de hallazgos cerrados) en
 * una clínica con muchos pacientes. Abrir su odontograma, leer un diente y marcar responden rápido,
 * y la consulta de los vigentes usa el índice parcial (no recorre la historia).
 */
import { appendFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  aplicarCambioOdontograma,
  crearPool,
  hallazgosDiente,
  historialDiente,
  obtenerOdontograma,
  type TransaccionConecta,
} from '../src/index.js';
import { enTransaccion, nuevoPool, urls } from './ayudas.js';
import { como, crearFichaDePrueba, nuevo, type FichaDePrueba } from './odontograma-ayudas.js';

const admin = nuevoPool(urls().urlAdmin);
const api = crearPool(urls().urlApi, { max: 2 });
const SALIDA_RENDIMIENTO = process.env['SALIDA_RENDIMIENTO'];

/** Hallazgos cerrados del paciente con historia, y de los demás pacientes de la clínica. */
const CERRADOS_PACIENTE = 800;
const OTROS_PACIENTES = 300;
const CERRADOS_POR_OTRO = 60;

let F: FichaDePrueba;
const enFicha = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
  como(api, F.clinicaId, F.odontologo.usuarioId, fn);

/** Segundo mejor de 7 corridas (ms), como las otras pruebas de rendimiento. */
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
  F = await crearFichaDePrueba(admin);
  await enTransaccion(
    admin,
    { clinica: F.clinicaId },
    async (c) => {
      const tipos = `(array['corona','endodoncia','sellante','implante','protesis','fractura',
                            'lesion_periapical','reabsorcion','fistula','periodontal'])`;
      const dientes = `(array[11,12,13,14,15,16,17,18,21,22,23,24,25,26,27,28,
                              31,32,33,34,35,36,37,38,41,42,43,44,45,46,47,48])`;
      // Años de historia: hallazgos abiertos y cerrados uno tras otro, un día cada uno.
      await c.query(
        `insert into app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, estado, detectado_en,
                                          vigente_desde, vigente_hasta)
         select $1, $2, ${dientes}[1 + i % 32], ${tipos}[1 + (i / 32) % 10], 'por_realizar',
                now() - make_interval(days => 3000 - i), now() - make_interval(days => 3000 - i),
                now() - make_interval(days => 2999 - i)
         from generate_series(1, $3::int) i`,
        [F.clinicaId, F.pacienteId, CERRADOS_PACIENTE],
      );
      // Y hoy, un odontograma cargado: un hallazgo vigente en cada diente adulto.
      await c.query(
        `insert into app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, estado)
         select $1, $2, d, 'corona', 'realizado' from unnest(${dientes}) d`,
        [F.clinicaId, F.pacienteId],
      );
      // Historial largo en el 16.
      await c.query(
        `insert into app.historial_diente (clinica_id, paciente_id, fdi, fecha, diagnostico)
         select $1, $2, 16, current_date - 2000 + i, 'Control ' || i from generate_series(1, 200) i`,
        [F.clinicaId, F.pacienteId],
      );
      // Muchos otros pacientes con su historia (uno de cada seis sigue vigente; con 60 por
      // paciente no se repite diente ni tipo entre los vigentes).
      const otros = await c.query<{ id: string }>(
        `insert into app.paciente (clinica_id, nombres)
         select $1, 'Paciente ' || i from generate_series(1, $2::int) i returning id`,
        [F.clinicaId, OTROS_PACIENTES],
      );
      await c.query(
        `insert into app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, estado, detectado_en,
                                          vigente_desde, vigente_hasta)
         select $1, p, ${dientes}[1 + i % 32], ${tipos}[1 + i % 10], 'por_realizar',
                now() - interval '400 days', now() - interval '400 days',
                case when i % 6 = 0 then null else now() - interval '300 days' end
         from unnest($2::uuid[]) p cross join generate_series(1, $3::int) i`,
        [F.clinicaId, otros.rows.map((f) => f.id), CERRADOS_POR_OTRO],
      );
      await c.query('analyze app.hallazgo_dental');
      await c.query('analyze app.historial_diente');
    },
    { confirmar: true },
  );
}, 300_000);

describe('rendimiento del odontograma', () => {
  it('con cientos de hallazgos cerrados, el odontograma responde rápido y usa el índice de vigentes', async () => {
    const o = await enFicha((tx) => obtenerOdontograma(tx, F.pacienteId));
    expect(o.hallazgos).toHaveLength(32);
    const total = await enTransaccion(admin, { clinica: F.clinicaId }, async (c) => {
      const { rows } = await c.query<{ n: number }>(
        'select count(*)::int as n from app.hallazgo_dental where paciente_id = $1',
        [F.pacienteId],
      );
      return rows[0]!.n;
    });
    expect(total).toBe(CERRADOS_PACIENTE + 32);

    const resultados: Record<string, number> = {};
    resultados['odontograma'] = await medir(() =>
      enFicha((tx) => obtenerOdontograma(tx, F.pacienteId)),
    );
    resultados['hallazgos de un diente'] = await medir(() =>
      enFicha((tx) => hallazgosDiente(tx, F.pacienteId, 16)),
    );
    resultados['historial de un diente (200 entradas)'] = await medir(() =>
      enFicha((tx) => historialDiente(tx, F.pacienteId, 16)),
    );
    let corona = o.hallazgos.find((h) => h.fdi === 26)!.id;
    resultados['marcar (quitar y volver a poner)'] = await medir(async () => {
      const d = await enFicha((tx) =>
        aplicarCambioOdontograma(tx, F.pacienteId, {
          fdi: 26,
          cerrar: [corona],
          agregar: [nuevo({ tipo: 'corona', estado: 'realizado' })],
        }),
      );
      corona = d.hallazgos[0]!.id;
    });
    if (SALIDA_RENDIMIENTO) {
      appendFileSync(
        SALIDA_RENDIMIENTO,
        `Odontograma, segundo mejor de 7 corridas (ms), ${String(CERRADOS_PACIENTE)} cerrados:\n${JSON.stringify(resultados, null, 2)}\n\n`,
      );
    }
    for (const [consulta, ms] of Object.entries(resultados)) {
      expect({ consulta, rapido: ms < 300 }).toEqual({ consulta, rapido: true });
    }

    // El plan de los vigentes no recorre la historia del paciente.
    const plan = await enTransaccion(admin, { clinica: F.clinicaId }, async (c) => {
      const { rows } = await c.query<{ 'QUERY PLAN': string }>(
        `explain select * from app.hallazgo_dental h
         where h.clinica_id = $1 and h.paciente_id = $2 and h.vigente_hasta is null`,
        [F.clinicaId, F.pacienteId],
      );
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    });
    expect(plan).not.toMatch(/Seq Scan/);
    expect(plan).toMatch(/hallazgo_dental_(vigentes_idx|tipo_vigente_key|caries_vigente_key)/);
  });
});
