/**
 * Agenda, turnos, disponibilidad y estados (Sprint 5, contrato/agenda.ts). Todo corre en
 * `enContexto` (RLS por clínica, READ COMMITTED) sobre las funciones de `@conecta/db`. Las cuatro
 * escrituras (`crearTurno`, `editarTurno`, `cambiarEstadoTurno`, `cancelarTurno`) son SECURITY
 * DEFINER y ya exigen el permiso de agenda y la sede del usuario; la superposición la decide la
 * restricción de exclusión de la base (también con pedidos simultáneos). La API agrega el guard por
 * módulo + acción (`@Permiso`), la comprobación de la sede que nombra el pedido, la validación con
 * los esquemas del contrato y la traducción de errores por nombre de regla (`errorDeAgenda`).
 *
 * SEDE (decisión):
 *   - Una sede que el pedido NOMBRA (`?sedeId=` de la agenda, la disponibilidad y las opciones;
 *     `sedeId` del cuerpo al crear o mover) y que no es de quien pide → 403 `sede_no_permitida`, antes
 *     de abrir la transacción. Da lo mismo que exista, que sea de otra clínica o que sea un UUID al
 *     azar: la respuesta no dice nada de la sede, solo que no es una de las tuyas.
 *   - Un TURNO de una sede que no es de quien pide (`/turnos/:id`, `PATCH`, `/estado`,
 *     `/cancelar`) → 404 `no_encontrado`, igual que un id que no existe o de otra clínica. Un 403 ahí
 *     confirmaría que ese id es un turno de la clínica (y de otra sede): para quien no puede ver esa
 *     sede, el turno no existe. Lo mismo que hace RLS entre clínicas, llevado a las sedes. La base
 *     distingue los dos casos (P0002 / 42501 `sede_no_permitida`); la API los junta. En un PATCH la
 *     sede nueva ya la comprobó la API, así que el `sede_no_permitida` de la base solo puede ser la
 *     sede actual del turno.
 *   - «Todas» (sin `sedeId`): la base usa las sedes permitidas (agenda, disponibilidad) o la del
 *     tramo del profesional a esa hora (crear); si ese tramo es de una sede ajena, 403.
 *
 * AUDITORÍA (decisión): toda respuesta con un `TurnoDetalle` (abrir el turno, y lo que responden
 * `/estado` y `/cancelar`) deja `ver` sobre el turno en la misma transacción si quien pide tiene
 * `pacientes:ver`, que es cuando el detalle trae las alertas médicas del paciente (texto de la
 * anamnesis y alertas manuales; el detalle libre además con `ficha_clinica:ver`). Es el mismo
 * criterio de los sprints 3 y 4: lo que trae datos clínicos se audita (la ficha, la anamnesis).
 * Sin `pacientes:ver` el detalle no trae nada clínico (las alertas salen vacías) y no se registra,
 * como la grilla de la agenda (`GET /agenda`, que solo trae `conAlerta`). El evento lleva el id del
 * paciente en `detalle` para poder responder «quién vio las alertas de este paciente». Las altas,
 * cambios de estado, cancelaciones y ediciones las audita la base (trigger de `turno`).
 *
 * `POST /turnos` y `PATCH /turnos/:id` responden el `Turno` (sin registro de estados ni alertas):
 * no hay nada clínico y no se audita `ver`.
 *
 * Registro: nada. Ni nombres, ni teléfonos, ni alertas, ni mensajes de la base.
 */
import { Injectable } from '@nestjs/common';
import {
  cambiarEstadoTurno,
  cancelarTurno,
  consultarAgenda,
  consultarDisponibilidad,
  crearTurno,
  editarTurno,
  obtenerTurno,
  opcionesAgenda,
  registrarEvento,
  type TransaccionConecta,
} from '@conecta/db';
import {
  agendaSchema,
  disponibilidadSchema,
  opcionesAgendaSchema,
  turnoDetalleSchema,
  turnoSchema,
  type Agenda,
  type CambiarEstadoTurno,
  type ConsultaAgenda,
  type ConsultaDisponibilidad,
  type ConsultaOpcionesAgenda,
  type CrearTurno,
  type Disponibilidad,
  type EditarTurno,
  type OpcionesAgenda,
  type Turno,
  type TurnoDetalle,
} from '@conecta/shared';
import { ServicioBd } from '../base/servicio-bd.js';
import { tienePermiso, type ContextoPedido } from '../contexto/contexto-pedido.js';
import { ErrorApi, errores } from '../errores/error-api.js';
import { errorDeAgenda } from '../errores/restricciones/agenda.js';

/** Traduce un error de la base de estas rutas; si no es uno de los suyos, sigue igual. */
function traducido(error: unknown, enTurno = false): unknown {
  if (error instanceof ErrorApi) return error;
  return errorDeAgenda(error, { enTurno }) ?? error;
}

/**
 * 403 si la sede nombrada no es una de las de quien pide. Estricto también para los roles que ven
 * todas las sedes: su lista tiene todas las de la clínica, así que una de otra clínica (o un id
 * cualquiera) tampoco pasa.
 */
function exigirSedeNombrada(ctx: ContextoPedido, sedeId: string | null | undefined): void {
  if (sedeId === null || sedeId === undefined) return;
  if (!ctx.sedesPermitidas.includes(sedeId)) throw errores.sedeNoPermitida();
}

