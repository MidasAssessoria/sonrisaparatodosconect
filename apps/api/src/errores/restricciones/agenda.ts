import {
  campoDeError,
  choqueDeTurno,
  type CampoDeError,
  type ChoqueDeTurno,
  type RestriccionAgenda,
} from '@conecta/db';
import {
  turnoSchema,
  type ErrorPacienteOcupado as CuerpoPacienteOcupado,
  type Turno,
} from '@conecta/shared';
import { ErrorApi, errores } from '../error-api.js';

/**
 * Errores de la agenda (Sprint 5, migraciones 0031–0032). La base pone el nombre de la regla en
 * `constraint` y el campo del contrato en `column` (`campoDeError`); los choques traen además los
 * ids del turno que choca en `detail` (`choqueDeTurno`). Nunca se lee el mensaje para decidir.
 * El `existente` del 409 de paciente ocupado no sale del error: lo lee el servicio en la misma
 * transacción (ver agenda.service.ts); acá, sin transacción, va siempre `null`.
 *
 * Mensajes: las funciones de agenda de la base escriben sus propios mensajes en español y voseo,
 * con el dato que hace falta para corregir («Ese horario ya pasó: elegí una hora desde las 10:15.»,
 * «Sede Centro no atiende ese día.», «Ese horario ya está ocupado: Dra. Acosta atiende de 10:00 a
 * 10:30.»). Se usan SOLO cuando el error es una de las reglas de `RESTRICCIONES_AGENDA` con el
 * SQLSTATE que esa regla usa (o sea, un `RAISE` nuestro, nunca un mensaje de Postgres) y solo para
 * las reglas marcadas `mensajeDeLaBase` abajo: superposición y paciente ocupado (el contrato pide
 * ese texto), las de estado (55000, «dice por qué») y las de horario (traen el horario o la hora
 * desde la que se puede). Las demás llevan un mensaje propio.
 *
 * Códigos HTTP:
 *   42501 agenda_sin_permiso → 403 sin_permiso; sede_no_permitida → 403 sede_no_permitida, salvo en
 *         las rutas de un turno (`/turnos/:id…`), donde es 404 (ver `OpcionesAgenda.enTurno`).
 *   P0002 turno_no_encontrado → 404; paciente_no_encontrado y profesional_no_encontrado → 400 en
 *         su campo (vienen del cuerpo: el dato elegido no sirve, la ruta sí existe).
 *   22023 → 400 datos_invalidos con un detalle en el campo que dijo la base.
 *   55000 → 409 conflicto con el porqué.
 *   23P01 → 409 conflicto con el mensaje de la base (quién atiende y de qué hora a qué hora).
 *   23505 turno_paciente_ocupado → 409 `errorPacienteOcupadoSchema` (`ErrorPacienteOcupado`).
 */

export const turnoNoEncontrado = (): ErrorApi =>
  errores.noEncontrado('No encontramos ese turno. Volvé a la agenda y probá de nuevo.');

/** Detalle del 409 de paciente ocupado (contrato: `detalles: [{ campo: 'confirmarPacienteOcupado' }]`). */
const DETALLE_PACIENTE_OCUPADO = 'Confirmá para agendar igual.';

const MENSAJE_PACIENTE_OCUPADO =
  'El paciente ya tiene otro turno a esa hora. Si querés agendarlo igual, confirmalo.';

/**
 * 409 porque el paciente ya tiene otro turno que se pisa (`errorPacienteOcupadoSchema`). `existente`
 * es ese turno solo si quien pide puede operar en su sede; si no, `null` y el mensaje no nombra a
 * nadie (lo arma la base sin datos de esa sede).
 */
export class ErrorPacienteOcupado extends ErrorApi {
  override name = 'ErrorPacienteOcupado';
  readonly existente: Turno | null;

  constructor(mensaje: string, existente: Turno | null) {
    // Se valida al construirlo: si no cumple el contrato falla con 500, no con un 409 que la web
    // no reconoce.
    const valido = existente === null ? null : turnoSchema.parse(existente);
    super(409, 'conflicto', mensaje, [
      { campo: 'confirmarPacienteOcupado', mensaje: DETALLE_PACIENTE_OCUPADO },
    ]);
    this.existente = valido;
  }

  override cuerpo(): CuerpoPacienteOcupado {
    return { ...super.cuerpo(), codigo: 'conflicto', existente: this.existente };
  }
}

interface Regla {
  /** SQLSTATE con el que la base lanza esta regla. */
  codigo: '42501' | 'P0002' | '22023' | '55000' | '23P01' | '23505';
  /** Campo del contrato si la base no dijo ninguno. */
  campo?: string;
  /** Mensaje propio. Sin él se usa el de la base (ver la cabecera). */
  mensaje?: string;
  /** Texto corto para el detalle del campo (si no, el mismo mensaje). */
  detalle?: string;
}

