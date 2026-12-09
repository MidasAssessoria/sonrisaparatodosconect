/**
 * Historial del diente (Sprint 6) contra Postgres real: alta (al menos un texto, fecha no futura,
 * profesional por defecto), anulación única con motivo, orden de la más nueva a la más vieja (las
 * anuladas también) y el `ver` en la auditoría al leerlo.
 */
import { crearProfesionalDePrueba } from '@conecta/db/pruebas';
import { entradaHistorialDienteSchema, historialDienteSchema } from '@conecta/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  crearClinica,
  crearPersona,
  crearPrueba,
  esperarError,
  segun,
  type Clinica,
  type Persona,
  type Prueba,
} from './ayudas.js';
import { entrada, eventosVer, nombreDe } from './odontograma-ayudas.js';
import { paciente } from './pacientes-ayudas.js';

let prueba: Prueba;
let a: Clinica;
let b: Clinica;
let odontologo: Persona;
let token: string;
let profesionalId: string;
const NOMBRE_PROFESIONAL = 'Dra. Historial Prueba';

beforeAll(async () => {
  prueba = await crearPrueba();
  [a, b] = await Promise.all([
    crearClinica(prueba, { sedes: 1 }),
    crearClinica(prueba, { sedes: 1 }),
  ]);
  odontologo = await crearPersona(prueba, a.clinicaId, { rol: 'odontologo' });
  token = await odontologo.token();
  profesionalId = (
    await crearProfesionalDePrueba(prueba.admin, {
      clinicaId: a.clinicaId,
      membresiaId: odontologo.membresiaId,
      nombre: NOMBRE_PROFESIONAL,
    })
  ).profesionalId;
});

afterAll(async () => {
  await prueba.cerrar();
});

const agregar = (pacienteId: string, fdi: number, cuerpo: object, t = token) =>
  prueba.pedir('post', `/pacientes/${pacienteId}/dientes/${String(fdi)}/historial`, {
    token: t,
    cuerpo,
  });

const leer = async (pacienteId: string, fdi: number) =>
  segun(
    historialDienteSchema,
    (
      await prueba
        .pedir('get', `/pacientes/${pacienteId}/dientes/${String(fdi)}/historial`, { token })
        .expect(200)
    ).body,
  );

/** `YYYY-MM-DD` de dentro de `dias` días (UTC). */
const fechaEn = (dias: number): string =>
  new Date(Date.now() + dias * 86_400_000).toISOString().slice(0, 10);

describe('POST /pacientes/:id/dientes/:fdi/historial', () => {
  it('201 con la entrada: hoy, el profesional de quien registra y quién la registró', async () => {
    const id = await paciente(prueba, a.clinicaId);
    const respuesta = await agregar(id, 16, {
      diagnostico: '  Caries profunda  ',
      tratamiento: 'Restauración con resina',
    }).expect(201);
    const e = segun(entradaHistorialDienteSchema.strict(), respuesta.body);
    expect(e).toMatchObject({
      fdi: 16,
      diagnostico: 'Caries profunda',
      tratamiento: 'Restauración con resina',
      nota: null,
      profesional: { id: profesionalId, nombre: NOMBRE_PROFESIONAL },
      turnoId: null,
      registradaPor: await nombreDe(prueba, a.clinicaId, odontologo.usuarioId),
      anulacion: null,
    });
    // Hoy en la zona de la clínica (Asunción): a lo sumo un día de diferencia con UTC.
    expect([fechaEn(-1), fechaEn(0)]).toContain(e.fecha);
  });

  it('sin profesional propio, la entrada queda sin profesional; con `profesionalId`, ese', async () => {
    const id = await paciente(prueba, a.clinicaId);
    const tokenDueno = await a.dueno.token();
    const sinProfesional = segun(
      entradaHistorialDienteSchema,
      (await agregar(id, 21, { nota: 'Control' }, tokenDueno).expect(201)).body,
    );
    expect(sinProfesional.profesional).toBeNull();
    const elegido = segun(
      entradaHistorialDienteSchema,
      (await agregar(id, 21, { nota: 'Control', profesionalId }, tokenDueno).expect(201)).body,
    );
    expect(elegido.profesional).toEqual({ id: profesionalId, nombre: NOMBRE_PROFESIONAL });

    // Un profesional de otra clínica no sirve: 400 en profesionalId.
    const deB = (await crearProfesionalDePrueba(prueba.admin, { clinicaId: b.clinicaId }))
      .profesionalId;
    const r = await esperarError(
      agregar(id, 21, { nota: 'Control', profesionalId: deB }),
      400,
      'datos_invalidos',
    );
    expect(r.body).toMatchObject({ detalles: [{ campo: 'profesionalId' }] });
  });

  it('al menos diagnóstico, tratamiento o nota: 400 si no hay ninguno', async () => {
    const id = await paciente(prueba, a.clinicaId);
    for (const cuerpo of [{}, { diagnostico: '   ', nota: '' }, { diagnostico: null }]) {
      const r = await esperarError(agregar(id, 11, cuerpo), 400, 'datos_invalidos');
      expect(r.body, JSON.stringify(cuerpo)).toMatchObject({
        detalles: [
          {
            campo: 'diagnostico',
            mensaje: 'Escribí al menos el diagnóstico, el tratamiento o una nota.',
          },
        ],
      });
    }
    expect((await leer(id, 11)).entradas).toEqual([]);
  });

  it('fecha futura: 400 en fecha; una fecha anterior se acepta tal cual', async () => {
    const id = await paciente(prueba, a.clinicaId);
    for (const fecha of [fechaEn(2), '2999-01-01']) {
      const r = await esperarError(
        agregar(id, 11, { fecha, nota: 'Mañana' }),
        400,
        'datos_invalidos',
      );
      expect(r.body).toMatchObject({
        detalles: [{ campo: 'fecha', mensaje: expect.stringMatching(/futura/) as string }],
      });
    }
    await esperarError(agregar(id, 11, { fecha: '2026-02-30', nota: 'x' }), 400, 'datos_invalidos');
    const pasada = segun(
      entradaHistorialDienteSchema,
      (await agregar(id, 11, { fecha: '2025-08-15', nota: 'Atendido antes' }).expect(201)).body,
    );
    expect(pasada.fecha).toBe('2025-08-15');
  });

  it('paciente dado de baja: 400 (reactivá la ficha)', async () => {
    const id = await paciente(prueba, a.clinicaId, { activo: false });
    const r = await esperarError(agregar(id, 11, { nota: 'Nota' }), 400, 'datos_invalidos');
    expect((r.body as { mensaje: string }).mensaje).toMatch(/reactiv/i);
  });
});

