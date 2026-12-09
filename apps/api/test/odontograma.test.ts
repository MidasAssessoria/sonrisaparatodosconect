/**
 * Odontograma (Sprint 6) contra Postgres real: lectura con su `ver` en la auditoría, cambios de un
 * toque (efectos de «ausente», otra clase en la misma cara, movilidad, clase de Black, deshacer con
 * `reabre`, extracción con caries, conflictos con `actual`, todo o nada) y el estado de tratamiento.
 * La concurrencia está en odontograma-concurrencia.test.ts y el historial en
 * odontograma-historial.test.ts.
 */
import { hallazgoSchema, odontogramaSchema } from '@conecta/shared';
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
import {
  cambio,
  conflicto,
  eventosVer,
  hallazgo,
  nombreDe,
  odontograma,
  pedirCambio,
  vigente,
} from './odontograma-ayudas.js';
import { paciente } from './pacientes-ayudas.js';

let prueba: Prueba;
let a: Clinica;
let odontologo: Persona;
let token: string;
let asistente: Persona;

beforeAll(async () => {
  prueba = await crearPrueba();
  a = await crearClinica(prueba, { sedes: 1 });
  odontologo = await crearPersona(prueba, a.clinicaId, { rol: 'odontologo' });
  asistente = await crearPersona(prueba, a.clinicaId, { rol: 'asistente' });
  token = await odontologo.token();
});

afterAll(async () => {
  await prueba.cerrar();
});

const nuevoPaciente = (opciones: { fechaNac?: string } = {}) =>
  paciente(prueba, a.clinicaId, opciones);

describe('GET /pacientes/:id/odontograma', () => {
  it('los hallazgos vigentes (sin los cerrados) y la dentición por edad', async () => {
    const id = await nuevoPaciente({ fechaNac: '2018-05-10' });
    const caries = await hallazgo(prueba, a.clinicaId, id, {
      fdi: 55,
      tipo: 'caries',
      cara: 'O',
      claseBlack: 'I',
    });
    await hallazgo(prueba, a.clinicaId, id, {
      fdi: 16,
      tipo: 'corona',
      vigenteDesde: '2025-01-01T10:00:00Z',
      vigenteHasta: '2025-02-01T10:00:00Z',
    });
    const o = await odontograma(prueba, token, id);
    expect(o.pacienteId).toBe(id);
    expect(o.hallazgos.map((h) => h.id)).toEqual([caries]);
    expect(o.hallazgos[0]).toMatchObject({
      fdi: 55,
      tipo: 'caries',
      cara: 'O',
      claseBlack: 'I',
      gradoMovilidad: null,
      estado: 'por_realizar',
      realizadoEn: null,
    });
    expect(o.denticion).toEqual({ sugerida: 'temporal', mixta: true });
    expect(o.edad).toBeGreaterThanOrEqual(8);

    const adulto = await odontograma(prueba, token, await nuevoPaciente());
    expect(adulto).toMatchObject({
      hallazgos: [],
      denticion: { sugerida: 'adulto', mixta: false },
      edad: null,
    });
  });

  it('queda `ver` en la auditoría (módulo ficha clínica, sin datos clínicos); un 404 no', async () => {
    const id = await nuevoPaciente();
    await hallazgo(prueba, a.clinicaId, id, { fdi: 21, tipo: 'endodoncia', nota: 'Nota secreta' });
    expect(await eventosVer(prueba, a.clinicaId, 'hallazgo_dental', id)).toEqual([]);
    await odontograma(prueba, token, id);
    await odontograma(prueba, await asistente.token(), id);
    const eventos = await eventosVer(prueba, a.clinicaId, 'hallazgo_dental', id);
    expect(eventos).toEqual([
      {
        usuario_id: odontologo.usuarioId,
        modulo: 'ficha_clinica',
        entidad_id: null,
        despues: { medio: 'odontograma', pacienteId: id },
      },
      {
        usuario_id: asistente.usuarioId,
        modulo: 'ficha_clinica',
        entidad_id: null,
        despues: { medio: 'odontograma', pacienteId: id },
      },
    ]);
    // Sin permiso o de otra clínica: no se registra nada.
    const recepcion = await crearPersona(prueba, a.clinicaId, { rol: 'recepcion' });
    await esperarError(
      prueba.pedir('get', `/pacientes/${id}/odontograma`, { token: await recepcion.token() }),
      403,
      'sin_permiso',
    );
    expect(await eventosVer(prueba, a.clinicaId, 'hallazgo_dental', id)).toHaveLength(2);
  });

  it('cambiar el odontograma no deja `ver` (lo auditan los triggers de la base)', async () => {
    const id = await nuevoPaciente();
    await cambio(prueba, token, id, {
      fdi: 11,
      agregar: [{ tipo: 'sellante', estado: 'realizado' }],
    });
    expect(await eventosVer(prueba, a.clinicaId, 'hallazgo_dental', id)).toEqual([]);
  });
});

