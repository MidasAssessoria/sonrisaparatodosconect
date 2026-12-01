import { z } from 'zod';

import { errorApiSchema, fechaHoraSchema, horaSchema, idSchema } from './comun.js';
import { alertaMedicaSchema } from './pacientes.js';

/*
 * Agenda y turnos (Sprint 5). Módulo de permisos: `agenda`, siempre POR SEDE: toda ruta comprueba
 * que quien pide puede operar en la sede. Una sede que el pedido nombra (`sedeId` en la consulta o
 * el cuerpo) y no le corresponde: 403 `sede_no_permitida`. Un turno de una sede que no le
 * corresponde (`/turnos/:id…`): 404, igual que uno que no existe, para no confirmar que existe.
 * «Todas» (sin `sedeId`) significa las sedes que el usuario puede ver.
 *
 * Reglas (doc 01, doc 08, docs/plan.md Sprint 5; decisiones por defecto mientras el cliente no
 * responda P7, docs/plan.md §7):
 *   - Un turno pertenece a una sede, un paciente y un profesional; el sillón es opcional (si el
 *     tramo del profesional ese día tiene sillón fijo, se usa ese).
 *   - SIN SUPERPOSICIÓN: ni el mismo profesional ni el mismo sillón pueden tener dos turnos que se
 *     pisen (`inicio < fin_otro y fin > inicio_otro`); los turnos pegados sí. Los cancelados y
 *     ausentes no ocupan lugar. Lo garantiza la base (restricción de exclusión), también con
 *     pedidos simultáneos: de 50 pedidos al mismo hueco queda exactamente uno. El 409 dice quién
 *     atiende y de qué hora a qué hora («Ese horario ya está ocupado: Dra. Acosta atiende de 10:00
 *     a 10:30»). Si el turno que choca es de una sede que quien pide no puede ver, el mensaje
 *     no da horario ni nombres («… ya tiene un turno a esa hora en otra sede»). No hay sobreturnos (P7).
 *   - HORARIO: el turno entero tiene que caber en el horario de la sede ese día Y en un tramo de
 *     disponibilidad del profesional en esa sede ese día, sin tocar un bloqueo del profesional. La
 *     sede tiene que estar `abierta` (una `proxima` o `cerrada` no recibe turnos). Fechas y horas
 *     en la zona de la clínica (`America/Asuncion`); la API guarda y responde en UTC.
 *   - La hora de inicio va en pasos de 15 minutos; la duración también (15 a 480). Al elegir el
 *     tratamiento se propone su duración (redondeada hacia arriba a 15).
 *   - No se crean turnos en el pasado: el inicio puede ser, como mucho, el comienzo del tramo de
 *     15 minutos en curso (para anotar a quien llegó sin turno).
 *   - Si el PACIENTE ya tiene otro turno que se pisa (con otro profesional), la API responde 409
 *     `conflicto` con `detalles: [{ campo: 'confirmarPacienteOcupado' }]` y el turno existente en
 *     `existente`; para guardar igual se manda `confirmarPacienteOcupado: true`. Es un aviso, no
 *     un bloqueo. Riesgo aceptado (revisión de seguridad del Sprint 5): aun sin ver la otra sede,
 *     el aviso revela que el paciente tiene un turno a esa hora en otra sede de la misma clínica
 *     (sin datos del turno); cada aviso de otra sede queda en auditoría.
 *   - «Todas» al crear: si no viene `sedeId`, la sede sale del tramo del profesional que contiene
 *     el horario (doc 08 regla 2); si no atiende en ninguna sede a esa hora, 400.
 *   - ESTADOS: agendada → confirmada → en sala → atendida. Se puede avanzar uno o más pasos. Volver
 *     a un estado anterior (corregir un error) exige `motivo` y queda en el registro de estados.
 *     `ausente` solo desde agendada o confirmada y una vez pasada la hora de inicio. `cancelada`
 *     solo desde agendada o confirmada, con motivo (`agenda:anular`): no se borra y libera el
 *     hueco. Cancelada y ausente son finales. Cada cambio guarda quién y cuándo
 *     (`turno_estado_log`, inmutable).
 *   - Mover o editar (`PATCH`) solo mientras está agendada o confirmada, con las mismas reglas.
 *     Mover un turno confirmado lo deja confirmado.
 *   - Alerta médica: al abrir un turno se ven las alertas del paciente (manuales activas y las
 *     derivadas de la anamnesis), con el mismo criterio que la ficha: el texto con
 *     `pacientes:ver`, el detalle libre solo con `ficha_clinica:ver`. En la grilla basta
 *     `conAlerta`.
 */

