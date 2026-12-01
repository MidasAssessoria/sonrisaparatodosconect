/**
 * Agenda y turnos (Sprint 5, contrato/agenda.ts) por HTTP contra Postgres real: permisos por rol y
 * por sede, aislamiento entre clínicas, la forma exacta del contrato, superposición, paciente
 * ocupado, validaciones por campo, estados, cancelación, disponibilidad y agenda de una semana.
 * La concurrencia está en turnos-concurrencia.test.ts.
 */
import { randomUUID } from 'node:crypto';
import {
  crearAlertaDePrueba,
  crearBloqueoDePrueba,
  crearHorarioSedeDePrueba,
  crearPacienteDePrueba,
  crearProfesionalDePrueba,
  crearTramoDePrueba,
  crearTurnoDePrueba,
} from '@conecta/db/pruebas';
import {
  agendaSchema,
  disponibilidadSchema,
  errorPacienteOcupadoSchema,
  type ErrorApi,
  opcionesAgendaSchema,
  turnoDetalleSchema,
  turnoSchema,
} from '@conecta/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  comoSistema,
  crearClinica,
  crearPrueba,
  esperarError,
  segun,
  type Clinica,
  type Prueba,
} from './ayudas.js';
import {
  armarEscenario,
  fechaLocal,
  instanteLocal,
  mismoInstante,
  paciente,
  type Escenario,
} from './agenda-ayudas.js';
import { auditoriaDe } from './profesionales-ayudas.js';

type Metodo = 'get' | 'post' | 'patch';

/** Cualquier texto (para `toEqual`). */
const TEXTO = expect.any(String) as string;

/** El cuerpo de un error, con el tipo del contrato. */
const errorDe = (r: { body: unknown }): ErrorApi => r.body as ErrorApi;