describe('POST /pacientes/:id/odontograma/cambios', () => {
  it('un toque con efectos: «ausente» cierra caries, extracción y periodontal en un pedido', async () => {
    const id = await nuevoPaciente();
    const caries = await hallazgo(prueba, a.clinicaId, id, {
      fdi: 36,
      tipo: 'caries',
      cara: 'M',
      claseBlack: 'II',
    });
    const perio = await hallazgo(prueba, a.clinicaId, id, { fdi: 36, tipo: 'periodontal' });
    const otroDiente = await hallazgo(prueba, a.clinicaId, id, { fdi: 37, tipo: 'corona' });
    const extraccion = await hallazgo(prueba, a.clinicaId, id, {
      fdi: 38,
      tipo: 'extraccion_indicada',
    });

    // En el 36: caries y periodontal (la extracción va con caries no; se prueba en el 38).
    const r = await cambio(prueba, token, id, {
      fdi: 36,
      cerrar: [caries, perio],
      agregar: [{ tipo: 'ausente', estado: null }],
    });
    expect(r.fdi).toBe(36);
    expect(r.abiertos).toHaveLength(1);
    expect(r.hallazgos).toEqual([
      expect.objectContaining({ id: r.abiertos[0], tipo: 'ausente', estado: null, fdi: 36 }),
    ]);
    expect(await vigente(prueba, a.clinicaId, caries)).toBe(false);
    expect(await vigente(prueba, a.clinicaId, perio)).toBe(false);
    expect(await vigente(prueba, a.clinicaId, otroDiente)).toBe(true);

    const r38 = await cambio(prueba, token, id, {
      fdi: 38,
      cerrar: [extraccion],
      agregar: [{ tipo: 'ausente', estado: null }],
    });
    expect(r38.hallazgos.map((h) => h.tipo)).toEqual(['ausente']);

    // Nada se borra: las filas cerradas siguen en la base, y el odontograma muestra lo vigente.
    const o = await odontograma(prueba, token, id);
    expect(o.hallazgos.map((h) => `${String(h.fdi)} ${h.tipo}`).sort()).toEqual([
      '36 ausente',
      '37 corona',
      '38 ausente',
    ]);

    // «ausente» sin cerrar lo que choca: 409 con lo vigente del diente.
    const id2 = await nuevoPaciente();
    const caries2 = await hallazgo(prueba, a.clinicaId, id2, {
      fdi: 46,
      tipo: 'caries',
      cara: 'O',
      claseBlack: 'I',
    });
    const c = await conflicto(
      pedirCambio(prueba, token, id2, { fdi: 46, agregar: [{ tipo: 'ausente', estado: null }] }),
    );
    expect(c.actual.hallazgos.map((h) => h.id)).toEqual([caries2]);
  });

  it('otra clase en la misma cara reemplaza la caries', async () => {
    const id = await nuevoPaciente();
    const primera = await cambio(prueba, token, id, {
      fdi: 16,
      agregar: [{ tipo: 'caries', cara: 'V', claseBlack: 'I', estado: 'por_realizar' }],
    });
    const r = await cambio(prueba, token, id, {
      fdi: 16,
      cerrar: primera.abiertos,
      agregar: [{ tipo: 'caries', cara: 'V', claseBlack: 'V', estado: 'por_realizar' }],
    });
    expect(r.hallazgos).toEqual([
      expect.objectContaining({ id: r.abiertos[0], cara: 'V', claseBlack: 'V' }),
    ]);
    // Agregar otra caries en la misma cara sin cerrar la vigente: 409 en esa cara.
    const c = await conflicto(
      pedirCambio(prueba, token, id, {
        fdi: 16,
        agregar: [{ tipo: 'caries', cara: 'V', claseBlack: 'I', estado: 'por_realizar' }],
      }),
    );
    expect(c.detalles).toEqual([
      { campo: 'agregar.0.cara', mensaje: expect.any(String) as string },
    ]);
    expect(c.actual).toEqual({ fdi: 16, hallazgos: r.hallazgos });
  });

  it('movilidad sube de I a II cerrando el grado anterior', async () => {
    const id = await nuevoPaciente();
    const i = await cambio(prueba, token, id, {
      fdi: 31,
      agregar: [{ tipo: 'movilidad', gradoMovilidad: 1, estado: 'por_realizar' }],
    });
    const ii = await cambio(prueba, token, id, {
      fdi: 31,
      cerrar: i.abiertos,
      agregar: [{ tipo: 'movilidad', gradoMovilidad: 2, estado: 'por_realizar' }],
    });
    expect(ii.hallazgos).toEqual([
      expect.objectContaining({ tipo: 'movilidad', gradoMovilidad: 2 }),
    ]);
    // Grado fuera de rango: lo frena el contrato.
    const r = await esperarError(
      pedirCambio(prueba, token, id, {
        fdi: 31,
        agregar: [{ tipo: 'movilidad', gradoMovilidad: 4, estado: 'por_realizar' }],
      }),
      400,
      'datos_invalidos',
    );
    expect(r.body).toMatchObject({ detalles: [{ campo: 'agregar.0.gradoMovilidad' }] });
  });

  it('clase de Black que no corresponde al diente y la cara: 400 en agregar.<i>.claseBlack', async () => {
    const id = await nuevoPaciente();
    const r = await esperarError(
      pedirCambio(prueba, token, id, {
        fdi: 16,
        agregar: [
          { tipo: 'sellante', estado: 'por_realizar' },
          { tipo: 'caries', cara: 'O', claseBlack: 'III', estado: 'por_realizar' },
        ],
      }),
      400,
      'datos_invalidos',
    );
    expect(r.body).toMatchObject({
      detalles: [
        { campo: 'agregar.1.claseBlack', mensaje: 'La clase III es para incisivos y caninos.' },
      ],
    });
    const r0 = await esperarError(
      pedirCambio(prueba, token, id, {
        fdi: 11,
        agregar: [{ tipo: 'caries', cara: 'O', claseBlack: 'II', estado: 'por_realizar' }],
      }),
      400,
      'datos_invalidos',
    );
    expect(r0.body).toMatchObject({
      detalles: [
        { campo: 'agregar.0.claseBlack', mensaje: 'La clase II es para premolares y molares.' },
      ],
    });
    // Nada quedó guardado.
    expect((await odontograma(prueba, token, id)).hallazgos).toEqual([]);
  });

  it('otras validaciones del contrato: FDI del cuerpo, vacío, cara fuera de caries, estado', async () => {
    const id = await nuevoPaciente();
    const casos: [object, string][] = [
      [{ fdi: 19, agregar: [{ tipo: 'corona', estado: 'por_realizar' }] }, 'fdi'],
      [{ fdi: 16 }, 'agregar'],
      [
        { fdi: 16, agregar: [{ tipo: 'corona', cara: 'O', estado: 'por_realizar' }] },
        'agregar.0.cara',
      ],
      [{ fdi: 16, agregar: [{ tipo: 'corona', estado: null }] }, 'agregar.0.estado'],
      [{ fdi: 16, agregar: [{ tipo: 'ausente', estado: 'realizado' }] }, 'agregar.0.estado'],
      [{ fdi: 16, cerrar: ['no-es-un-id'] }, 'cerrar.0'],
    ];
    for (const [cuerpo, campo] of casos) {
      const r = await esperarError(pedirCambio(prueba, token, id, cuerpo), 400, 'datos_invalidos');
      expect(r.body, JSON.stringify(cuerpo)).toMatchObject({
        detalles: expect.arrayContaining([expect.objectContaining({ campo })]) as unknown,
      });
    }
  });

  it('reglas que valida la base: repetido en el pedido, turno de otro paciente, paciente de baja', async () => {
    const id = await nuevoPaciente();
    const repetido = await esperarError(
      pedirCambio(prueba, token, id, {
        fdi: 16,
        agregar: [
          { tipo: 'corona', estado: 'por_realizar' },
          { tipo: 'corona', estado: 'realizado' },
        ],
      }),
      400,
      'datos_invalidos',
    );
    expect(repetido.body).toMatchObject({ detalles: [{ campo: 'agregar.1.tipo' }] });

    const extraccionYCaries = await esperarError(
      pedirCambio(prueba, token, id, {
        fdi: 16,
        agregar: [
          { tipo: 'extraccion_indicada', estado: 'por_realizar' },
          { tipo: 'caries', cara: 'O', claseBlack: 'I', estado: 'por_realizar' },
        ],
      }),
      400,
      'datos_invalidos',
    );
    expect(extraccionYCaries.body).toMatchObject({
      detalles: [{ campo: expect.stringMatching(/^agregar\.\d\.tipo$/) as string }],
    });

    const turno = await esperarError(
      pedirCambio(prueba, token, id, {
        fdi: 16,
        turnoId: '00000000-0000-4000-8000-000000000000',
        agregar: [{ tipo: 'corona', estado: 'por_realizar' }],
      }),
      400,
      'datos_invalidos',
    );
    expect(turno.body).toMatchObject({ detalles: [{ campo: 'turnoId' }] });

    const deBaja = await paciente(prueba, a.clinicaId, { activo: false });
    const baja = await esperarError(
      pedirCambio(prueba, token, deBaja, {
        fdi: 16,
        agregar: [{ tipo: 'corona', estado: 'por_realizar' }],
      }),
      400,
      'datos_invalidos',
    );
    expect((baja.body as { mensaje: string }).mensaje).toMatch(/reactiv/i);
    expect((await odontograma(prueba, token, id)).hallazgos).toEqual([]);
  });

  it('extracción indicada con caries vigentes en el diente: 409 con `actual`', async () => {
    const id = await nuevoPaciente();
    const caries = await hallazgo(prueba, a.clinicaId, id, {
      fdi: 26,
      tipo: 'caries',
      cara: 'O',
      claseBlack: 'I',
    });
    const c = await conflicto(
      pedirCambio(prueba, token, id, {
        fdi: 26,
        agregar: [{ tipo: 'extraccion_indicada', estado: 'por_realizar' }],
      }),
    );
    expect(c.codigo).toBe('conflicto');
    expect(c.detalles).toEqual([
      { campo: 'agregar.0.tipo', mensaje: expect.any(String) as string },
    ]);
    expect(c.actual.fdi).toBe(26);
    expect(c.actual.hallazgos.map((h) => h.id)).toEqual([caries]);
    // Quitando las caries en el mismo toque, sí.
    const r = await cambio(prueba, token, id, {
      fdi: 26,
      cerrar: [caries],
      agregar: [{ tipo: 'extraccion_indicada', estado: 'por_realizar' }],
    });
    expect(r.hallazgos.map((h) => h.tipo)).toEqual(['extraccion_indicada']);
  });

  it('cerrar un hallazgo ya cerrado (o de otro diente): 409 con `actual` y el campo', async () => {
    const id = await nuevoPaciente();
    const corona = await cambio(prueba, token, id, {
      fdi: 14,
      agregar: [{ tipo: 'corona', estado: 'por_realizar' }],
    });
    const quitado = await cambio(prueba, token, id, { fdi: 14, cerrar: corona.abiertos });
    expect(quitado.hallazgos).toEqual([]);
    const otro = await cambio(prueba, token, id, {
      fdi: 14,
      agregar: [{ tipo: 'endodoncia', estado: 'realizado' }],
    });
    const c = await conflicto(pedirCambio(prueba, token, id, { fdi: 14, cerrar: corona.abiertos }));
    expect(c.mensaje).toMatch(/Otra persona/);
    expect(c.detalles).toEqual([{ campo: 'cerrar.0', mensaje: expect.any(String) as string }]);
    expect(c.actual).toEqual({ fdi: 14, hallazgos: otro.hallazgos });

    // Un id vigente de otro diente tampoco se cierra desde este.
    const c2 = await conflicto(pedirCambio(prueba, token, id, { fdi: 15, cerrar: otro.abiertos }));
    expect(c2.actual).toEqual({ fdi: 15, hallazgos: [] });
    expect(await vigente(prueba, a.clinicaId, otro.abiertos[0] ?? '')).toBe(true);
  });

  it('todo o nada: si una parte choca, no se cierra ni se abre nada', async () => {
    const id = await nuevoPaciente();
    const corona = await hallazgo(prueba, a.clinicaId, id, { fdi: 47, tipo: 'corona' });
    const caries = await hallazgo(prueba, a.clinicaId, id, {
      fdi: 47,
      tipo: 'caries',
      cara: 'O',
      claseBlack: 'I',
    });
    // Cierra la corona (válido), abre un sellante (válido) y una extracción que choca con la caries.
    const c = await conflicto(
      pedirCambio(prueba, token, id, {
        fdi: 47,
        cerrar: [corona],
        agregar: [
          { tipo: 'sellante', estado: 'por_realizar' },
          { tipo: 'extraccion_indicada', estado: 'por_realizar' },
        ],
      }),
    );
    expect(c.detalles).toEqual([
      { campo: 'agregar.1.tipo', mensaje: expect.any(String) as string },
    ]);
    expect(c.actual.hallazgos.map((h) => h.id).sort()).toEqual([corona, caries].sort());
    expect(await vigente(prueba, a.clinicaId, corona)).toBe(true);
    const o = await odontograma(prueba, token, id);
    expect(o.hallazgos.map((h) => h.tipo).sort()).toEqual(['caries', 'corona']);

    // Un 400 de la base también revierte lo anterior del mismo pedido.
    await esperarError(
      pedirCambio(prueba, token, id, {
        fdi: 47,
        cerrar: [corona],
        agregar: [
          { tipo: 'sellante', estado: 'por_realizar' },
          { tipo: 'sellante', estado: 'realizado' },
        ],
      }),
      400,
      'datos_invalidos',
    );
    expect(await vigente(prueba, a.clinicaId, corona)).toBe(true);
  });

  it('deshacer con `reabre` conserva quién y cuándo lo detectó y lo realizó', async () => {
    const id = await nuevoPaciente();
    const r = await cambio(prueba, token, id, {
      fdi: 24,
      agregar: [{ tipo: 'endodoncia', estado: 'realizado', nota: 'Conducto único' }],
    });
    const original = r.hallazgos[0];
    if (!original) throw new Error('Falta el hallazgo.');
    expect(original.realizadoPor).toBe(await nombreDe(prueba, a.clinicaId, odontologo.usuarioId));

    // Otra persona (el dueño) lo quita y después deshace.
    const tokenDueno = await a.dueno.token();
    await cambio(prueba, tokenDueno, id, { fdi: 24, cerrar: [original.id] });
    const deshecho = await cambio(prueba, tokenDueno, id, {
      fdi: 24,
      agregar: [
        { tipo: 'endodoncia', estado: 'realizado', nota: 'Conducto único', reabre: original.id },
      ],
    });
    const reabierto = deshecho.hallazgos[0];
    expect(reabierto?.id).toBe(deshecho.abiertos[0]);
    expect(reabierto?.id).not.toBe(original.id);
    expect(reabierto).toMatchObject({
      detectadoEn: original.detectadoEn,
      detectadoPor: original.detectadoPor,
      realizadoEn: original.realizadoEn,
      realizadoPor: original.realizadoPor,
    });

    // `reabre` de un hallazgo vigente, o distinto del que se agrega: 400 en agregar.<i>.reabre.
    const mal = await esperarError(
      pedirCambio(prueba, token, id, {
        fdi: 24,
        agregar: [{ tipo: 'corona', estado: 'por_realizar', reabre: original.id }],
      }),
      400,
      'datos_invalidos',
    );
    expect(mal.body).toMatchObject({ detalles: [{ campo: 'agregar.0.reabre' }] });
  });
});

