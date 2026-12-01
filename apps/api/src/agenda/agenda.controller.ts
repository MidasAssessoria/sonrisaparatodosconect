import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  cambiarEstadoTurnoSchema,
  cancelarTurnoSchema,
  consultaAgendaSchema,
  consultaDisponibilidadSchema,
  consultaOpcionesAgendaSchema,
  crearTurnoSchema,
  editarTurnoSchema,
  type Agenda,
  type CambiarEstadoTurno,
  type CancelarTurno,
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
import { Permiso } from '../contexto/acceso.js';
import { Ctx, type ContextoPedido } from '../contexto/contexto-pedido.js';
import { IdDeRuta, ValidarCon } from '../errores/validacion.js';
import { AgendaService } from './agenda.service.js';

/** Grilla de la agenda (día o semana) y lo que el formulario de turno necesita elegir. */
@Controller('agenda')
export class AgendaController {
  constructor(private readonly agenda: AgendaService) {}

  /** Hasta 7 días; sin `sedeId`, las sedes de quien pide. */
  @Get()
  @Permiso('agenda', 'ver')
  consultar(
    @Ctx() ctx: ContextoPedido,
    @Query(new ValidarCon(consultaAgendaSchema)) consulta: ConsultaAgenda,
  ): Promise<Agenda> {
    return this.agenda.agenda(ctx, consulta);
  }

  /** Sedes, sillones, profesionales y tratamientos activos (sin exigir personal ni configuración). */
  @Get('opciones')
  @Permiso('agenda', 'ver')
  opciones(
    @Ctx() ctx: ContextoPedido,
    @Query(new ValidarCon(consultaOpcionesAgendaSchema)) consulta: ConsultaOpcionesAgenda,
  ): Promise<OpcionesAgenda> {
    return this.agenda.opciones(ctx, consulta);
  }
}

/** Huecos libres de un día, con la misma regla que valida `POST /turnos`. */
@Controller('disponibilidad')
export class DisponibilidadController {
  constructor(private readonly agenda: AgendaService) {}

  @Get()
  @Permiso('agenda', 'ver')
  consultar(
    @Ctx() ctx: ContextoPedido,
    @Query(new ValidarCon(consultaDisponibilidadSchema)) consulta: ConsultaDisponibilidad,
  ): Promise<Disponibilidad> {
    return this.agenda.disponibilidad(ctx, consulta);
  }
}

/** Turnos: alta, detalle (con alertas del paciente), mover o corregir, estados y cancelación. */
@Controller('turnos')
export class TurnosController {
  constructor(private readonly agenda: AgendaService) {}

  @Post()
  @HttpCode(201)
  @Permiso('agenda', 'crear')
  crear(
    @Ctx() ctx: ContextoPedido,
    @Body(new ValidarCon(crearTurnoSchema)) datos: CrearTurno,
  ): Promise<Turno> {
    return this.agenda.crear(ctx, datos);
  }

  /** Con el registro de estados y las alertas del paciente; queda `ver` si trae alertas. */
  @Get(':id')
  @Permiso('agenda', 'ver')
  obtener(@Ctx() ctx: ContextoPedido, @Param('id', IdDeRuta) id: string): Promise<TurnoDetalle> {
    return this.agenda.obtener(ctx, id);
  }

  @Patch(':id')
  @Permiso('agenda', 'editar')
  editar(
    @Ctx() ctx: ContextoPedido,
    @Param('id', IdDeRuta) id: string,
    @Body(new ValidarCon(editarTurnoSchema)) cambios: EditarTurno,
  ): Promise<Turno> {
    return this.agenda.editar(ctx, id, cambios);
  }

  @Post(':id/estado')
  @HttpCode(200)
  @Permiso('agenda', 'editar')
  cambiarEstado(
    @Ctx() ctx: ContextoPedido,
    @Param('id', IdDeRuta) id: string,
    @Body(new ValidarCon(cambiarEstadoTurnoSchema)) cambio: CambiarEstadoTurno,
  ): Promise<TurnoDetalle> {
    return this.agenda.cambiarEstado(ctx, id, cambio);
  }

  @Post(':id/cancelar')
  @HttpCode(200)
  @Permiso('agenda', 'anular')
  cancelar(
    @Ctx() ctx: ContextoPedido,
    @Param('id', IdDeRuta) id: string,
    @Body(new ValidarCon(cancelarTurnoSchema)) baja: CancelarTurno,
  ): Promise<TurnoDetalle> {
    return this.agenda.cancelar(ctx, id, baja.motivo);
  }
}
