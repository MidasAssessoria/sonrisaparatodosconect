/**
 * Odontograma (Sprint 6, contrato/odontograma.ts): hallazgos vigentes, cambios atómicos por diente,
 * estado de tratamiento, historial por diente y diagnósticos sugeridos. Todo corre en `enContexto`
 * (RLS por clínica, READ COMMITTED) sobre las funciones de `@conecta/db`, que son SECURITY DEFINER,
 * exigen el permiso en la base (`ficha_clinica:ver` además del de escritura), validan cada regla
 * del odontograma (clase de Black, «ausente», extracción, vigencias) y bloquean el diente para que
 * dos cambios simultáneos se hagan de a uno. La API agrega el guard por módulo + acción
 * (`@Permiso`), la comprobación de `ficha_clinica:ver` en las escrituras antes de abrir la
 * transacción, la validación con los esquemas del contrato, el `ver` en la auditoría y la traducción
 * de errores por nombre de regla (`errorDeOdontograma`).
 *
 * CONFLICTO (409 con `actual`): el cambio de un toque y el cambio de estado corren en un SAVEPOINT
 * (`intentarCambioOdontograma` / `intentarCambioEstadoHallazgo`). Si chocan con lo que otra persona
 * guardó en el medio, se deshace solo el intento, se leen los vigentes del diente en la misma
 * transacción y el 409 se DEVUELVE en vez de lanzarse: la transacción se confirma (no escribió nada)
 * y recién después del COMMIT se responde. Los demás errores revierten todo, como siempre.
 *
 * AUDITORÍA (decisión, mismo criterio de los sprints 3 a 5: lo que trae datos clínicos de un
 * paciente se audita como `ver`; las listas y catálogos sin datos clínicos, no):
 *   - `GET /pacientes/:id/odontograma` (los hallazgos del paciente) → `ver` sobre `hallazgo_dental`.
 *   - `GET /pacientes/:id/dientes/:fdi/historial` (diagnósticos, tratamientos y notas del diente)
 *     → `ver` sobre `historial_diente`. Es ficha clínica igual que la anamnesis.
 *   Los dos van sin `entidadId` (es un conjunto de filas, no una) y con `{ medio, pacienteId }` (y
 *   `fdi` en el historial) en `detalle`, como el `ver` del turno: así se responde «quién abrió el
 *   odontograma de este paciente». La entidad es la tabla clínica, así el evento queda en el módulo
 *   `ficha_clinica` y solo lo ve en la auditoría quien puede ver la ficha clínica.
 *   - No se audita `ver`: los diagnósticos sugeridos (catálogo, sin datos de pacientes), la respuesta
 *     de un cambio o de un cambio de estado (lo que se acaba de escribir, ya auditado por el trigger
 *     de `hallazgo_dental`), el `actual` de un 409 (el mismo diente que se estaba marcando) ni la
 *     entrada que responden el alta y la anulación del historial (auditadas por su trigger).
 *
 * Registro: nada. Ni hallazgos, ni diagnósticos, ni notas, ni mensajes de la base.
 */
import { Injectable } from '@nestjs/common';
import {
  agregarEntradaHistorial,
  anularEntradaHistorial,
  diagnosticos,
  historialDiente,
  intentarCambioEstadoHallazgo,
  intentarCambioOdontograma,
  obtenerOdontograma,
  registrarEvento,
} from '@conecta/db';
import {
  diagnosticosSchema,
  entradaHistorialDienteSchema,
  hallazgoSchema,
  historialDienteSchema,
  odontogramaSchema,
  resultadoCambioOdontogramaSchema,
  type CambioOdontograma,
  type CrearEntradaHistorial,
  type Diagnosticos,
  type EntradaHistorialDiente,
  type EstadoHallazgo,
  type Hallazgo,
  type HistorialDiente,
  type Odontograma,
  type ResultadoCambioOdontograma,
} from '@conecta/shared';
import { ServicioBd } from '../base/servicio-bd.js';
import { tienePermiso, type ContextoPedido } from '../contexto/contexto-pedido.js';
import { ErrorApi, errores } from '../errores/error-api.js';
import {
  errorDeOdontograma,
  ErrorConflictoOdontograma,
} from '../errores/restricciones/odontograma.js';

/** Traduce un error de la base de estas rutas; si no es uno de los suyos, sigue igual. */
function traducido(error: unknown): unknown {
  if (error instanceof ErrorApi) return error;
  return errorDeOdontograma(error) ?? error;
}

/**
 * Las escrituras exigen además `ficha_clinica:ver` (la base también lo exige y la respuesta trae
 * hallazgos o entradas del historial): 403 antes de abrir la transacción.
 */
function exigirVer(ctx: ContextoPedido): void {
  if (!tienePermiso(ctx, 'ficha_clinica', 'ver')) {
    throw errores.sinPermiso(
      'Para cambiar la ficha clínica tu rol tiene que poder verla. Pedile acceso a quien administra la clínica.',
    );
  }
}

