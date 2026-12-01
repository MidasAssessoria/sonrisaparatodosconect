/**
 * «50 pedidos simultáneos al mismo hueco crean exactamente uno» (docs/plan.md, Sprint 5), por HTTP
 * contra Postgres real: lo decide la restricción de exclusión de la base, no la API.
 *
 * Pool: la API de esta prueba usa 10 conexiones (en vez de 4) para que los pedidos de verdad se
 * crucen en la base; con `connectionTimeoutMillis` de 5 s ninguno espera tanto (cada alta dura
 * milisegundos). El banco embebido acepta 200 conexiones.
 */
import {
  crearHorarioSedeDePrueba,
  crearProfesionalDePrueba,
  crearTramoDePrueba,
} from '@conecta/db/pruebas';
import { turnoSchema } from '@conecta/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  comoSistema,
  crearClinica,
  crearPersona,
  crearPrueba,
  segun,
  type Clinica,
  type Prueba,
} from './ayudas.js';
import { fechaLocal, instanteLocal, paciente } from './agenda-ayudas.js';

const SIMULTANEOS = 40;

describe('turnos: pedidos simultáneos al mismo hueco', () => {
  let prueba: Prueba;
  let a: Clinica;
  let token: string;
  let profesionalId: string;
  let sedeId: string;
  let sillonId: string;

  beforeAll(async () => {
    prueba = await crearPrueba({ config: { poolMax: 10 } });
    a = await crearClinica(prueba, { sedes: 1 });
    ({ sedeId, sillonId } = a.sedes[0] ?? { sedeId: '', sillonId: '' });
    await crearHorarioSedeDePrueba(prueba.admin, {
      clinicaId: a.clinicaId,
      sedeId,
      desde: '08:00',
      hasta: '20:00',
    });
    profesionalId = (
      await crearProfesionalDePrueba(prueba.admin, {
        clinicaId: a.clinicaId,
        nombre: 'Dra. Acosta',
      })
    ).profesionalId;
    await crearTramoDePrueba(prueba.admin, {
      clinicaId: a.clinicaId,
      profesionalId,
      sedeId,
      desde: '08:00',
      hasta: '20:00',
    });
    token = await (
      await crearPersona(prueba, a.clinicaId, {
        rol: 'recepcion',
        sedes: [sedeId],
        sedeDefectoId: sedeId,
      })
    ).token();
    // Primer pedido de la sesión antes de la ráfaga (el ingreso queda registrado una vez).
    await prueba.pedir('get', '/agenda/opciones', { token }).expect(200);
  });

  afterAll(async () => {
    await prueba.cerrar();
  });

  const contarActivos = async (desde: string, hasta: string): Promise<number> => {
    const { rows } = await comoSistema<{ n: string }>(
      prueba.admin,
      a.clinicaId,
      `select count(*) as n from app.turno
       where clinica_id = $1 and profesional_id = $2 and estado <> 'cancelada'
         and inicio >= $3::timestamptz and inicio < $4::timestamptz`,
      [a.clinicaId, profesionalId, desde, hasta],
    );
    return Number(rows[0]?.n ?? 0);
  };

  it(`${String(SIMULTANEOS)} altas al mismo profesional y hora (pacientes distintos): un 201 y el resto 409`, async () => {
    const fecha = await fechaLocal(prueba, 9);
    const inicio = await instanteLocal(prueba, fecha, '10:00');
    const pacientes = await Promise.all(
      Array.from({ length: SIMULTANEOS }, (_, i) =>
        paciente(prueba, a.clinicaId, `Ráfaga ${String(i)}`),
      ),
    );
    const respuestas = await Promise.all(
      pacientes.map((pacienteId) =>
        prueba.pedir('post', '/turnos', {
          token,
          cuerpo: { sedeId, pacienteId, profesionalId, inicio, duracionMin: 30 },
        }),
      ),
    );
    const estados = respuestas.map((r) => r.status);
    expect(estados.filter((s) => s === 201)).toHaveLength(1);
    expect(estados.filter((s) => s === 409)).toHaveLength(SIMULTANEOS - 1);
    const creado = segun(turnoSchema, respuestas.find((r) => r.status === 201)?.body);
    for (const r of respuestas.filter((x) => x.status === 409)) {
      expect(r.body).toMatchObject({
        codigo: 'conflicto',
        mensaje: 'Ese horario ya está ocupado: Dra. Acosta atiende de 10:00 a 10:30.',
      });
    }
    expect(await contarActivos(creado.inicio, creado.fin)).toBe(1);
  });

  it('también con el mismo sillón y el mismo paciente, y en la ráfaga con horas que se pisan a medias', async () => {
    const fecha = await fechaLocal(prueba, 9);
    const pacienteId = await paciente(prueba, a.clinicaId);
    const horas = ['14:00', '14:15', '14:30', '13:45'];
    const cuerpos = await Promise.all(
      Array.from({ length: SIMULTANEOS }, async (_, i) => ({
        sedeId,
        pacienteId,
        profesionalId,
        sillonId,
        inicio: await instanteLocal(prueba, fecha, horas[i % horas.length] ?? '14:00'),
        duracionMin: 30,
      })),
    );
    const respuestas = await Promise.all(
      cuerpos.map((cuerpo) => prueba.pedir('post', '/turnos', { token, cuerpo })),
    );
    const estados = respuestas.map((r) => r.status);
    // Ningún error que no sea el 409 del contrato (ni 500 ni 503 por el pool).
    expect(estados.every((s) => s === 201 || s === 409)).toBe(true);
    const creados = respuestas
      .filter((r) => r.status === 201)
      .map((r) => segun(turnoSchema, r.body));
    // Los creados no se pisan entre sí (a lo sumo 13:45 y 14:15, o 14:00 y 14:30…).
    const rangos = creados
      .map((t) => [Date.parse(t.inicio), Date.parse(t.fin)] as const)
      .sort((x, y) => x[0] - y[0]);
    for (let i = 1; i < rangos.length; i++) {
      expect((rangos[i] as readonly [number, number])[0]).toBeGreaterThanOrEqual(
        (rangos[i - 1] as readonly [number, number])[1],
      );
    }
    expect(creados.length).toBeGreaterThanOrEqual(1);
    expect(creados.length).toBeLessThanOrEqual(2);
    const desde = await instanteLocal(prueba, fecha, '13:00');
    const hasta = await instanteLocal(prueba, fecha, '16:00');
    expect(await contarActivos(desde, hasta)).toBe(creados.length);
  });
});