export const ESTADOS_TURNO = [
  'agendada',
  'confirmada',
  'en sala',
  'atendida',
  'cancelada',
  'ausente',
] as const;
export type EstadoTurno = (typeof ESTADOS_TURNO)[number];

/** Estados que ocupan el hueco. */
export const ESTADOS_TURNO_ACTIVOS = ['agendada', 'confirmada', 'en sala', 'atendida'] as const;

export const ORIGENES_TURNO = ['recepcion', 'online', 'whatsapp'] as const;
export type OrigenTurno = (typeof ORIGENES_TURNO)[number];

/** Fecha del calendario en la zona de la clínica, «2026-12-01». */
export const fechaAgendaSchema = z.iso.date();

const pasoDe15 = (m: number) => m % 15 === 0;

export const duracionTurnoSchema = z
  .number()
  .int()
  .min(15, 'Un turno dura al menos 15 minutos.')
  .max(480, 'Un turno dura como mucho 8 horas.')
  .refine(pasoDe15, 'La duración va en pasos de 15 minutos.');

export const turnoSchema = z.object({
  id: idSchema,
  sedeId: idSchema,
  paciente: z.object({
    id: idSchema,
    nombre: z.string(),
    telefono: z.string().nullable(),
    /** Alguna alerta manual activa o médica vigente (Sprint 4). */
    conAlerta: z.boolean(),
  }),
  profesional: z.object({ id: idSchema, nombre: z.string(), color: z.string() }),
  sillon: z.object({ id: idSchema, nombre: z.string() }).nullable(),
  tratamiento: z.object({ id: idSchema, nombre: z.string() }).nullable(),
  inicio: fechaHoraSchema,
  fin: fechaHoraSchema,
  duracionMin: z.number().int(),
  estado: z.enum(ESTADOS_TURNO),
  origen: z.enum(ORIGENES_TURNO),
  nota: z.string().nullable(),
  cancelacion: z
    .object({ motivo: z.string(), por: z.string().nullable(), en: fechaHoraSchema })
    .nullable(),
  creadoPor: z.string().nullable(),
  creadoEn: fechaHoraSchema,
});
export type Turno = z.infer<typeof turnoSchema>;

export const cambioEstadoSchema = z.object({
  estadoAnterior: z.enum(ESTADOS_TURNO).nullable(),
  estadoNuevo: z.enum(ESTADOS_TURNO),
  por: z.string().nullable(),
  en: fechaHoraSchema,
  motivo: z.string().nullable(),
});
export type CambioEstado = z.infer<typeof cambioEstadoSchema>;

/**
 * `GET /api/v1/turnos/:id` — `agenda:ver`. El turno, su registro de estados y las alertas del
 * paciente (vacías si quien pide no tiene `pacientes:ver`).
 */
export const turnoDetalleSchema = turnoSchema.extend({
  estados: z.array(cambioEstadoSchema),
  alertas: z.array(
    z.object({
      origen: z.enum(['manual', 'anamnesis']),
      texto: z.string(),
      tipo: alertaMedicaSchema.shape.tipo,
      detalle: z.string().nullable(),
    }),
  ),
});
export type TurnoDetalle = z.infer<typeof turnoDetalleSchema>;

/**
 * `GET /api/v1/agenda?desde=AAAA-MM-DD&hasta=AAAA-MM-DD[&sedeId=…][&incluirCancelados=1]` —
 * `agenda:ver`. Hasta 7 días (`hasta` incluido). Sin `sedeId`: todas las sedes que el usuario
 * puede ver. Trae lo necesario para dibujar la grilla: los turnos, los profesionales con sus
 * tramos de esos días, sus bloqueos y el horario de cada sede por día. Por defecto sin los
 * cancelados (los ausentes sí aparecen).
 */
export const consultaAgendaSchema = z
  .object({
    desde: fechaAgendaSchema,
    hasta: fechaAgendaSchema,
    sedeId: idSchema.optional(),
    incluirCancelados: z
      .enum(['0', '1'])
      .transform((v) => v === '1')
      .optional(),
  })
  .refine((c) => c.desde <= c.hasta, {
    message: 'La fecha de fin tiene que ser igual o posterior a la de inicio.',
    path: ['hasta'],
  })
  .refine((c) => (Date.parse(c.hasta) - Date.parse(c.desde)) / 86_400_000 <= 6, {
    message: 'La agenda se pide de a una semana como máximo.',
    path: ['hasta'],
  });