describe('POST /historial-diente/:id/anular', () => {
  it('anula una vez con motivo; la segunda vez, 409', async () => {
    const id = await paciente(prueba, a.clinicaId);
    const e = segun(
      entradaHistorialDienteSchema,
      (await agregar(id, 36, { diagnostico: 'Fractura' }).expect(201)).body,
    );
    const anulada = segun(
      entradaHistorialDienteSchema.strict(),
      (
        await prueba
          .pedir('post', `/historial-diente/${e.id}/anular`, {
            token,
            cuerpo: { motivo: '  Diente equivocado  ' },
          })
          .expect(200)
      ).body,
    );
    expect(anulada).toMatchObject({
      id: e.id,
      diagnostico: 'Fractura',
      anulacion: {
        motivo: 'Diente equivocado',
        por: await nombreDe(prueba, a.clinicaId, odontologo.usuarioId),
      },
    });
    const otraVez = await esperarError(
      prueba.pedir('post', `/historial-diente/${e.id}/anular`, {
        token,
        cuerpo: { motivo: 'Otra vez' },
      }),
      409,
      'conflicto',
    );
    expect((otraVez.body as { mensaje: string }).mensaje).toMatch(/ya está anulada/);
    // Sigue en el historial, marcada.
    expect((await leer(id, 36)).entradas).toEqual([anulada]);
  });

  it('motivo corto o ausente: 400 en motivo', async () => {
    const id = await paciente(prueba, a.clinicaId);
    const e = await entrada(prueba, a.clinicaId, id, { fdi: 36 });
    for (const cuerpo of [{}, { motivo: 'no' }, { motivo: 'x'.repeat(301) }]) {
      const r = await esperarError(
        prueba.pedir('post', `/historial-diente/${e}/anular`, { token, cuerpo }),
        400,
        'datos_invalidos',
      );
      expect(r.body).toMatchObject({ detalles: [{ campo: 'motivo' }] });
    }
  });
});

describe('GET /pacientes/:id/dientes/:fdi/historial', () => {
  it('de la más nueva a la más vieja, con las anuladas, solo de ese diente', async () => {
    const id = await paciente(prueba, a.clinicaId);
    const vieja = await entrada(prueba, a.clinicaId, id, { fdi: 46, fecha: '2025-12-01' });
    const media = await entrada(prueba, a.clinicaId, id, { fdi: 46, fecha: '2026-03-01' });
    const enero = await entrada(prueba, a.clinicaId, id, { fdi: 46, fecha: '2026-01-10' });
    await entrada(prueba, a.clinicaId, id, { fdi: 47, fecha: '2026-02-01' });
    const hoy = segun(
      entradaHistorialDienteSchema,
      (await agregar(id, 46, { tratamiento: 'Control' }).expect(201)).body,
    );
    await prueba
      .pedir('post', `/historial-diente/${enero}/anular`, { token, cuerpo: { motivo: 'Error' } })
      .expect(200);
    // Dos del mismo día: primero la registrada después.
    const hoy2 = segun(
      entradaHistorialDienteSchema,
      (await agregar(id, 46, { nota: 'Segunda de hoy' }).expect(201)).body,
    );
    const h = await leer(id, 46);
    expect(h.fdi).toBe(46);
    expect(h.entradas.map((e) => e.id)).toEqual([hoy2.id, hoy.id, media, enero, vieja]);
    expect(h.entradas.find((e) => e.id === enero)?.anulacion?.motivo).toBe('Error');
  });

  it('queda `ver` en la auditoría con paciente y diente (sin textos clínicos)', async () => {
    const id = await paciente(prueba, a.clinicaId);
    await entrada(prueba, a.clinicaId, id, { fdi: 13, diagnostico: 'Texto clínico' });
    await leer(id, 13);
    await leer(id, 14);
    const eventos = await eventosVer(prueba, a.clinicaId, 'historial_diente', id);
    expect(eventos).toEqual([
      {
        usuario_id: odontologo.usuarioId,
        modulo: 'ficha_clinica',
        entidad_id: null,
        despues: { medio: 'historial_diente', pacienteId: id, fdi: 13 },
      },
      {
        usuario_id: odontologo.usuarioId,
        modulo: 'ficha_clinica',
        entidad_id: null,
        despues: { medio: 'historial_diente', pacienteId: id, fdi: 14 },
      },
    ]);
    // Agregar o anular no deja `ver` (lo audita el trigger de la tabla).
    await agregar(id, 13, { nota: 'Otra' }).expect(201);
    expect(await eventosVer(prueba, a.clinicaId, 'historial_diente', id)).toHaveLength(2);
  });
});