describe('PATCH /hallazgos/:id/estado', () => {
  it('realizado guarda quién y cuándo; por realizar los limpia', async () => {
    const id = await nuevoPaciente();
    const h = await hallazgo(prueba, a.clinicaId, id, { fdi: 12, tipo: 'corona' });
    const antes = Date.now();
    const realizado = segun(
      hallazgoSchema.strict(),
      (
        await prueba
          .pedir('patch', `/hallazgos/${h}/estado`, { token, cuerpo: { estado: 'realizado' } })
          .expect(200)
      ).body,
    );
    expect(realizado).toMatchObject({
      id: h,
      estado: 'realizado',
      realizadoPor: await nombreDe(prueba, a.clinicaId, odontologo.usuarioId),
    });
    expect(Date.parse(realizado.realizadoEn ?? '')).toBeGreaterThanOrEqual(antes - 5_000);

    const deVuelta = segun(
      hallazgoSchema,
      (
        await prueba
          .pedir('patch', `/hallazgos/${h}/estado`, { token, cuerpo: { estado: 'por_realizar' } })
          .expect(200)
      ).body,
    );
    expect(deVuelta).toMatchObject({
      estado: 'por_realizar',
      realizadoEn: null,
      realizadoPor: null,
    });
    // Lo ve el odontograma.
    const o = segun(odontogramaSchema, (await odontograma(prueba, token, id)) as unknown);
    expect(o.hallazgos[0]?.estado).toBe('por_realizar');
  });

  it('«ausente» no lleva estado: 400 en estado', async () => {
    const id = await nuevoPaciente();
    const h = await hallazgo(prueba, a.clinicaId, id, { fdi: 18, tipo: 'ausente' });
    const r = await esperarError(
      prueba.pedir('patch', `/hallazgos/${h}/estado`, { token, cuerpo: { estado: 'realizado' } }),
      400,
      'datos_invalidos',
    );
    expect(r.body).toMatchObject({ detalles: [{ campo: 'estado' }] });
  });

  it('estado inválido en el cuerpo: 400', async () => {
    const id = await nuevoPaciente();
    const h = await hallazgo(prueba, a.clinicaId, id, { fdi: 17, tipo: 'corona' });
    await esperarError(
      prueba.pedir('patch', `/hallazgos/${h}/estado`, { token, cuerpo: { estado: 'hecho' } }),
      400,
      'datos_invalidos',
    );
  });

  it('hallazgo que ya no está vigente: 409 con `actual` del diente', async () => {
    const id = await nuevoPaciente();
    const r = await cambio(prueba, token, id, {
      fdi: 44,
      agregar: [{ tipo: 'corona', estado: 'por_realizar' }],
    });
    const quitado = r.abiertos[0] ?? '';
    const otro = await cambio(prueba, token, id, {
      fdi: 44,
      cerrar: [quitado],
      agregar: [{ tipo: 'implante', estado: 'por_realizar' }],
    });
    const c = await conflicto(
      prueba.pedir('patch', `/hallazgos/${quitado}/estado`, {
        token,
        cuerpo: { estado: 'realizado' },
      }),
    );
    expect(c.detalles).toEqual([{ campo: 'estado', mensaje: expect.any(String) as string }]);
    expect(c.actual).toEqual({ fdi: 44, hallazgos: otro.hallazgos });
    expect(c.actual.hallazgos[0]?.estado).toBe('por_realizar');
  });
});