describe('agenda y turnos', () => {
  let prueba: Prueba;
  let e: Escenario;
  let b: Clinica;
  /** Turno de la clínica B (para los 404). */
  let turnoB: string;
  let sedeB: string;
  let pacienteB: string;
  let profesionalB: string;
  let clinicaId: string;

  beforeAll(async () => {
    prueba = await crearPrueba();
    e = await armarEscenario(prueba);
    clinicaId = e.a.clinicaId;

    b = await crearClinica(prueba, { sedes: 1 });
    sedeB = b.sedes[0]?.sedeId ?? '';
    await crearHorarioSedeDePrueba(prueba.admin, { clinicaId: b.clinicaId, sedeId: sedeB });
    profesionalB = (await crearProfesionalDePrueba(prueba.admin, { clinicaId: b.clinicaId }))
      .profesionalId;
    await crearTramoDePrueba(prueba.admin, {
      clinicaId: b.clinicaId,
      profesionalId: profesionalB,
      sedeId: sedeB,
    });
    pacienteB = (await crearPacienteDePrueba(prueba.admin, { clinicaId: b.clinicaId })).pacienteId;
    turnoB = (
      await crearTurnoDePrueba(prueba.admin, {
        clinicaId: b.clinicaId,
        sedeId: sedeB,
        pacienteId: pacienteB,
        profesionalId: profesionalB,
        inicio: await instanteLocal(prueba, await fechaLocal(prueba, 10), '10:00'),
      })
    ).turnoId;
  });

  afterAll(async () => {
    await prueba.cerrar();
  });

  const pedir = (metodo: Metodo, ruta: string, token: string | undefined, cuerpo?: object) =>
    prueba.pedir(metodo, ruta, {
      ...(token ? { token } : {}),
      ...(cuerpo !== undefined ? { cuerpo } : {}),
    });

  const en = async (dias: number, hora: string) =>
    instanteLocal(prueba, await fechaLocal(prueba, dias), hora);

  /** Alta por la API (201) con la recepción de S1 por defecto. */
  const crear = async (cuerpo: Record<string, unknown>, token = e.tokens.recepcion) =>
    segun(
      turnoSchema,
      (await pedir('post', '/turnos', token, { duracionMin: 30, ...cuerpo }).expect(201)).body,
    );

  /** Turno directo en la tabla (sin reglas): para el pasado o para otra sede. */
  const directo = async (
    opciones: Partial<Parameters<typeof crearTurnoDePrueba>[1]> & { inicio: string },
  ) =>
    (
      await crearTurnoDePrueba(prueba.admin, {
        clinicaId,
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.acosta.id,
        ...opciones,
      })
    ).turnoId;

  // -------------------------------------------------------------------------------------------
  // Permisos, sede y aislamiento
  // -------------------------------------------------------------------------------------------

  describe('permisos por rol, por sede y entre clínicas', () => {
    /** Un turno nuevo de S1 (agendado, en el futuro) para cada caso que lo cambia. */
    /**
     * Un hueco nuevo de 30 minutos en cada llamada: de 08:00 a 19:30, y al llenarse el día pasa al
     * siguiente (desde 30 días adelante, lejos del resto de las pruebas).
     */
    let n = 0;
    const siguienteHueco = async (): Promise<string> => {
      const dia = 30 + Math.floor(n / 24);
      const minutos = 8 * 60 + (n % 24) * 30;
      n += 1;
      const hh = `${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`;
      return en(dia, hh);
    };
    const nuevoTurnoS1 = async () => directo({ inicio: await siguienteHueco() });

    interface Caso {
      ruta: string;
      metodo: Metodo;
      preparar: () => Promise<{ ruta: string; cuerpo?: object }>;
      estado: number;
      esquema: z.ZodType;
    }

    const casos = (): Caso[] => [
      {
        ruta: 'GET /agenda',
        metodo: 'get',
        preparar: async () => {
          const d = await fechaLocal(prueba, 10);
          return { ruta: `/agenda?desde=${d}&hasta=${d}` };
        },
        estado: 200,
        esquema: agendaSchema,
      },
      {
        ruta: 'GET /agenda/opciones',
        metodo: 'get',
        preparar: () => Promise.resolve({ ruta: '/agenda/opciones' }),
        estado: 200,
        esquema: opcionesAgendaSchema,
      },
      {
        ruta: 'GET /disponibilidad',
        metodo: 'get',
        preparar: async () => ({
          ruta: `/disponibilidad?fecha=${await fechaLocal(prueba, 10)}&duracionMin=30`,
        }),
        estado: 200,
        esquema: disponibilidadSchema,
      },
      {
        ruta: 'POST /turnos',
        metodo: 'post',
        preparar: async () => ({
          ruta: '/turnos',
          cuerpo: {
            sedeId: e.s1.sedeId,
            pacienteId: await paciente(prueba, clinicaId),
            profesionalId: e.benitez.id,
            inicio: await siguienteHueco(),
            duracionMin: 15,
          },
        }),
        estado: 201,
        esquema: turnoSchema,
      },
      {
        ruta: 'GET /turnos/:id',
        metodo: 'get',
        preparar: async () => ({ ruta: `/turnos/${await nuevoTurnoS1()}` }),
        estado: 200,
        esquema: turnoDetalleSchema,
      },
      {
        ruta: 'PATCH /turnos/:id',
        metodo: 'patch',
        preparar: async () => ({
          ruta: `/turnos/${await nuevoTurnoS1()}`,
          cuerpo: { nota: 'Trae radiografía' },
        }),
        estado: 200,
        esquema: turnoSchema,
      },
      {
        ruta: 'POST /turnos/:id/estado',
        metodo: 'post',
        preparar: async () => ({
          ruta: `/turnos/${await nuevoTurnoS1()}/estado`,
          cuerpo: { estado: 'confirmada' },
        }),
        estado: 200,
        esquema: turnoDetalleSchema,
      },
      {
        ruta: 'POST /turnos/:id/cancelar',
        metodo: 'post',
        preparar: async () => ({
          ruta: `/turnos/${await nuevoTurnoS1()}/cancelar`,
          cuerpo: { motivo: 'Avisó que no viene' },
        }),
        estado: 200,
        esquema: turnoDetalleSchema,
      },
    ];

    /** Roles reales (matriz de la base) que pueden cada ruta. */
    const PUEDEN: Record<string, (keyof Escenario['tokens'])[]> = {
      'GET /agenda': ['dueno', 'administracion', 'odontologo', 'asistente', 'recepcion'],
      'GET /agenda/opciones': ['dueno', 'administracion', 'odontologo', 'asistente', 'recepcion'],
      'GET /disponibilidad': ['dueno', 'administracion', 'odontologo', 'asistente', 'recepcion'],
      'POST /turnos': ['dueno', 'odontologo', 'asistente', 'recepcion'],
      'GET /turnos/:id': ['dueno', 'administracion', 'odontologo', 'asistente', 'recepcion'],
      'PATCH /turnos/:id': ['dueno', 'odontologo', 'asistente', 'recepcion'],
      'POST /turnos/:id/estado': ['dueno', 'odontologo', 'asistente', 'recepcion'],
      'POST /turnos/:id/cancelar': ['dueno', 'recepcion'],
    };
    const ROLES = ['dueno', 'administracion', 'odontologo', 'asistente', 'recepcion'] as const;

    it('cubre las 8 rutas del contrato', () => {
      expect(casos().map((c) => c.ruta)).toEqual(Object.keys(PUEDEN));
    });

    it('sin token: 401 en todas', async () => {
      for (const caso of casos()) {
        const { ruta, cuerpo } = await caso.preparar();
        await esperarError(pedir(caso.metodo, ruta, undefined, cuerpo), 401, 'no_autenticado');
      }
    });

    it('cada rol de sistema: la forma del contrato si puede, 403 sin_permiso si no', async () => {
      for (const caso of casos()) {
        for (const rol of ROLES) {
          const { ruta, cuerpo } = await caso.preparar();
          const pedido = pedir(caso.metodo, ruta, e.tokens[rol], cuerpo);
          if (PUEDEN[caso.ruta]?.includes(rol)) {
            const r = await pedido;
            expect({ caso: caso.ruta, rol, estado: r.status }).toEqual({
              caso: caso.ruta,
              rol,
              estado: caso.estado,
            });
            segun(caso.esquema, r.body);
          } else {
            const r = await esperarError(pedido, 403, 'sin_permiso');
            expect(JSON.stringify(r.body)).not.toMatch(/agenda:/);
          }
        }
      }
    });

    it('un rol sin ningún permiso de agenda: 403 en las 8', async () => {
      for (const caso of casos()) {
        const { ruta, cuerpo } = await caso.preparar();
        await esperarError(
          pedir(caso.metodo, ruta, e.tokens.sinAgenda, cuerpo),
          403,
          'sin_permiso',
        );
      }
    });

    it('sede que el pedido nombra y no es tuya: 403 sede_no_permitida (también de otra clínica o al azar)', async () => {
      const d = await fechaLocal(prueba, 10);
      for (const sede of [e.s2.sedeId, sedeB, randomUUID()]) {
        await esperarError(
          pedir('get', `/agenda?desde=${d}&hasta=${d}&sedeId=${sede}`, e.tokens.recepcion),
          403,
          'sede_no_permitida',
        );
        await esperarError(
          pedir('get', `/agenda/opciones?sedeId=${sede}`, e.tokens.recepcion),
          403,
          'sede_no_permitida',
        );
        await esperarError(
          pedir(
            'get',
            `/disponibilidad?fecha=${d}&duracionMin=30&sedeId=${sede}`,
            e.tokens.recepcion,
          ),
          403,
          'sede_no_permitida',
        );
        await esperarError(
          pedir('post', '/turnos', e.tokens.recepcion, {
            sedeId: sede,
            pacienteId: await paciente(prueba, clinicaId),
            profesionalId: e.rojas.id,
            inicio: await en(10, '09:00'),
            duracionMin: 30,
          }),
          403,
          'sede_no_permitida',
        );
      }
      // Quien ve todas las sedes tampoco puede nombrar una de otra clínica.
      await esperarError(
        pedir('get', `/agenda?desde=${d}&hasta=${d}&sedeId=${sedeB}`, e.tokens.administracion),
        403,
        'sede_no_permitida',
      );
    });

    it('«Todas» al crear con un profesional que a esa hora atiende en una sede ajena: 403', async () => {
      await esperarError(
        pedir('post', '/turnos', e.tokens.recepcion, {
          pacienteId: await paciente(prueba, clinicaId),
          profesionalId: e.rojas.id,
          inicio: await en(10, '09:00'),
          duracionMin: 30,
        }),
        403,
        'sede_no_permitida',
      );
    });

    it('mover un turno propio a una sede ajena: 403 sede_no_permitida, sin cambiar nada', async () => {
      const id = await nuevoTurnoS1();
      await esperarError(
        pedir('patch', `/turnos/${id}`, e.tokens.recepcion, {
          sedeId: e.s2.sedeId,
          profesionalId: e.rojas.id,
        }),
        403,
        'sede_no_permitida',
      );
      const r = await pedir('get', `/turnos/${id}`, e.tokens.recepcion).expect(200);
      expect(segun(turnoDetalleSchema, r.body).sedeId).toBe(e.s1.sedeId);
    });

    it('un turno de otra sede responde como uno que no existe (404), igual que uno de otra clínica', async () => {
      const deS2 = await directo({
        sedeId: e.s2.sedeId,
        profesionalId: e.rojas.id,
        inicio: await en(10, '15:00'),
      });
      const rutas = (id: string): [Metodo, string, object | undefined][] => [
        ['get', `/turnos/${id}`, undefined],
        ['patch', `/turnos/${id}`, { nota: 'x' }],
        ['post', `/turnos/${id}/estado`, { estado: 'confirmada' }],
        ['post', `/turnos/${id}/cancelar`, { motivo: 'Probando' }],
      ];
      const cuerpos: string[] = [];
      for (const id of [deS2, turnoB, randomUUID()]) {
        for (const [metodo, ruta, cuerpo] of rutas(id)) {
          const r = await esperarError(
            pedir(metodo, ruta, e.tokens.recepcion, cuerpo),
            404,
            'no_encontrado',
          );
          cuerpos.push(JSON.stringify(r.body));
        }
      }
      // Exactamente la misma respuesta: no se distingue «de otra sede» de «no existe».
      expect(new Set(cuerpos).size).toBe(1);
      // Nada cambió en el turno de S2: quien ve S2 lo encuentra agendado y sin nota.
      const visto = segun(
        turnoDetalleSchema,
        (await pedir('get', `/turnos/${deS2}`, e.tokens.recepcion12).expect(200)).body,
      );
      expect({ estado: visto.estado, nota: visto.nota }).toEqual({
        estado: 'agendada',
        nota: null,
      });
      // Id que no es UUID: 404 sin llegar a la base.
      await esperarError(pedir('get', '/turnos/123', e.tokens.recepcion), 404, 'no_encontrado');
    });

    it('otra clínica: el turno da 404 a su dueño; paciente o profesional ajenos en el cuerpo, 400 en su campo', async () => {
      for (const [metodo, ruta, cuerpo] of [
        ['get', `/turnos/${turnoB}`, undefined],
        ['patch', `/turnos/${turnoB}`, { nota: 'x' }],
        ['post', `/turnos/${turnoB}/estado`, { estado: 'confirmada' }],
        ['post', `/turnos/${turnoB}/cancelar`, { motivo: 'Probando' }],
      ] as [Metodo, string, object | undefined][]) {
        await esperarError(pedir(metodo, ruta, e.tokens.dueno, cuerpo), 404, 'no_encontrado');
      }
      const base = {
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.acosta.id,
        inicio: await en(10, '19:00'),
        duracionMin: 30,
      };
      const r1 = await esperarError(
        pedir('post', '/turnos', e.tokens.recepcion, { ...base, pacienteId: pacienteB }),
        400,
        'datos_invalidos',
      );
      expect(errorDe(r1).detalles).toEqual([{ campo: 'pacienteId', mensaje: TEXTO }]);
      const r2 = await esperarError(
        pedir('post', '/turnos', e.tokens.recepcion, { ...base, profesionalId: profesionalB }),
        400,
        'datos_invalidos',
      );
      expect(errorDe(r2).detalles).toEqual([{ campo: 'profesionalId', mensaje: TEXTO }]);
    });
  });

  // -------------------------------------------------------------------------------------------
  // Camino feliz con la forma del contrato
  // -------------------------------------------------------------------------------------------

  describe('alta, detalle y edición', () => {
    it('POST 201 con el Turno exacto; GET con estados y alertas; queda `ver` en la auditoría', async () => {
      const pacienteId = (
        await crearPacienteDePrueba(prueba.admin, {
          clinicaId,
          nombres: 'Lucía',
          apellidos: 'Benítez',
          telefono: '0981555444',
        })
      ).pacienteId;
      await crearAlertaDePrueba(prueba.admin, {
        clinicaId,
        pacienteId,
        texto: 'Alergia a la penicilina',
      });
      const inicio = await en(11, '09:00');
      const respuesta = await pedir('post', '/turnos', e.tokens.recepcion, {
        sedeId: e.s1.sedeId,
        pacienteId,
        profesionalId: e.acosta.id,
        sillonId: e.s1.sillonId,
        inicio,
        duracionMin: 45,
        nota: 'Primera consulta',
      }).expect(201);
      const turno = segun(turnoSchema, respuesta.body);
      expect(Object.keys(respuesta.body as object).sort()).toEqual(
        Object.keys(turnoSchema.shape).sort(),
      );
      expect(turno).toEqual({
        id: TEXTO,
        sedeId: e.s1.sedeId,
        paciente: {
          id: pacienteId,
          nombre: expect.stringContaining('Lucía') as string,
          telefono: TEXTO,
          conAlerta: true,
        },
        profesional: { id: e.acosta.id, nombre: 'Dra. Acosta', color: TEXTO },
        sillon: { id: e.s1.sillonId, nombre: 'Sillón 1' },
        tratamiento: null,
        inicio: TEXTO,
        fin: TEXTO,
        duracionMin: 45,
        estado: 'agendada',
        origen: 'recepcion',
        nota: 'Primera consulta',
        cancelacion: null,
        creadoPor: TEXTO,
        creadoEn: TEXTO,
      });
      expect(mismoInstante(turno.inicio, inicio)).toBe(true);
      expect(Date.parse(turno.fin) - Date.parse(turno.inicio)).toBe(45 * 60_000);

      // Recepción (pacientes:ver, sin ficha clínica): ve el texto de la alerta.
      const detalle = segun(
        turnoDetalleSchema,
        (await pedir('get', `/turnos/${turno.id}`, e.tokens.recepcion).expect(200)).body,
      );
      expect(detalle.estados).toEqual([
        {
          estadoAnterior: null,
          estadoNuevo: 'agendada',
          por: turno.creadoPor,
          en: TEXTO,
          motivo: null,
        },
      ]);
      expect(detalle.alertas).toEqual([
        { origen: 'manual', texto: 'Alergia a la penicilina', tipo: 'alergia', detalle: null },
      ]);
      const vistos = (await auditoriaDe(prueba, clinicaId, 'turno', turno.id)).filter(
        (f) => f.accion === 'ver',
      );
      expect(vistos).toHaveLength(1);
      expect(vistos[0]).toMatchObject({ modulo: 'agenda', sede_id: e.s1.sedeId });

      // Sin pacientes:ver: sin alertas, sin teléfono ni conAlerta, y no queda `ver`.
      const sinAlertas = segun(
        turnoDetalleSchema,
        (await pedir('get', `/turnos/${turno.id}`, e.tokens.soloAgenda).expect(200)).body,
      );
      expect(sinAlertas.alertas).toEqual([]);
      expect(sinAlertas.paciente).toMatchObject({ telefono: null, conAlerta: false });
      expect(
        (await auditoriaDe(prueba, clinicaId, 'turno', turno.id)).filter((f) => f.accion === 'ver'),
      ).toHaveLength(1);
    });

    it('PATCH mueve y corrige; un turno confirmado movido sigue confirmado; null borra', async () => {
      const t = await crear({
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.acosta.id,
        sillonId: e.s1.sillonId,
        inicio: await en(11, '11:00'),
        nota: 'Nota inicial',
      });
      await pedir('post', `/turnos/${t.id}/estado`, e.tokens.recepcion, {
        estado: 'confirmada',
      }).expect(200);
      const nuevoInicio = await en(11, '12:00');
      const movido = segun(
        turnoSchema,
        (
          await pedir('patch', `/turnos/${t.id}`, e.tokens.recepcion, {
            inicio: nuevoInicio,
            duracionMin: 60,
            profesionalId: e.benitez.id,
            sillonId: null,
            nota: null,
          }).expect(200)
        ).body,
      );
      expect(movido).toMatchObject({
        id: t.id,
        estado: 'confirmada',
        duracionMin: 60,
        profesional: { id: e.benitez.id, nombre: 'Dra. Benítez' },
        sillon: null,
        nota: null,
      });
      expect(mismoInstante(movido.inicio, nuevoInicio)).toBe(true);
      // Sin cambios: responde el mismo turno.
      const igual = segun(
        turnoSchema,
        (await pedir('patch', `/turnos/${t.id}`, e.tokens.recepcion, {}).expect(200)).body,
      );
      expect(igual).toEqual(movido);
      // Validación del contrato.
      const r = await esperarError(
        pedir('patch', `/turnos/${t.id}`, e.tokens.recepcion, { duracionMin: 20 }),
        400,
        'datos_invalidos',
      );
      expect(errorDe(r).detalles).toEqual([{ campo: 'duracionMin', mensaje: TEXTO }]);
    });
  });

  // -------------------------------------------------------------------------------------------
  // Superposición y paciente ocupado
  // -------------------------------------------------------------------------------------------

  describe('superposición y paciente ocupado', () => {
    it('mismo profesional: 409 con quién atiende y de qué hora a qué hora; pegado sí', async () => {
      await crear({
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.acosta.id,
        inicio: await en(12, '10:00'),
      });
      const r = await esperarError(
        pedir('post', '/turnos', e.tokens.recepcion, {
          sedeId: e.s1.sedeId,
          pacienteId: await paciente(prueba, clinicaId),
          profesionalId: e.acosta.id,
          inicio: await en(12, '10:15'),
          duracionMin: 30,
        }),
        409,
        'conflicto',
      );
      expect(errorDe(r).mensaje).toBe(
        'Ese horario ya está ocupado: Dra. Acosta atiende de 10:00 a 10:30.',
      );
      expect(errorDe(r).detalles).toEqual([{ campo: 'inicio', mensaje: TEXTO }]);
      expect(r.body).not.toHaveProperty('existente');
      // Pegado antes y después: sí.
      for (const hora of ['09:30', '10:30']) {
        await crear({
          sedeId: e.s1.sedeId,
          pacienteId: await paciente(prueba, clinicaId),
          profesionalId: e.acosta.id,
          inicio: await en(12, hora),
        });
      }
    });

    it('mismo sillón con otro profesional: 409 con el sillón', async () => {
      await crear({
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.acosta.id,
        sillonId: e.s1.sillonId,
        inicio: await en(12, '14:00'),
      });
      const r = await esperarError(
        pedir('post', '/turnos', e.tokens.recepcion, {
          sedeId: e.s1.sedeId,
          pacienteId: await paciente(prueba, clinicaId),
          profesionalId: e.benitez.id,
          sillonId: e.s1.sillonId,
          inicio: await en(12, '14:15'),
          duracionMin: 30,
        }),
        409,
        'conflicto',
      );
      expect(errorDe(r).mensaje).toBe(
        'Ese sillón ya está ocupado: Dra. Acosta atiende en Sillón 1 de 14:00 a 14:30.',
      );
      expect(errorDe(r).detalles).toEqual([{ campo: 'sillonId', mensaje: TEXTO }]);
    });

    it('paciente con otro turno a esa hora: 409 con `existente`; con la confirmación, 201', async () => {
      const pacienteId = await paciente(prueba, clinicaId);
      const primero = await crear({
        sedeId: e.s1.sedeId,
        pacienteId,
        profesionalId: e.acosta.id,
        inicio: await en(12, '16:00'),
      });
      const cuerpo = {
        sedeId: e.s1.sedeId,
        pacienteId,
        profesionalId: e.benitez.id,
        inicio: await en(12, '16:15'),
        duracionMin: 30,
      };
      const r = await esperarError(
        pedir('post', '/turnos', e.tokens.recepcion, cuerpo),
        409,
        'conflicto',
      );
      const cuerpo409 = segun(errorPacienteOcupadoSchema, r.body);
      expect(cuerpo409.detalles).toEqual([{ campo: 'confirmarPacienteOcupado', mensaje: TEXTO }]);
      expect(cuerpo409.existente).toEqual(primero);
      expect(cuerpo409.mensaje).toBe(
        'El paciente ya tiene otro turno a esa hora. Si querés agendarlo igual, confirmalo.',
      );
      // Con la sede visible no hay aviso en la auditoría (el otro turno se muestra entero).
      expect(
        (await auditoriaDe(prueba, clinicaId, 'turno', primero.id)).filter(
          (f) => f.accion === 'ver',
        ),
      ).toEqual([]);
      // PATCH: el mismo aviso al mover otro turno del paciente encima del primero.
      const otro = await crear({ ...cuerpo, inicio: await en(12, '18:00') });
      const rPatch = await esperarError(
        pedir('patch', `/turnos/${otro.id}`, e.tokens.recepcion, { inicio: cuerpo.inicio }),
        409,
        'conflicto',
      );
      expect(segun(errorPacienteOcupadoSchema, rPatch.body).existente).toEqual(primero);
      const segundo = await crear({ ...cuerpo, confirmarPacienteOcupado: true });
      expect(segundo.paciente.id).toBe(pacienteId);
    });

    it('paciente ocupado en una sede que quien pide no ve: `existente` null, sin nombres y con el aviso auditado', async () => {
      const pacienteId = await paciente(prueba, clinicaId);
      const enS2 = await directo({
        sedeId: e.s2.sedeId,
        profesionalId: e.rojas.id,
        pacienteId,
        inicio: await en(12, '17:00'),
      });
      const r = await esperarError(
        pedir('post', '/turnos', e.tokens.recepcion, {
          sedeId: e.s1.sedeId,
          pacienteId,
          profesionalId: e.acosta.id,
          inicio: await en(12, '17:00'),
          duracionMin: 30,
        }),
        409,
        'conflicto',
      );
      const cuerpo409 = segun(errorPacienteOcupadoSchema, r.body);
      expect(cuerpo409.existente).toBeNull();
      expect(cuerpo409.detalles?.[0]?.campo).toBe('confirmarPacienteOcupado');
      expect(cuerpo409.mensaje).toBe(
        'El paciente ya tiene otro turno a esa hora en otra sede. Si querés agendarlo igual, confirmalo.',
      );
      // El aviso quedó en la auditoría (confirmado: se lee desde otra conexión) y el intento no.
      const avisos = await comoSistema<{ despues: unknown; usuario_id: string | null }>(
        prueba.admin,
        clinicaId,
        `select despues, usuario_id from app.audit_log
         where clinica_id = $1 and entidad = 'turno' and entidad_id = $2 and accion = 'ver'`,
        [clinicaId, enS2],
      );
      expect(avisos.rows).toHaveLength(1);
      expect(JSON.stringify(avisos.rows[0]?.despues)).toContain('paciente_ocupado');
      const turnosDelPaciente = await comoSistema<{ n: string }>(
        prueba.admin,
        clinicaId,
        'select count(*) as n from app.turno where clinica_id = $1 and paciente_id = $2',
        [clinicaId, pacienteId],
      );
      expect(Number(turnosDelPaciente.rows[0]?.n)).toBe(1);
    });

    it('superposición con un turno de una sede que quien pide no ve: sin horario ni nombres', async () => {
      // Turno directo (sin reglas) de la Dra. Acosta en S2, que la recepción de S1 no ve.
      await directo({
        sedeId: e.s2.sedeId,
        profesionalId: e.acosta.id,
        inicio: await en(12, '19:00'),
      });
      const r = await esperarError(
        pedir('post', '/turnos', e.tokens.recepcion, {
          sedeId: e.s1.sedeId,
          pacienteId: await paciente(prueba, clinicaId),
          profesionalId: e.acosta.id,
          inicio: await en(12, '19:00'),
          duracionMin: 30,
        }),
        409,
        'conflicto',
      );
      expect(errorDe(r).mensaje).toBe('Ese profesional ya tiene un turno a esa hora en otra sede.');
      expect(r.body).not.toHaveProperty('existente');
    });
  });

  // -------------------------------------------------------------------------------------------
  // Validaciones por campo
  // -------------------------------------------------------------------------------------------

  describe('400 por campo', () => {
    /** Cuerpo válido (Dra. Acosta en S1) con `cambios`. */
    const intento = async (cambios: Record<string, unknown>): Promise<object> => ({
      sedeId: e.s1.sedeId,
      pacienteId: await paciente(prueba, clinicaId),
      profesionalId: e.acosta.id,
      inicio: await en(13, '10:00'),
      duracionMin: 30,
      ...cambios,
    });

    /** POST /turnos → 400 con un único detalle en `campo`. */
    const esperarCampo = async (
      cuerpo: Promise<object>,
      campo: string,
      token = e.tokens.recepcion,
    ): Promise<{ mensaje: string }> => {
      const r = await esperarError(
        pedir('post', '/turnos', token, await cuerpo),
        400,
        'datos_invalidos',
      );
      expect(errorDe(r).detalles).toEqual([{ campo, mensaje: TEXTO }]);
      return r.body as { mensaje: string };
    };

    it('fuera del horario de la sede, en el pasado y en un bloqueo: campo inicio', async () => {
      const fuera = await esperarCampo(intento({ inicio: await en(13, '19:45') }), 'inicio');
      expect(fuera.mensaje).toMatch(/fuera del horario/);
      const pasado = await esperarCampo(intento({ inicio: await en(-1, '10:00') }), 'inicio');
      expect(pasado.mensaje).toMatch(/^Ese horario ya pasó/);
      await crearBloqueoDePrueba(prueba.admin, {
        clinicaId,
        profesionalId: e.acosta.id,
        desde: await en(13, '14:00'),
        hasta: await en(13, '16:00'),
        motivo: 'Congreso',
      });
      const bloqueo = await esperarCampo(intento({ inicio: await en(13, '15:30') }), 'inicio');
      expect(bloqueo.mensaje).toMatch(/bloqueada/);
    });

    it('sede próxima: campo sedeId; sillón de otra sede: campo sillonId', async () => {
      await esperarCampo(intento({ sedeId: e.s3.sedeId }), 'sedeId', e.tokens.dueno);
      await esperarCampo(intento({ sillonId: e.s2.sillonId }), 'sillonId');
    });

    it('«Todas» sin sedeId: la sede sale del tramo; sin tramo a esa hora, 400 en sedeId', async () => {
      const enS1 = await crear({
        sedeId: null,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.acosta.id,
        inicio: await en(13, '11:00'),
      });
      expect(enS1.sedeId).toBe(e.s1.sedeId);
      const enS2 = await crear(
        {
          pacienteId: await paciente(prueba, clinicaId),
          profesionalId: e.rojas.id,
          inicio: await en(13, '11:00'),
        },
        e.tokens.dueno,
      );
      expect(enS2).toMatchObject({ sedeId: e.s2.sedeId, sillon: { id: e.s2.sillonId } });
      await esperarCampo(intento({ sedeId: null, inicio: await en(13, '07:00') }), 'sedeId');
    });

    it('cruza de un tramo a otro con otro sillón fijo: 400 en inicio con la hora del cambio', async () => {
      const { rows } = await comoSistema<{ id: string }>(
        prueba.admin,
        clinicaId,
        `insert into app.sillon (clinica_id, sede_id, nombre) values ($1, $2, 'Sillón 2') returning id`,
        [clinicaId, e.s1.sedeId],
      );
      const sillon2 = rows[0]?.id ?? '';
      const { profesionalId } = await crearProfesionalDePrueba(prueba.admin, {
        clinicaId,
        nombre: 'Dra. Tramos',
      });
      for (const [desde, hasta, sillonId] of [
        ['08:00', '12:00', e.s1.sillonId],
        ['12:00', '16:00', sillon2],
      ] as const) {
        await crearTramoDePrueba(prueba.admin, {
          clinicaId,
          profesionalId,
          sedeId: e.s1.sedeId,
          desde,
          hasta,
          sillonId,
        });
      }
      const cruza = await esperarCampo(
        intento({ profesionalId, inicio: await en(13, '11:45') }),
        'inicio',
      );
      expect(cruza.mensaje).toMatch(/cambio de tramo de las 12:00/);
    });

    it('el contrato valida antes: paso de 15, duración, ids', async () => {
      await esperarCampo(intento({ inicio: await en(13, '10:10') }), 'inicio');
      await esperarCampo(intento({ duracionMin: 495 }), 'duracionMin');
      await esperarCampo(intento({ profesionalId: 'no-es-un-id' }), 'profesionalId');
    });
  });

  // -------------------------------------------------------------------------------------------
  // Estados y cancelación
  // -------------------------------------------------------------------------------------------

  describe('estados', () => {
    const estado = (id: string, cuerpo: object, token = e.tokens.recepcion) =>
      pedir('post', `/turnos/${id}/estado`, token, cuerpo);

    it('avanza uno o más pasos; volver atrás exige motivo y queda en el registro', async () => {
      const t = await crear({
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.acosta.id,
        inicio: await en(14, '09:00'),
      });
      const confirmado = segun(
        turnoDetalleSchema,
        (await estado(t.id, { estado: 'confirmada' }).expect(200)).body,
      );
      expect(confirmado.estado).toBe('confirmada');
      const atendido = segun(
        turnoDetalleSchema,
        (await estado(t.id, { estado: 'atendida' }).expect(200)).body,
      );
      expect(atendido.estados.map((c) => c.estadoNuevo)).toEqual([
        'agendada',
        'confirmada',
        'atendida',
      ]);
      const sinMotivo = await esperarError(
        estado(t.id, { estado: 'en sala' }),
        400,
        'datos_invalidos',
      );
      expect(errorDe(sinMotivo).detalles).toEqual([{ campo: 'motivo', mensaje: TEXTO }]);
      const corregido = segun(
        turnoDetalleSchema,
        (
          await estado(t.id, { estado: 'en sala', motivo: 'Lo marcamos antes de tiempo' }).expect(
            200,
          )
        ).body,
      );
      expect(corregido.estados.at(-1)).toMatchObject({
        estadoAnterior: 'atendida',
        estadoNuevo: 'en sala',
        motivo: 'Lo marcamos antes de tiempo',
        por: TEXTO,
      });
      // En sala o atendido no se mueve, no se marca ausente y no se cancela.
      await esperarError(
        pedir('patch', `/turnos/${t.id}`, e.tokens.recepcion, { nota: 'x' }),
        409,
        'conflicto',
      );
      const ausente = await esperarError(estado(t.id, { estado: 'ausente' }), 409, 'conflicto');
      expect(errorDe(ausente).mensaje).toMatch(/ausente/);
      await esperarError(
        pedir('post', `/turnos/${t.id}/cancelar`, e.tokens.recepcion, { motivo: 'No vino' }),
        409,
        'conflicto',
      );
    });

    it('un turno que ya terminó no cambia de profesional (409 en su campo); sí de horario', async () => {
      const pasado = await directo({ inicio: await en(-2, '11:00') });
      const r = await esperarError(
        pedir('patch', `/turnos/${pasado}`, e.tokens.recepcion, { profesionalId: e.benitez.id }),
        409,
        'conflicto',
      );
      expect(errorDe(r).mensaje).toMatch(/^Ese turno ya terminó/);
      expect(errorDe(r).detalles).toEqual([{ campo: 'profesionalId', mensaje: TEXTO }]);
      const nuevoInicio = await en(14, '15:00');
      const movido = segun(
        turnoSchema,
        (
          await pedir('patch', `/turnos/${pasado}`, e.tokens.recepcion, {
            inicio: nuevoInicio,
          }).expect(200)
        ).body,
      );
      expect(mismoInstante(movido.inicio, nuevoInicio)).toBe(true);
    });

    it('ausente antes de la hora de inicio: 409; pasada la hora, sí; después es final', async () => {
      const futuro = await crear({
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.acosta.id,
        inicio: await en(14, '10:00'),
      });
      const antes = await esperarError(estado(futuro.id, { estado: 'ausente' }), 409, 'conflicto');
      expect(errorDe(antes).mensaje).toBe(
        'Todavía no es la hora del turno: se marca ausente una vez pasada la hora de inicio.',
      );

      const pasado = await directo({ inicio: await en(-2, '10:00'), estado: 'confirmada' });
      const ausente = segun(
        turnoDetalleSchema,
        (await estado(pasado, { estado: 'ausente' }).expect(200)).body,
      );
      expect(ausente.estado).toBe('ausente');
      const final = await esperarError(
        estado(pasado, { estado: 'confirmada', motivo: 'Error' }),
        409,
        'conflicto',
      );
      expect(errorDe(final).mensaje).toMatch(/ya no cambia de estado/);
      // El mensaje es de la base, no de Postgres.
      expect(errorDe(final).mensaje).not.toMatch(/exception|violat|constraint/i);
    });

    it('cancelar: con motivo, guarda quién y cuándo, libera el hueco; final y con agenda:anular', async () => {
      const fecha = await fechaLocal(prueba, 14);
      const t = await crear({
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.benitez.id,
        inicio: await en(14, '13:00'),
      });
      const huecos = async () =>
        segun(
          disponibilidadSchema,
          (
            await pedir(
              'get',
              `/disponibilidad?fecha=${fecha}&duracionMin=30&profesionalId=${e.benitez.id}`,
              e.tokens.recepcion,
            ).expect(200)
          ).body,
        ).huecos.filter((h) => mismoInstante(h.inicio, t.inicio));
      expect(await huecos()).toEqual([]);

      await esperarError(
        pedir('post', `/turnos/${t.id}/cancelar`, e.tokens.odontologo, { motivo: 'Avisó' }),
        403,
        'sin_permiso',
      );
      const sinMotivo = await esperarError(
        pedir('post', `/turnos/${t.id}/cancelar`, e.tokens.recepcion, {}),
        400,
        'datos_invalidos',
      );
      expect(errorDe(sinMotivo).detalles).toEqual([{ campo: 'motivo', mensaje: TEXTO }]);

      const cancelado = segun(
        turnoDetalleSchema,
        (
          await pedir('post', `/turnos/${t.id}/cancelar`, e.tokens.recepcion, {
            motivo: 'Avisó por teléfono',
          }).expect(200)
        ).body,
      );
      expect(cancelado).toMatchObject({
        estado: 'cancelada',
        cancelacion: { motivo: 'Avisó por teléfono', por: TEXTO, en: TEXTO },
      });
      expect(cancelado.estados.at(-1)).toMatchObject({
        estadoAnterior: 'agendada',
        estadoNuevo: 'cancelada',
      });
      expect(await huecos()).toEqual([
        {
          profesionalId: e.benitez.id,
          sedeId: e.s1.sedeId,
          sillonId: null,
          inicio: TEXTO,
          fin: TEXTO,
        },
      ]);
      // No se borra: sigue existiendo y con incluirCancelados aparece en la agenda.
      const agenda = segun(
        agendaSchema,
        (
          await pedir(
            'get',
            `/agenda?desde=${fecha}&hasta=${fecha}&sedeId=${e.s1.sedeId}&incluirCancelados=1`,
            e.tokens.recepcion,
          ).expect(200)
        ).body,
      );
      expect(agenda.turnos.find((x) => x.id === t.id)?.estado).toBe('cancelada');
      const sinCancelados = segun(
        agendaSchema,
        (
          await pedir('get', `/agenda?desde=${fecha}&hasta=${fecha}`, e.tokens.recepcion).expect(
            200,
          )
        ).body,
      );
      expect(sinCancelados.turnos.some((x) => x.id === t.id)).toBe(false);
      // El hueco se puede volver a ocupar.
      await crear({
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.benitez.id,
        inicio: t.inicio,
      });
      // Final: no se cancela de nuevo ni cambia de estado.
      await esperarError(
        pedir('post', `/turnos/${t.id}/cancelar`, e.tokens.recepcion, { motivo: 'Otra vez' }),
        409,
        'conflicto',
      );
      await esperarError(estado(t.id, { estado: 'confirmada' }), 409, 'conflicto');
      // «cancelada» no se pide por /estado (lo rechaza el contrato).
      await esperarError(estado(t.id, { estado: 'cancelada' }), 400, 'datos_invalidos');
    });
  });

  // -------------------------------------------------------------------------------------------
  // Disponibilidad y agenda
  // -------------------------------------------------------------------------------------------

  describe('disponibilidad y agenda', () => {
    it('disponibilidad: el turno ocupa su hueco; con excluirTurnoId vuelve a estar', async () => {
      const fecha = await fechaLocal(prueba, 15);
      const t = await crear({
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.acosta.id,
        inicio: await en(15, '15:00'),
      });
      const consulta = (extra = '') =>
        pedir(
          'get',
          `/disponibilidad?fecha=${fecha}&duracionMin=30&sedeId=${e.s1.sedeId}&profesionalId=${e.acosta.id}${extra}`,
          e.tokens.recepcion,
        ).expect(200);
      const sin = segun(disponibilidadSchema, (await consulta()).body).huecos;
      const inicios = sin.map((h) => Date.parse(h.inicio));
      // 08:00 a 19:30 cada 15 minutos, menos 14:45, 15:00 y 15:15 (se pisan con 15:00–15:30).
      expect(sin).toHaveLength(47 - 3);
      expect(inicios).not.toContain(Date.parse(t.inicio));
      expect(inicios).toContain(Date.parse(t.fin));
      expect(sin.every((h) => h.profesionalId === e.acosta.id && h.sedeId === e.s1.sedeId)).toBe(
        true,
      );
      const con = segun(
        disponibilidadSchema,
        (await consulta(`&excluirTurnoId=${t.id}`)).body,
      ).huecos;
      expect(con).toHaveLength(47);
      expect(con.map((h) => Date.parse(h.inicio))).toContain(Date.parse(t.inicio));
      // Validación: duración fuera de paso.
      await esperarError(
        pedir('get', `/disponibilidad?fecha=${fecha}&duracionMin=20`, e.tokens.recepcion),
        400,
        'datos_invalidos',
      );
    });

    it('disponibilidad con sillonId: también resta los turnos de ese sillón', async () => {
      const fecha = await fechaLocal(prueba, 15);
      const deOtro = await crear({
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.benitez.id,
        sillonId: e.s1.sillonId,
        inicio: await en(15, '17:00'),
      });
      const huecos = async (extra: string) =>
        segun(
          disponibilidadSchema,
          (
            await pedir(
              'get',
              `/disponibilidad?fecha=${fecha}&duracionMin=30&sedeId=${e.s1.sedeId}&profesionalId=${e.acosta.id}${extra}`,
              e.tokens.recepcion,
            ).expect(200)
          ).body,
        ).huecos.map((h) => Date.parse(h.inicio));
      expect(await huecos('')).toContain(Date.parse(deOtro.inicio));
      const conSillon = await huecos(`&sillonId=${e.s1.sillonId}`);
      expect(conSillon).not.toContain(Date.parse(deOtro.inicio));
      expect(conSillon).toContain(Date.parse(deOtro.fin));
      // Sillón de otra sede: 400.
      await esperarError(
        pedir(
          'get',
          `/disponibilidad?fecha=${fecha}&duracionMin=30&sedeId=${e.s1.sedeId}&sillonId=${e.s2.sillonId}`,
          e.tokens.recepcion,
        ),
        400,
        'datos_invalidos',
      );
    });

    it('agenda de una semana: turnos, profesionales con sus tramos y horarios por día', async () => {
      const desde = await fechaLocal(prueba, 20);
      const hasta = await fechaLocal(prueba, 26);
      const enS1 = await crear({
        sedeId: e.s1.sedeId,
        pacienteId: await paciente(prueba, clinicaId),
        profesionalId: e.acosta.id,
        inicio: await en(21, '09:00'),
      });
      const enS2 = await crear(
        {
          sedeId: e.s2.sedeId,
          pacienteId: await paciente(prueba, clinicaId),
          profesionalId: e.rojas.id,
          inicio: await en(24, '09:00'),
        },
        e.tokens.dueno,
      );
      const semana = segun(
        agendaSchema,
        (
          await pedir(
            'get',
            `/agenda?desde=${desde}&hasta=${hasta}&sedeId=${e.s1.sedeId}`,
            e.tokens.recepcion,
          ).expect(200)
        ).body,
      );
      expect({ desde: semana.desde, hasta: semana.hasta }).toEqual({ desde, hasta });
      expect(semana.turnos.map((t) => t.id)).toEqual([enS1.id]);
      expect(semana.horarios).toHaveLength(7);
      expect(semana.horarios[0]).toEqual({
        sedeId: e.s1.sedeId,
        fecha: desde,
        horaInicio: expect.stringMatching(/^08:00/) as string,
        horaFin: expect.stringMatching(/^20:00/) as string,
        intervaloMin: 30,
      });
      const acosta = semana.profesionales.find((p) => p.id === e.acosta.id);
      expect(acosta?.tramos).toHaveLength(7);
      expect(acosta?.tramos[0]).toMatchObject({ fecha: desde, sedeId: e.s1.sedeId, sillon: null });
      expect(semana.profesionales.some((p) => p.id === e.rojas.id)).toBe(false);

      // Motivo del bloqueo solo con personal:ver; teléfono y conAlerta solo con pacientes:ver.
      await crearBloqueoDePrueba(prueba.admin, {
        clinicaId,
        profesionalId: e.acosta.id,
        desde: await en(22, '10:00'),
        hasta: await en(22, '12:00'),
        motivo: 'Licencia',
      });
      const semanaDe = async (token: string) =>
        segun(
          agendaSchema,
          (
            await pedir(
              'get',
              `/agenda?desde=${desde}&hasta=${hasta}&sedeId=${e.s1.sedeId}`,
              token,
            ).expect(200)
          ).body,
        );
      const bloqueosDe = (a: z.infer<typeof agendaSchema>) =>
        a.profesionales.find((p) => p.id === e.acosta.id)?.bloqueos.map((x) => x.motivo);
      const deRecepcion = await semanaDe(e.tokens.recepcion);
      expect(bloqueosDe(deRecepcion)).toEqual([null]);
      expect(deRecepcion.turnos[0]?.paciente.telefono).toEqual(TEXTO);
      expect(bloqueosDe(await semanaDe(e.tokens.dueno))).toEqual(['Licencia']);
      const sinPacientes = await semanaDe(e.tokens.soloAgenda);
      expect(sinPacientes.turnos[0]?.paciente).toMatchObject({ telefono: null, conAlerta: false });

      // «Todas»: la recepción de S1 ve solo S1; quien ve S1 y S2, las dos.
      const todasS1 = segun(
        agendaSchema,
        (
          await pedir('get', `/agenda?desde=${desde}&hasta=${hasta}`, e.tokens.recepcion).expect(
            200,
          )
        ).body,
      );
      expect(todasS1.turnos.map((t) => t.id)).toEqual([enS1.id]);
      const todas = segun(
        agendaSchema,
        (
          await pedir('get', `/agenda?desde=${desde}&hasta=${hasta}`, e.tokens.recepcion12).expect(
            200,
          )
        ).body,
      );
      expect(todas.turnos.map((t) => t.id)).toEqual([enS1.id, enS2.id]);
      expect(new Set(todas.horarios.map((h) => h.sedeId))).toEqual(
        new Set([e.s1.sedeId, e.s2.sedeId]),
      );
      const rojas = todas.profesionales.find((p) => p.id === e.rojas.id);
      expect(rojas?.tramos[0]?.sillon).toEqual({ id: e.s2.sillonId, nombre: 'Sillón 1' });

      // Más de 7 días o al revés: 400 en hasta.
      const ocho = await fechaLocal(prueba, 27);
      const r = await esperarError(
        pedir('get', `/agenda?desde=${desde}&hasta=${ocho}`, e.tokens.recepcion),
        400,
        'datos_invalidos',
      );
      expect(errorDe(r).detalles).toEqual([{ campo: 'hasta', mensaje: TEXTO }]);
      await esperarError(
        pedir('get', `/agenda?desde=${hasta}&hasta=${desde}`, e.tokens.recepcion),
        400,
        'datos_invalidos',
      );
    });

    it('opciones: sedes abiertas permitidas con sillones, profesionales y tratamientos activos', async () => {
      const recepcion = segun(
        opcionesAgendaSchema,
        (await pedir('get', '/agenda/opciones', e.tokens.recepcion).expect(200)).body,
      );
      expect(recepcion.sedes).toEqual([
        {
          id: e.s1.sedeId,
          nombre: 'Sede 1',
          color: null,
          // «Sillón 2» lo agrega la prueba de tramos contiguos.
          sillones: [
            { id: e.s1.sillonId, nombre: 'Sillón 1' },
            { id: TEXTO, nombre: 'Sillón 2' },
          ],
        },
      ]);
      expect(recepcion.profesionales.map((p) => p.nombre)).toEqual(
        expect.arrayContaining(['Dra. Acosta', 'Dra. Benítez', 'Dr. Rojas']),
      );
      const dueno = segun(
        opcionesAgendaSchema,
        (await pedir('get', `/agenda/opciones?sedeId=${e.s2.sedeId}`, e.tokens.dueno).expect(200))
          .body,
      );
      expect(dueno.sedes.map((s) => s.id)).toEqual([e.s2.sedeId]);
    });
  });
});