/** Lista exhaustiva de `RESTRICCIONES_AGENDA` (si la base agrega una, esto no compila). */
const REGLAS: Record<RestriccionAgenda, Regla> = {
  agenda_sin_permiso: {
    codigo: '42501',
    mensaje:
      'Tu rol no tiene el permiso de Agenda que hace falta para esto. Pedile acceso a quien administra la clínica.',
  },
  sede_no_permitida: { codigo: '42501' },
  turno_no_encontrado: { codigo: 'P0002' },
  profesional_no_encontrado: {
    codigo: 'P0002',
    campo: 'profesionalId',
    mensaje: 'No encontramos ese profesional en esta clínica. Elegí uno de la lista.',
    detalle: 'Elegí un profesional de la lista.',
  },
  turno_duracion: {
    codigo: '22023',
    campo: 'duracionMin',
    mensaje: 'La duración va de 15 minutos a 8 horas, en pasos de 15 minutos.',
  },
  turno_inicio_paso: {
    codigo: '22023',
    campo: 'inicio',
    mensaje: 'La hora del turno va en pasos de 15 minutos (08:00, 08:15, 08:30…).',
  },
  turno_en_el_pasado: { codigo: '22023', campo: 'inicio' },
  turno_fuera_de_horario_sede: { codigo: '22023', campo: 'inicio' },
  turno_fuera_de_tramo: { codigo: '22023', campo: 'inicio' },
  turno_en_bloqueo: { codigo: '22023', campo: 'inicio' },
  turno_cruza_tramo: { codigo: '22023', campo: 'inicio' },
  turno_fuera_de_horario: { codigo: '22023', campo: 'inicio' },
  turno_sin_tramo: { codigo: '22023', campo: 'sedeId' },
  turno_sede_no_abierta: { codigo: '22023', campo: 'sedeId' },
  turno_sillon_invalido: {
    codigo: '22023',
    campo: 'sillonId',
    mensaje: 'Ese sillón no está disponible en esa sede. Elegí otro o dejalo sin sillón.',
  },
  turno_tratamiento_invalido: {
    codigo: '22023',
    campo: 'tratamientoId',
    mensaje: 'Ese tratamiento no está en el catálogo activo. Elegí otro de la lista.',
  },
  turno_paciente_inactivo: {
    codigo: '22023',
    campo: 'pacienteId',
    mensaje: 'Ese paciente está dado de baja. Reactivá su ficha antes de darle un turno.',
    detalle: 'Paciente dado de baja.',
  },
  turno_profesional_inactivo: { codigo: '22023', campo: 'profesionalId' },
  turno_nota: { codigo: '22023', campo: 'nota', mensaje: 'La nota va hasta 500 letras.' },
  turno_origen: {
    codigo: '22023',
    campo: 'origen',
    mensaje: 'El origen del turno no es válido.',
  },
  turno_cambios_invalidos: {
    codigo: '22023',
    mensaje: 'Algún cambio del turno no es válido. Revisá los datos y probá de nuevo.',
    detalle: 'Revisá este dato.',
  },
  turno_estado_invalido: {
    codigo: '22023',
    campo: 'estado',
    mensaje: 'Ese estado no existe: elegí agendada, confirmada, en sala, atendida o ausente.',
  },
  turno_motivo: {
    codigo: '22023',
    campo: 'motivo',
    mensaje: 'El motivo va de 3 a 300 letras.',
  },
  turno_retroceso_sin_motivo: {
    codigo: '22023',
    campo: 'motivo',
    mensaje: 'Para volver a un estado anterior contanos el motivo.',
    detalle: 'Contanos el motivo.',
  },
  turno_cancelacion_sin_motivo: {
    codigo: '22023',
    campo: 'motivo',
    mensaje: 'Contanos por qué se cancela el turno (3 a 300 letras).',
  },
  agenda_rango: {
    codigo: '22023',
    campo: 'hasta',
    mensaje: 'Pedí la agenda de un rango de días válido.',
  },
  turno_no_editable: { codigo: '55000' },
  turno_terminado: { codigo: '55000' },
  turno_estado_final: { codigo: '55000' },
  turno_transicion_invalida: { codigo: '55000' },
  turno_ausente_antes_de_hora: { codigo: '55000' },
  turno_profesional_superpuesto: { codigo: '23P01' },
  turno_sillon_superpuesto: { codigo: '23P01' },
  turno_paciente_ocupado: { codigo: '23505' },
};