/** Resultado de una escritura con SAVEPOINT: lo guardado o el 409 que se responde tras el COMMIT. */
type Intento<T> = { ok: T } | { conflicto: ErrorConflictoOdontograma };

function resolver<T>(intento: Intento<T>): T {
  if ('conflicto' in intento) throw intento.conflicto;
  return intento.ok;
}

@Injectable()
export class OdontogramaService {
  constructor(private readonly bd: ServicioBd) {}

  /** Hallazgos vigentes y dentición sugerida; queda `ver` en la auditoría. */
  async obtener(ctx: ContextoPedido, pacienteId: string): Promise<Odontograma> {
    try {
      return await this.bd.enContexto(ctx, async (tx) => {
        const odontograma = odontogramaSchema.parse(await obtenerOdontograma(tx, pacienteId));
        await registrarEvento(tx, {
          accion: 'ver',
          entidad: 'hallazgo_dental',
          detalle: { medio: 'odontograma', pacienteId },
        });
        return odontograma;
      });
    } catch (error) {
      throw traducido(error);
    }
  }

  /** Un toque sobre un diente, todo o nada; 409 con `actual` si choca con lo guardado. */
  async cambiar(
    ctx: ContextoPedido,
    pacienteId: string,
    cambio: CambioOdontograma,
  ): Promise<ResultadoCambioOdontograma> {
    exigirVer(ctx);
    let intento: Intento<ResultadoCambioOdontograma>;
    try {
      intento = await this.bd.enContexto(ctx, async (tx) => {
        const r = await intentarCambioOdontograma(tx, pacienteId, {
          fdi: cambio.fdi,
          cerrar: cambio.cerrar,
          agregar: cambio.agregar,
          turnoId: cambio.turnoId,
        });
        if (!r.ok) return { conflicto: new ErrorConflictoOdontograma(r.conflicto, r.actual) };
        return { ok: resultadoCambioOdontogramaSchema.parse(r.resultado) };
      });
    } catch (error) {
      throw traducido(error);
    }
    // El 409 sale DESPUÉS del COMMIT (la transacción no escribió nada).
    return resolver(intento);
  }

  /** Por realizar ↔ realizado de un hallazgo vigente; 409 con `actual` si ya no está vigente. */
  async cambiarEstado(
    ctx: ContextoPedido,
    hallazgoId: string,
    estado: EstadoHallazgo,
  ): Promise<Hallazgo> {
    exigirVer(ctx);
    let intento: Intento<Hallazgo>;
    try {
      intento = await this.bd.enContexto(ctx, async (tx) => {
        const r = await intentarCambioEstadoHallazgo(tx, hallazgoId, estado);
        if (!r.ok) return { conflicto: new ErrorConflictoOdontograma(r.conflicto, r.actual) };
        return { ok: hallazgoSchema.parse(r.hallazgo) };
      });
    } catch (error) {
      throw traducido(error);
    }
    return resolver(intento);
  }

  /** Entradas del diente, de la más nueva a la más vieja; queda `ver` en la auditoría. */
  async historial(ctx: ContextoPedido, pacienteId: string, fdi: number): Promise<HistorialDiente> {
    try {
      return await this.bd.enContexto(ctx, async (tx) => {
        const historial = historialDienteSchema.parse(await historialDiente(tx, pacienteId, fdi));
        await registrarEvento(tx, {
          accion: 'ver',
          entidad: 'historial_diente',
          detalle: { medio: 'historial_diente', pacienteId, fdi },
        });
        return historial;
      });
    } catch (error) {
      throw traducido(error);
    }
  }

  async agregarHistorial(
    ctx: ContextoPedido,
    pacienteId: string,
    fdi: number,
    datos: CrearEntradaHistorial,
  ): Promise<EntradaHistorialDiente> {
    exigirVer(ctx);
    try {
      return await this.bd.enContexto(ctx, async (tx) =>
        entradaHistorialDienteSchema.parse(
          await agregarEntradaHistorial(tx, pacienteId, fdi, datos),
        ),
      );
    } catch (error) {
      throw traducido(error);
    }
  }

  async anularHistorial(
    ctx: ContextoPedido,
    entradaId: string,
    motivo: string,
  ): Promise<EntradaHistorialDiente> {
    exigirVer(ctx);
    try {
      return await this.bd.enContexto(ctx, async (tx) =>
        entradaHistorialDienteSchema.parse(await anularEntradaHistorial(tx, entradaId, motivo)),
      );
    } catch (error) {
      throw traducido(error);
    }
  }

  async diagnosticos(ctx: ContextoPedido): Promise<Diagnosticos> {
    try {
      return diagnosticosSchema.parse(await this.bd.enContexto(ctx, (tx) => diagnosticos(tx)));
    } catch (error) {
      throw traducido(error);
    }
  }
}