export type ConsultaAgenda = z.infer<typeof consultaAgendaSchema>;

export const tramoDelDiaSchema = z.object({
  fecha: fechaAgendaSchema,
  sedeId: idSchema,
  horaInicio: horaSchema,
  horaFin: horaSchema,
  /** Sillón fijo del tramo, con su nombre para la cabecera de la columna. */
  sillon: z.object({ id: idSchema, nombre: z.string() }).nullable(),
});

export const agendaSchema = z.object({
  desde: fechaAgendaSchema,
  hasta: fechaAgendaSchema,
  /** Horario de cada sede consultada, por día (vacío si ese día no abre). */
  horarios: z.array(
    z.object({
      sedeId: idSchema,
      fecha: fechaAgendaSchema,
      horaInicio: horaSchema,
      horaFin: horaSchema,
      intervaloMin: z.number().int(),
    }),
  ),
  /** Profesionales activos que atienden en alguna sede consultada en el rango (una columna cada uno). */
  profesionales: z.array(
    z.object({
      id: idSchema,
      nombre: z.string(),
      color: z.string(),
      especialidad: z.string().nullable(),
      tramos: z.array(tramoDelDiaSchema),
      bloqueos: z.array(
        z.object({
          desde: fechaHoraSchema,
          hasta: fechaHoraSchema,
          /** Solo con `personal:ver` (puede ser una licencia médica); para los demás, null. */
          motivo: z.string().nullable(),
        }),
      ),
    }),
  ),
  turnos: z.array(turnoSchema),
});
export type Agenda = z.infer<typeof agendaSchema>;

/**
 * `GET /api/v1/agenda/opciones[?sedeId=…]` — `agenda:ver`. Lo que el formulario de turno necesita
 * elegir, sin exigir `personal:ver` ni `configuracion:ver` (recepción no los tiene): sedes
 * permitidas abiertas con sus sillones activos, profesionales activos y tratamientos activos.
 */
export const consultaOpcionesAgendaSchema = z.object({ sedeId: idSchema.optional() });
export type ConsultaOpcionesAgenda = z.infer<typeof consultaOpcionesAgendaSchema>;

export const opcionesAgendaSchema = z.object({
  sedes: z.array(
    z.object({
      id: idSchema,
      nombre: z.string(),
      color: z.string().nullable(),
      sillones: z.array(z.object({ id: idSchema, nombre: z.string() })),
    }),
  ),
  profesionales: z.array(
    z.object({
      id: idSchema,
      nombre: z.string(),
      color: z.string(),
      especialidad: z.string().nullable(),
    }),
  ),
  tratamientos: z.array(
    z.object({ id: idSchema, nombre: z.string(), duracionMin: z.number().int() }),
  ),
});
export type OpcionesAgenda = z.infer<typeof opcionesAgendaSchema>;

/**
 * `GET /api/v1/disponibilidad?fecha=AAAA-MM-DD&duracionMin=30[&sedeId=…][&profesionalId=…]` —
 * `agenda:ver`. Huecos libres de ese día cada 15 minutos: horario de la sede ∩ tramo del
 * profesional ∩ sin bloqueos ∩ sin turnos del profesional ni del sillón del tramo, y no en el
 * pasado. La misma regla que valida `POST /turnos` (y la que usará la reserva online, Sprint 15).
 */
export const consultaDisponibilidadSchema = z.object({
  fecha: fechaAgendaSchema,
  duracionMin: z.coerce.number().pipe(duracionTurnoSchema),
  sedeId: idSchema.optional(),
  profesionalId: idSchema.optional(),
  /** Al mover un turno: no cuenta ese turno como ocupado (ni para su profesional ni su sillón). */
  excluirTurnoId: idSchema.optional(),
  /** Sillón elegido a mano: también resta sus turnos (sin él, el sillón fijo de cada tramo). */
  sillonId: idSchema.optional(),
});
export type ConsultaDisponibilidad = z.infer<typeof consultaDisponibilidadSchema>;

export const disponibilidadSchema = z.object({
  huecos: z.array(
    z.object({
      profesionalId: idSchema,
      sedeId: idSchema,
      sillonId: idSchema.nullable(),
      inicio: fechaHoraSchema,
      fin: fechaHoraSchema,
    }),
  ),
});
export type Disponibilidad = z.infer<typeof disponibilidadSchema>;