/** Mensaje del error de Postgres en la cadena de `cause` (solo se usa en reglas nuestras). */
function mensajeDe(error: unknown): string | null {
  let actual: unknown = error;
  for (let i = 0; i < 5 && typeof actual === 'object' && actual !== null; i++) {
    const e = actual as { code?: unknown; severity?: unknown; message?: unknown };
    if (typeof e.code === 'string' && 'severity' in e) {
      return typeof e.message === 'string' && e.message.trim() !== '' ? e.message : null;
    }
    actual = (actual as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * El mensaje de la base solo si el error trae los ids del turno que choca en `detail` (lo arma
 * `app.lanzar_superposicion`, y ya contempla la sede que quien pide no ve: sin horario ni nombres).
 * Sin eso podría ser la violación de la restricción de exclusión tal cual (un camino que no pasó por
 * las funciones), con el texto de Postgres: no sale.
 */
function choque409(choque: ChoqueDeTurno, campo: string): ErrorApi {
  const mensaje =
    choque.turnoId && choque.mensaje ? choque.mensaje : 'Ese horario ya está ocupado: elegí otro.';
  return new ErrorApi(409, 'conflicto', mensaje, [{ campo, mensaje: 'Ese horario está ocupado.' }]);
}

/**
 * El 409 de paciente ocupado con su `existente` (el otro turno si quien pide ve su sede; si no,
 * null). El mensaje es el de la base (sin datos del otro turno) si el error es nuestro.
 */
export function pacienteOcupado(
  choque: ChoqueDeTurno,
  existente: Turno | null,
): ErrorPacienteOcupado {
  return new ErrorPacienteOcupado(
    choque.turnoId && choque.mensaje ? choque.mensaje : MENSAJE_PACIENTE_OCUPADO,
    choque.sedePermitida ? existente : null,
  );
}

export interface OpcionesAgenda {
  /**
   * Ruta de un turno (`/turnos/:id`, `/estado`, `/cancelar`, `PATCH`): `sede_no_permitida` es la
   * sede del turno (la sede nueva de un PATCH ya la comprobó la API antes), y responde 404 como un
   * turno que no existe. Ver la decisión en agenda.service.ts.
   */
  enTurno?: boolean;
}

/**
 * El `ErrorApi` de un error de la base de la agenda, o null si no es una de sus reglas (lo traduce
 * el filtro global).
 */
export function errorDeAgenda(error: unknown, opciones: OpcionesAgenda = {}): ErrorApi | null {
  const c: CampoDeError | null = campoDeError(error);
  // Regla de pacientes que `crear_turno` reusa: el paciente del cuerpo no es de la clínica. La ruta
  // existe; el dato elegido no sirve (400 en su campo, no el 404 de la ficha).
  if (c?.restriccion === 'paciente_no_encontrado' && c.codigoPg === 'P0002') {
    return errores.datosInvalidos(
      'No encontramos ese paciente en esta clínica. Buscalo de nuevo y elegilo de la lista.',
      [{ campo: c.campo ?? 'pacienteId', mensaje: 'Elegí un paciente de la lista.' }],
    );
  }
  if (!c?.restriccion || !Object.hasOwn(REGLAS, c.restriccion)) return null;
  const restriccion = c.restriccion as RestriccionAgenda;
  const regla = REGLAS[restriccion];
  // Una regla con otro SQLSTATE no es un RAISE de la agenda: no se usa su mensaje.
  if (c.codigoPg !== regla.codigo) return null;

  switch (restriccion) {
    case 'agenda_sin_permiso':
      return errores.sinPermiso(regla.mensaje);
    case 'sede_no_permitida':
      return opciones.enTurno ? turnoNoEncontrado() : errores.sedeNoPermitida();
    case 'turno_no_encontrado':
      return turnoNoEncontrado();
    case 'turno_profesional_superpuesto':
    case 'turno_sillon_superpuesto': {
      const choque = choqueDeTurno(error);
      if (!choque) return null;
      return choque409(
        choque,
        c.campo ?? (restriccion === 'turno_sillon_superpuesto' ? 'sillonId' : 'inicio'),
      );
    }
    case 'turno_paciente_ocupado': {
      const choque = choqueDeTurno(error);
      if (!choque) return null;
      // Sin transacción no se puede leer el otro turno: la red responde sin `existente`.
      return pacienteOcupado(choque, null);
    }
    default:
      break;
  }

  const mensaje = regla.mensaje ?? mensajeDe(error);
  if (!mensaje) return null;
  if (regla.codigo === '55000') {
    // turno_terminado dice qué dato no se puede cambiar (column = la clave del cambio).
    return restriccion === 'turno_terminado' && c.campo
      ? new ErrorApi(409, 'conflicto', mensaje, [{ campo: c.campo, mensaje }])
      : errores.conflicto(mensaje);
  }
  const campo = c.campo ?? regla.campo;
  return campo
    ? errores.datosInvalidos(mensaje, [{ campo, mensaje: regla.detalle ?? mensaje }])
    : errores.datosInvalidos(mensaje);
}

/**
 * Para el traductor global (red): recibe el error de Postgres tal cual. Ahí no se sabe si la sede
 * es la de un turno, así que `sede_no_permitida` sale como 403; las rutas de agenda traducen antes
 * con `errorDeAgenda` y su contexto.
 */
export const MENSAJES_AGENDA_GLOBAL: Record<string, (pg: unknown) => ErrorApi> = Object.fromEntries(
  Object.keys(REGLAS).map((restriccion) => [
    restriccion,
    (pg: unknown) =>
      errorDeAgenda(pg) ??
      errores.conflicto(
        'No pudimos guardar el cambio en la agenda. Recargá la agenda y probá de nuevo.',
      ),
  ]),
);
