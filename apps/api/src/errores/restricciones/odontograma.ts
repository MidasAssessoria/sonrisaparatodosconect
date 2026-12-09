import {
  campoDeError,
  type CampoDeError,
  type ConflictoOdontograma,
  type RestriccionOdontograma,
} from '@conecta/db';
import {
  hallazgosDienteSchema,
  type errorConflictoOdontogramaSchema,
  type HallazgosDiente,
} from '@conecta/shared';
import type { z } from 'zod';
import { ErrorApi, errores } from '../error-api.js';
import { pacienteNoEncontrado } from './anamnesis.js';

/**
 * Errores del odontograma (Sprint 6, migraciones 0033–0034). La base pone el nombre de la regla en
 * `constraint` y el campo del contrato en `column` (`fdi`, `agregar.<i>.claseBlack`, `cerrar.<i>`,
 * `estado`, `fecha`, `motivo`…): se lee con `campoDeError`, nunca del mensaje para decidir.
 *
 * Mensajes: las funciones del odontograma escriben sus propios mensajes en español y voseo, sin
 * datos del paciente ni textos clínicos («La fecha no puede ser futura: elegí hoy o un día
 * anterior.», «Otra persona ya quitó esa marca del diente 16: revisá cómo quedó y volvé a
 * marcar.»; el de `hallazgo_clase_black` es el de `motivoClaseInvalida`). Se usan SOLO cuando el
 * error es una regla de `RESTRICCIONES_ODONTOGRAMA` con el SQLSTATE que esa regla usa (o sea, un
 * `RAISE` nuestro, nunca un texto de Postgres) y la regla no tiene mensaje propio abajo.
 *
 * Códigos HTTP:
 *   42501 ficha_clinica_sin_permiso → 403 sin_permiso.
 *   P0002 paciente_no_encontrado, hallazgo_no_encontrado, historial_no_encontrado → 404: el id
 *         viene de la ruta (otra clínica o inexistente: para quien pide, no existe).
 *   22023 validaciones (`odontograma_*`, `hallazgo_*`, `historial_*`) → 400 datos_invalidos con un
 *         detalle en el campo que dijo la base.
 *   40001 odontograma_conflicto → 409 conflicto con `actual` (lo arma el servicio en la misma
 *         transacción, `ErrorConflictoOdontograma`); acá, sin transacción, sale sin `actual`.
 *   55000 historial_ya_anulado (y hallazgo_cerrado, hallazgo_inmutable, historial_inmutable, que
 *         solo saltan escribiendo directo en las tablas) → 409 conflicto.
 */

type CuerpoConflictoOdontograma = z.infer<typeof errorConflictoOdontogramaSchema>;

const MENSAJE_SIN_PERMISO =
  'Para esto tu rol tiene que poder ver la ficha clínica y además marcar, cargar o anular en ella. Pedíselo a un odontólogo o pedile acceso a quien administra la clínica.';

const MENSAJE_CONFLICTO =
  'Otra persona cambió este diente en el medio: revisá cómo quedó y volvé a marcar.';

export const hallazgoNoEncontrado = (): ErrorApi =>
  errores.noEncontrado(
    'No encontramos esa marca del odontograma. Volvé a abrir el odontograma del paciente.',
  );

export const entradaNoEncontrada = (): ErrorApi =>
  errores.noEncontrado(
    'No encontramos esa entrada del historial. Volvé a abrir el historial del diente.',
  );

export const dienteNoEncontrado = (): ErrorApi =>
  errores.noEncontrado(
    'Ese diente no existe (número FDI). Volvé al odontograma y elegí un diente.',
  );

/**
 * 409 de un cambio que choca con lo guardado en el medio (`errorConflictoOdontogramaSchema`), con
 * los hallazgos vigentes del diente en `actual` para que la pantalla se ponga al día.
 */
export class ErrorConflictoOdontograma extends ErrorApi {
  override name = 'ErrorConflictoOdontograma';
  readonly actual: HallazgosDiente;

