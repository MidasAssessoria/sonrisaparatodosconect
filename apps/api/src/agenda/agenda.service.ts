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
 * PACIENTE OCUPADO: el alta y la edición corren en un SAVEPOINT (`escribir`). Si la base avisa que
 * el paciente ya tiene otro turno a esa hora, se deshace solo el intento y el 409 se arma en la
 * misma transacción: `existente` = ese turno si quien pide ve su sede; si no, null y queda `ver`
 * sobre ese turno con `{ aviso: 'paciente_ocupado' }` en la auditoría (riesgo aceptado en el
 * contrato). La transacción se CONFIRMA (para que la auditoría quede) y recién después se responde
 * el 409. Los demás errores revierten todo, como siempre.
 *
 * Registro: nada. Ni nombres, ni teléfonos, ni alertas, ni mensajes de la base.
 */
import { Injectable } from '@nestjs/common';
import {
  cambiarEstadoTurno,
  cancelarTurno,
  choqueDeTurno,
  consultarAgenda,
  consultarDisponibilidad,
  crearTurno,
  editarTurno,
  obtenerTurno,
  opcionesAgenda,
  registrarAvisoPacienteOcupado,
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
import {
  errorDeAgenda,
  pacienteOcupado,
  type ErrorPacienteOcupado,
} from '../errores/restricciones/agenda.js';

/** Resultado de un alta o edición: el turno, o el aviso de paciente ocupado (ver `escribir`). */
type Escritura = { turno: Turno } | { aviso: ErrorPacienteOcupado };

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
          sillonId: consulta.sillonId ?? null,
        }),
      );
      return disponibilidadSchema.parse(disponibilidad);
    } catch (error) {
      throw traducido(error);
    }
  }

  async crear(ctx: ContextoPedido, datos: CrearTurno): Promise<Turno> {
    exigirSedeNombrada(ctx, datos.sedeId);
    let resultado: Escritura;
    try {
      resultado = await this.bd.enContexto(ctx, (tx) =>
        this.escribir(tx, async (sp) => {
          const id = await crearTurno(sp, {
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
          return turnoSchema.parse(await obtenerTurno(sp, id));
        }),
      );
    } catch (error) {
      throw traducido(error);
    }
    // El aviso se responde DESPUÉS del COMMIT: así queda su auditoría (sede no visible).
    if ('aviso' in resultado) throw resultado.aviso;
    return resultado.turno;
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
    let resultado: Escritura;
    try {
      resultado = await this.bd.enContexto(ctx, (tx) =>
        this.escribir(tx, async (sp) => {
          await editarTurno(sp, id, { ...resto, confirmarPacienteOcupado });
          return turnoSchema.parse(await obtenerTurno(sp, id));
        }),
      );
    } catch (error) {
      throw traducido(error, true);
    }
    if ('aviso' in resultado) throw resultado.aviso;
    return resultado.turno;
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
   * Alta o edición dentro de un SAVEPOINT. Si la base avisa que el paciente ya tiene otro turno a
   * esa hora (`turno_paciente_ocupado`), el SAVEPOINT se deshace (no queda nada del intento) y, en
   * la misma transacción, se arma el 409: con el otro turno en `existente` si quien pide ve su sede;
   * si no, `existente` null y el aviso queda en auditoría (`registrarAvisoPacienteOcupado`, riesgo
   * aceptado en el contrato). El aviso se DEVUELVE en vez de lanzarse para que la transacción se
   * confirme (con su auditoría); quien llama responde el 409 después del COMMIT. Cualquier otro
   * error sigue y revierte todo.
   */
  private async escribir(
    tx: TransaccionConecta,
    fn: (sp: TransaccionConecta) => Promise<Turno>,
  ): Promise<Escritura> {
    try {
      return { turno: await tx.transaction(fn) };
    } catch (error) {
      const choque = choqueDeTurno(error);
      if (choque?.restriccion !== 'turno_paciente_ocupado' || !choque.turnoId) throw error;
      let existente: Turno | null = null;
      if (choque.sedePermitida) {
        existente = turnoSchema.parse(await obtenerTurno(tx, choque.turnoId));
      } else {
        await registrarAvisoPacienteOcupado(tx, choque.turnoId);
      }
      return { aviso: pacienteOcupado(choque, existente) };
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
