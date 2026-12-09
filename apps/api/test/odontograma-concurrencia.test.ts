/**
 * Concurrencia del odontograma (Sprint 6) por HTTP contra Postgres real: varios cambios simultáneos
 * sobre el mismo diente. La base bloquea el diente y los hace de a uno: gana uno y el resto recibe
 * 409 con `actual` (lo que dejó el que ganó), nunca un 500 ni un estado incoherente.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  crearClinica,
  crearPersona,
  crearPrueba,
  segun,
  type Clinica,
  type Prueba,
} from './ayudas.js';
import { hallazgo, odontograma, pedirCambio } from './odontograma-ayudas.js';
import { paciente } from './pacientes-ayudas.js';
import {
  errorConflictoOdontogramaSchema,
  hallazgoSchema,
  resultadoCambioOdontogramaSchema,
} from '@conecta/shared';

let prueba: Prueba;
let a: Clinica;
let tokens: string[];

const SIMULTANEOS = 6;

beforeAll(async () => {
  // Más conexiones que pedidos simultáneos, para que compitan de verdad en la base.
  prueba = await crearPrueba({ config: { poolMax: SIMULTANEOS + 2 } });
  a = await crearClinica(prueba, { sedes: 1 });
  const personas = await Promise.all(
    Array.from({ length: 3 }, () => crearPersona(prueba, a.clinicaId, { rol: 'odontologo' })),
  );
  tokens = [await a.dueno.token(), ...(await Promise.all(personas.map((p) => p.token())))];
});

afterAll(async () => {
  await prueba.cerrar();
});

const tokenDe = (i: number): string => tokens[i % tokens.length] ?? '';

/** Separa ganadores y conflictos; cualquier otro estado hace fallar la prueba. */
function repartir(respuestas: { status: number; body: unknown }[]) {
  const estados = respuestas.map((r) => r.status);
  expect(
    estados.every((e) => e === 200 || e === 409),
    JSON.stringify(estados),
  ).toBe(true);
  return {
    ganadores: respuestas
      .filter((r) => r.status === 200)
      .map((r) => segun(resultadoCambioOdontogramaSchema, r.body)),
    conflictos: respuestas
      .filter((r) => r.status === 409)
      .map((r) => segun(errorConflictoOdontogramaSchema, r.body)),
  };
}

describe('odontograma: cambios simultáneos sobre el mismo diente', () => {
  it('la misma caries marcada a la vez: gana una, el resto 409 con la ganadora en `actual`', async () => {
    const id = await paciente(prueba, a.clinicaId);
    const respuestas = await Promise.all(
      Array.from({ length: SIMULTANEOS }, (_v, i) =>
        pedirCambio(prueba, tokenDe(i), id, {
          fdi: 16,
          agregar: [{ tipo: 'caries', cara: 'O', claseBlack: 'I', estado: 'por_realizar' }],
        }),
      ),
    );
    const { ganadores, conflictos } = repartir(respuestas);
    expect(ganadores).toHaveLength(1);
    expect(conflictos).toHaveLength(SIMULTANEOS - 1);
    const ganador = ganadores[0];
    for (const c of conflictos) {
      expect(c.detalles).toEqual([
        { campo: 'agregar.0.cara', mensaje: expect.any(String) as string },
      ]);
      expect(c.actual).toEqual({ fdi: 16, hallazgos: ganador?.hallazgos });
    }
    const o = await odontograma(prueba, tokenDe(0), id);
    expect(o.hallazgos).toHaveLength(1);
  });

  it('el mismo hallazgo reemplazado a la vez (cerrar + agregar): gana uno, sin estados mezclados', async () => {
    const id = await paciente(prueba, a.clinicaId);
    const original = await hallazgo(prueba, a.clinicaId, id, {
      fdi: 11,
      tipo: 'caries',
      cara: 'M',
      claseBlack: 'III',
    });
    const clases = ['IV', 'III', 'IV', 'III', 'IV', 'III'] as const;
    const respuestas = await Promise.all(
      clases.map((clase, i) =>
        pedirCambio(prueba, tokenDe(i), id, {
          fdi: 11,
          cerrar: [original],
          agregar: [
            { tipo: 'caries', cara: 'M', claseBlack: clase, estado: 'por_realizar' },
            ...(i % 2 === 0 ? [{ tipo: 'corona', estado: 'por_realizar' }] : []),
          ],
        }),
      ),
    );
    const { ganadores, conflictos } = repartir(respuestas);
    expect(ganadores).toHaveLength(1);
    expect(conflictos).toHaveLength(clases.length - 1);
    const ganador = ganadores[0];
    for (const c of conflictos) {
      expect(c.detalles).toEqual([{ campo: 'cerrar.0', mensaje: expect.any(String) as string }]);
      expect(c.actual).toEqual({ fdi: 11, hallazgos: ganador?.hallazgos });
    }
    // Lo vigente es exactamente lo que dejó el ganador: ni la caries original ni dos caries.
    const o = await odontograma(prueba, tokenDe(0), id);
    expect(o.hallazgos.map((h) => h.id).sort()).toEqual([...(ganador?.abiertos ?? [])].sort());
  });

  it('cambiar el estado mientras otra persona quita la marca: 200 o 409 con `actual`, nunca 500', async () => {
    const id = await paciente(prueba, a.clinicaId);
    const marca = await hallazgo(prueba, a.clinicaId, id, { fdi: 26, tipo: 'endodoncia' });
    const respuestas = await Promise.all([
      pedirCambio(prueba, tokenDe(0), id, { fdi: 26, cerrar: [marca] }),
      ...Array.from({ length: SIMULTANEOS - 1 }, (_v, i) =>
        prueba.pedir('patch', `/hallazgos/${marca}/estado`, {
          token: tokenDe(i + 1),
          cuerpo: { estado: i % 2 === 0 ? 'realizado' : 'por_realizar' },
        }),
      ),
    ]);
    const [quitar, ...estados] = respuestas;
    expect(quitar?.status, JSON.stringify(quitar?.body)).toBe(200);
    for (const r of estados) {
      expect([200, 409], JSON.stringify(r.body)).toContain(r.status);
      if (r.status === 200) segun(hallazgoSchema, r.body);
      else
        expect(segun(errorConflictoOdontogramaSchema, r.body).actual).toEqual({
          fdi: 26,
          hallazgos: [],
        });
    }
    expect((await odontograma(prueba, tokenDe(0), id)).hallazgos).toEqual([]);
  });
});