  constructor(conflicto: ConflictoOdontograma, actual: HallazgosDiente) {
    // Se valida al construirlo: si no cumple el contrato falla con 500, no con un 409 que la web no
    // reconoce.
    const valido = hallazgosDienteSchema.parse(actual);
    super(
      409,
      'conflicto',
      conflicto.mensaje.trim() !== '' ? conflicto.mensaje : MENSAJE_CONFLICTO,
      conflicto.campo
        ? [{ campo: conflicto.campo, mensaje: 'Otra persona lo cambió en el medio.' }]
        : undefined,
    );
    this.actual = valido;
  }

  override cuerpo(): CuerpoConflictoOdontograma {
    return { ...super.cuerpo(), codigo: 'conflicto', actual: this.actual };
  }
}

interface Regla {
  /** SQLSTATE con el que la base lanza esta regla. */
  codigo: '42501' | 'P0002' | '22023' | '40001' | '55000';
  /** Campo del contrato si la base no dijo ninguno. */
  campo?: string;
  /** Mensaje propio. Sin él se usa el de la base (ver la cabecera). */
  mensaje?: string;
}

/** Lista exhaustiva de `RESTRICCIONES_ODONTOGRAMA` (si la base agrega una, esto no compila). */
const REGLAS: Record<RestriccionOdontograma, Regla> = {
  ficha_clinica_sin_permiso: { codigo: '42501', mensaje: MENSAJE_SIN_PERMISO },
  hallazgo_no_encontrado: { codigo: 'P0002' },
  historial_no_encontrado: { codigo: 'P0002' },
  odontograma_fdi_invalido: { codigo: '22023', campo: 'fdi' },
  odontograma_paciente_inactivo: { codigo: '22023', campo: 'pacienteId' },
  odontograma_turno_invalido: { codigo: '22023', campo: 'turnoId' },
  odontograma_cambio_vacio: { codigo: '22023', campo: 'agregar' },
  odontograma_cambio_invalido: { codigo: '22023', campo: 'agregar' },
  hallazgo_invalido: { codigo: '22023', campo: 'agregar' },
  hallazgo_tipo: { codigo: '22023', campo: 'agregar' },
  hallazgo_cara: { codigo: '22023', campo: 'agregar' },
  hallazgo_clase_black: { codigo: '22023', campo: 'agregar' },
  hallazgo_grado_movilidad: { codigo: '22023', campo: 'agregar' },
  hallazgo_estado: { codigo: '22023', campo: 'estado' },
  hallazgo_nota: { codigo: '22023', campo: 'agregar' },
  hallazgo_repetido: { codigo: '22023', campo: 'agregar' },
  hallazgo_ausente_incompatible: { codigo: '22023', campo: 'agregar' },
  hallazgo_extraccion_incompatible: { codigo: '22023', campo: 'agregar' },
  hallazgo_reabre: { codigo: '22023', campo: 'agregar' },
  hallazgo_sin_estado: { codigo: '22023', campo: 'estado' },
  odontograma_conflicto: { codigo: '40001' },
  hallazgo_cerrado: {
    codigo: '55000',
    mensaje:
      'Esa marca ya se quitó del odontograma y no se cambia. Volvé a abrir el odontograma del paciente.',
  },
  hallazgo_inmutable: {
    codigo: '55000',
    mensaje:
      'Una marca del odontograma no se edita: quitala y marcá la nueva. Volvé a abrir el odontograma del paciente.',
  },
  historial_vacio: { codigo: '22023', campo: 'diagnostico' },
  historial_diagnostico: { codigo: '22023', campo: 'diagnostico' },
  historial_tratamiento: { codigo: '22023', campo: 'tratamiento' },
  historial_nota: { codigo: '22023', campo: 'nota' },
  historial_fecha_futura: { codigo: '22023', campo: 'fecha' },
  historial_fecha_invalida: { codigo: '22023', campo: 'fecha' },
  historial_profesional_invalido: { codigo: '22023', campo: 'profesionalId' },
  historial_turno_invalido: { codigo: '22023', campo: 'turnoId' },
  historial_motivo: { codigo: '22023', campo: 'motivo' },
  historial_ya_anulado: {
    codigo: '55000',
    mensaje: 'Esa entrada del historial ya está anulada. Volvé a abrir el historial del diente.',
  },
  historial_inmutable: {
    codigo: '55000',
    mensaje: 'Una entrada del historial no se edita: anulala con un motivo y cargá una nueva.',
  },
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

/** Mensaje genérico de una validación si la base no trajo uno. */
const MENSAJE_VALIDACION = 'Hay un dato para revisar. Corregilo y probá de nuevo.';

function traducirRegla(
  restriccion: RestriccionOdontograma,
  c: CampoDeError,
  error: unknown,
): ErrorApi {
  const regla = REGLAS[restriccion];
  const mensaje = regla.mensaje ?? mensajeDe(error) ?? MENSAJE_VALIDACION;
  switch (regla.codigo) {
    case '42501':
      return errores.sinPermiso(mensaje);
    case 'P0002':
      return restriccion === 'historial_no_encontrado'
        ? entradaNoEncontrada()
        : hallazgoNoEncontrado();
    case '22023': {
      const campo = c.campo ?? regla.campo;
      return campo
        ? errores.datosInvalidos(mensaje, [{ campo, mensaje }])
        : errores.datosInvalidos(mensaje);
    }
    case '40001': {
      const campo = c.campo;
      return new ErrorApi(
        409,
        'conflicto',
        mensajeDe(error) ?? MENSAJE_CONFLICTO,
        campo ? [{ campo, mensaje: 'Otra persona lo cambió en el medio.' }] : undefined,
      );
    }
    case '55000':
      return errores.conflicto(mensaje);
  }
}

/**
 * El `ErrorApi` de un error de la base en las rutas del odontograma, o null si no es una de sus
 * reglas (lo traduce el filtro global).
 */
export function errorDeOdontograma(error: unknown): ErrorApi | null {
  const c = campoDeError(error);
  if (!c?.restriccion) return null;
  // Regla de pacientes que reusan las funciones del odontograma: el paciente es el de la ruta.
  if (c.restriccion === 'paciente_no_encontrado' && c.codigoPg === 'P0002') {
    return pacienteNoEncontrado();
  }
  if (!Object.hasOwn(REGLAS, c.restriccion)) return null;
  const restriccion = c.restriccion as RestriccionOdontograma;
  // Una regla con otro SQLSTATE no es un RAISE del odontograma: no se usa su mensaje.
  if (c.codigoPg !== REGLAS[restriccion].codigo) return null;
  return traducirRegla(restriccion, c, error);
}

/**
 * Para el traductor global (red): recibe el error de Postgres tal cual. Sin
 * `ficha_clinica_sin_permiso`, que ya traduce pacientes (mismo estado y código).
 */
export const MENSAJES_ODONTOGRAMA_GLOBAL: Record<string, (pg: unknown) => ErrorApi> =
  Object.fromEntries(
    (Object.keys(REGLAS) as RestriccionOdontograma[])
      .filter((r) => r !== 'ficha_clinica_sin_permiso')
      .map((restriccion) => [
        restriccion,
        (pg: unknown) => {
          const c = campoDeError(pg);
          if (c?.codigoPg !== REGLAS[restriccion].codigo) {
            // No es un RAISE nuestro: respuesta genérica, sin el texto de Postgres.
            return REGLAS[restriccion].codigo === '22023'
              ? errores.datosInvalidos(MENSAJE_VALIDACION)
              : errores.conflicto(
                  'Ese registro ya no está en un estado que permita este cambio. Recargá la página y revisalo.',
                );
          }
          return traducirRegla(restriccion, c, pg);
        },
      ]),
  );