const inicioTurnoSchema = fechaHoraSchema.refine((v) => {
  const d = new Date(v);
  return d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0 && d.getUTCMinutes() % 15 === 0;
}, 'La hora va en pasos de 15 minutos.');

/**
 * `POST /api/v1/turnos` — `agenda:crear`. Responde 201 con el `Turno`. Errores: 409 `conflicto`
 * por superposición (con el mensaje de quién atiende) o por paciente ocupado (ver arriba); 400
 * `datos_invalidos` con `detalles` por campo (`inicio` fuera de horario, en el pasado o en un
 * bloqueo; `sedeId` sin abrir o sin tramo; `sillonId` de otra sede o inactivo; `pacienteId`
 * inactivo; `profesionalId` inactivo).
 */
export const crearTurnoSchema = z.object({
  /** Sin sede («Todas»): sale del tramo del profesional a esa hora. */
  sedeId: idSchema.nullable().default(null),
  pacienteId: idSchema,
  profesionalId: idSchema,
  tratamientoId: idSchema.nullable().default(null),
  /** Sin sillón: el fijo del tramo del profesional, si lo hay. */
  sillonId: idSchema.nullable().default(null),
  inicio: inicioTurnoSchema,
  duracionMin: duracionTurnoSchema,
  nota: z.string().trim().max(500).nullable().default(null),
  confirmarPacienteOcupado: z.boolean().default(false),
});
export type CrearTurno = z.infer<typeof crearTurnoSchema>;

/**
 * `PATCH /api/v1/turnos/:id` — `agenda:editar`. Mover o corregir un turno agendado o confirmado
 * (409 `conflicto` en otro estado). Mismas validaciones que al crear, incluido el paciente activo.
 * Un turno que ya terminó no cambia de sede, profesional ni duración. `null` borra tratamiento y
 * nota; para el sillón, ver abajo. Responde el `Turno`.
 */
export const editarTurnoSchema = z.object({
  sedeId: idSchema.optional(),
  profesionalId: idSchema.optional(),
  tratamientoId: idSchema.nullable().optional(),
  /**
   * Como al crear: `null` = el sillón fijo del tramo nuevo (o ninguno si el tramo no tiene). Sin
   * la clave: si cambia profesional, horario o sede y el sillón era el fijo del tramo viejo, pasa
   * al fijo del tramo nuevo; si fue elegido a mano, se conserva.
   */
  sillonId: idSchema.nullable().optional(),
  inicio: inicioTurnoSchema.optional(),
  duracionMin: duracionTurnoSchema.optional(),
  nota: z.string().trim().max(500).nullable().optional(),
  confirmarPacienteOcupado: z.boolean().default(false),
});
export type EditarTurno = z.infer<typeof editarTurnoSchema>;

/**
 * `POST /api/v1/turnos/:id/estado` — `agenda:editar`. Avanzar (sin motivo) o volver atrás (con
 * motivo) entre agendada, confirmada, en sala y atendida; o marcar `ausente` (desde agendada o
 * confirmada, pasada la hora de inicio). Para cancelar está `POST /turnos/:id/cancelar`. Un cambio
 * no permitido: 409 `conflicto` que dice por qué. Responde el `TurnoDetalle`.
 */
export const cambiarEstadoTurnoSchema = z.object({
  estado: z.enum(['agendada', 'confirmada', 'en sala', 'atendida', 'ausente']),
  motivo: z.string().trim().min(3).max(300).nullable().default(null),
});
export type CambiarEstadoTurno = z.infer<typeof cambiarEstadoTurnoSchema>;

/**
 * `POST /api/v1/turnos/:id/cancelar` — `agenda:anular`. Solo agendada o confirmada. Responde el
 * `TurnoDetalle`.
 */
export const cancelarTurnoSchema = z.object({
  motivo: z.string().trim().min(3, 'Contanos por qué se cancela el turno.').max(300),
});
export type CancelarTurno = z.infer<typeof cancelarTurnoSchema>;

/**
 * Cuerpo del 409 por paciente ocupado (`detalles: [{ campo: 'confirmarPacienteOcupado' }]`).
 * `existente` es el otro turno del paciente que se pisa; llega `null` si quien pide no puede ver
 * la sede de ese turno (solo el mensaje, sin datos de otra sede).
 */
export const errorPacienteOcupadoSchema = errorApiSchema.extend({
  codigo: z.literal('conflicto'),
  existente: turnoSchema.nullable(),
});
export type ErrorPacienteOcupado = z.infer<typeof errorPacienteOcupadoSchema>;