@Injectable()
export class AgendaService {
  constructor(private readonly bd: ServicioBd) {}

  async agenda(ctx: ContextoPedido, consulta: ConsultaAgenda): Promise<Agenda> {
    exigirSedeNombrada(ctx, consulta.sedeId);
    try {
      const agenda = await this.bd.enContexto(ctx, (tx) =>
        consultarAgenda(tx, {
          desde: consulta.desde,
          hasta: consulta.hasta,
          sedeId: consulta.sedeId ?? null,
          incluirCancelados: consulta.incluirCancelados ?? false,
        }),
      );
      return agendaSchema.parse(agenda);
    } catch (error) {
      throw traducido(error);
    }
  }

  async opciones(ctx: ContextoPedido, consulta: ConsultaOpcionesAgenda): Promise<OpcionesAgenda> {
    exigirSedeNombrada(ctx, consulta.sedeId);
    const opciones = await this.bd.enContexto(ctx, (tx) =>
      opcionesAgenda(tx, { sedeId: consulta.sedeId ?? null }),
    );
    return opcionesAgendaSchema.parse(opciones);
  }

  async disponibilidad(
    ctx: ContextoPedido,
    consulta: ConsultaDisponibilidad,
  ): Promise<Disponibilidad> {
    exigirSedeNombrada(ctx, consulta.sedeId);
    try {
      const disponibilidad = await this.bd.enContexto(ctx, (tx) =>
        consultarDisponibilidad(tx, {
          fecha: consulta.fecha,
          duracionMin: consulta.duracionMin,
          sedeId: consulta.sedeId ?? null,
          profesionalId: consulta.profesionalId ?? null,
          excluirTurnoId: consulta.excluirTurnoId ?? null,
        }),
      );
      return disponibilidadSchema.parse(disponibilidad);
    } catch (error) {
      throw traducido(error);
    }
  }

  async crear(ctx: ContextoPedido, datos: CrearTurno): Promise<Turno> {
    exigirSedeNombrada(ctx, datos.sedeId);
    try {
      return await this.bd.enContexto(ctx, async (tx) => {
        const id = await crearTurno(tx, {
          sedeId: datos.sedeId,
          pacienteId: datos.pacienteId,
          profesionalId: datos.profesionalId,
          tratamientoId: datos.tratamientoId,
          sillonId: datos.sillonId,
          inicio: datos.inicio,
          duracionMin: datos.duracionMin,
          nota: datos.nota,
          confirmarPacienteOcupado: datos.confirmarPacienteOcupado,
          origen: 'recepcion',
        });
        return turnoSchema.parse(await obtenerTurno(tx, id));
      });
    } catch (error) {
      throw traducido(error);
    }
  }

  async obtener(ctx: ContextoPedido, id: string): Promise<TurnoDetalle> {
    try {
      return await this.bd.enContexto(ctx, (tx) => this.detalleVisto(tx, ctx, id));
    } catch (error) {
      throw traducido(error, true);
    }
  }

  async editar(ctx: ContextoPedido, id: string, cambios: EditarTurno): Promise<Turno> {
    exigirSedeNombrada(ctx, cambios.sedeId);
    const { confirmarPacienteOcupado, ...resto } = cambios;
    try {
      return await this.bd.enContexto(ctx, async (tx) => {
        await editarTurno(tx, id, { ...resto, confirmarPacienteOcupado });
        return turnoSchema.parse(await obtenerTurno(tx, id));
      });
    } catch (error) {
      throw traducido(error, true);
    }
  }

  async cambiarEstado(
    ctx: ContextoPedido,
    id: string,
    cambio: CambiarEstadoTurno,
  ): Promise<TurnoDetalle> {
    try {
      return await this.bd.enContexto(ctx, async (tx) => {
        await cambiarEstadoTurno(tx, id, { estado: cambio.estado, motivo: cambio.motivo });
        return this.detalleVisto(tx, ctx, id);
      });
    } catch (error) {
      throw traducido(error, true);
    }
  }

  async cancelar(ctx: ContextoPedido, id: string, motivo: string): Promise<TurnoDetalle> {
    try {
      return await this.bd.enContexto(ctx, async (tx) => {
        await cancelarTurno(tx, id, motivo);
        return this.detalleVisto(tx, ctx, id);
      });
    } catch (error) {
      throw traducido(error, true);
    }
  }

  /**
   * El detalle tal como sale en la respuesta, con `ver` en la auditoría si trae las alertas del
   * paciente (ver la cabecera). En la misma transacción: si el registro falla, no sale el detalle.
   */
  private async detalleVisto(
    tx: TransaccionConecta,
    ctx: ContextoPedido,
    id: string,
  ): Promise<TurnoDetalle> {
    const detalle = turnoDetalleSchema.parse(await obtenerTurno(tx, id));
    if (tienePermiso(ctx, 'pacientes', 'ver')) {
      await registrarEvento(tx, {
        accion: 'ver',
        entidad: 'turno',
        entidadId: detalle.id,
        detalle: { medio: 'turno', pacienteId: detalle.paciente.id },
      });
    }
    return detalle;
  }
}
