import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Param,
  Patch,
  Post,
  type PipeTransform,
} from '@nestjs/common';
import {
  anularEntradaHistorialSchema,
  cambiarEstadoHallazgoSchema,
  cambioOdontogramaSchema,
  crearEntradaHistorialSchema,
  fdiSchema,
  type AnularEntradaHistorial,
  type CambiarEstadoHallazgo,
  type CambioOdontograma,
  type CrearEntradaHistorial,
  type Diagnosticos,
  type EntradaHistorialDiente,
  type Hallazgo,
  type HistorialDiente,
  type Odontograma,
  type ResultadoCambioOdontograma,
} from '@conecta/shared';
import { Permiso } from '../contexto/acceso.js';
import { Ctx, type ContextoPedido } from '../contexto/contexto-pedido.js';
import { dienteNoEncontrado } from '../errores/restricciones/odontograma.js';
import { IdDeRuta, ValidarCon } from '../errores/validacion.js';
import { OdontogramaService } from './odontograma.service.js';

/**
 * `:fdi` de la ruta (decisión): un número de diente que no existe responde 404 `no_encontrado`, sin
 * llegar a la base, igual que `IdDeRuta` y `:version` de la anamnesis. La ruta nombra un recurso
 * (el historial del diente 99 del paciente) que no puede existir; el 400 queda para los datos del
 * cuerpo (en `POST …/odontograma/cambios` el `fdi` va en el cuerpo y un FDI inválido es 400 en
 * `fdi`). Solo dos dígitos sin signo ni ceros de más («016», «16.0», «+16» no son un diente), y
 * después `fdiSchema` del contrato (11–18 … 85).
 */
@Injectable()
export class FdiDeRuta implements PipeTransform<unknown, number> {
  transform(valor: unknown): number {
    if (typeof valor === 'string' && /^[1-8][1-8]$/.test(valor)) {
      const resultado = fdiSchema.safeParse(Number(valor));
      if (resultado.success) return resultado.data;
    }
    throw dienteNoEncontrado();
  }
}

/** Odontograma, cambios y el historial de cada diente de un paciente. */
@Controller('pacientes')
export class OdontogramaPacienteController {
  constructor(private readonly odontograma: OdontogramaService) {}

  /** Hallazgos vigentes y dentición sugerida. Queda `ver` en la auditoría. */
  @Get(':id/odontograma')
  @Permiso('ficha_clinica', 'ver')
  obtener(@Ctx() ctx: ContextoPedido, @Param('id', IdDeRuta) id: string): Promise<Odontograma> {
    return this.odontograma.obtener(ctx, id);
  }

  /** Un toque sobre un diente (cerrar y abrir hallazgos), todo o nada. 409 con `actual`. */
  @Post(':id/odontograma/cambios')
  @HttpCode(200)
  @Permiso('ficha_clinica', 'editar')
  cambiar(
    @Ctx() ctx: ContextoPedido,
    @Param('id', IdDeRuta) id: string,
    @Body(new ValidarCon(cambioOdontogramaSchema)) cambio: CambioOdontograma,
  ): Promise<ResultadoCambioOdontograma> {
    return this.odontograma.cambiar(ctx, id, cambio);
  }

  /** De la entrada más nueva a la más vieja (también las anuladas). Queda `ver` en la auditoría. */
  @Get(':id/dientes/:fdi/historial')
  @Permiso('ficha_clinica', 'ver')
  historial(
    @Ctx() ctx: ContextoPedido,
    @Param('id', IdDeRuta) id: string,
    @Param('fdi', FdiDeRuta) fdi: number,
  ): Promise<HistorialDiente> {
    return this.odontograma.historial(ctx, id, fdi);
  }

  @Post(':id/dientes/:fdi/historial')
  @HttpCode(201)
  @Permiso('ficha_clinica', 'crear')
  agregarHistorial(
    @Ctx() ctx: ContextoPedido,
    @Param('id', IdDeRuta) id: string,
    @Param('fdi', FdiDeRuta) fdi: number,
    @Body(new ValidarCon(crearEntradaHistorialSchema)) datos: CrearEntradaHistorial,
  ): Promise<EntradaHistorialDiente> {
    return this.odontograma.agregarHistorial(ctx, id, fdi, datos);
  }
}

/** Estado de tratamiento de un hallazgo vigente. */
@Controller('hallazgos')
export class HallazgosController {
  constructor(private readonly odontograma: OdontogramaService) {}

  /** 409 con `actual` si el hallazgo ya no está vigente. */
  @Patch(':id/estado')
  @Permiso('ficha_clinica', 'editar')
  cambiarEstado(
    @Ctx() ctx: ContextoPedido,
    @Param('id', IdDeRuta) id: string,
    @Body(new ValidarCon(cambiarEstadoHallazgoSchema)) cambio: CambiarEstadoHallazgo,
  ): Promise<Hallazgo> {
    return this.odontograma.cambiarEstado(ctx, id, cambio.estado);
  }
}

/** Una entrada del historial no se borra: se anula con motivo. */
@Controller('historial-diente')
export class HistorialDienteController {
  constructor(private readonly odontograma: OdontogramaService) {}

  @Post(':id/anular')
  @HttpCode(200)
  @Permiso('ficha_clinica', 'anular')
  anular(
    @Ctx() ctx: ContextoPedido,
    @Param('id', IdDeRuta) id: string,
    @Body(new ValidarCon(anularEntradaHistorialSchema)) baja: AnularEntradaHistorial,
  ): Promise<EntradaHistorialDiente> {
    return this.odontograma.anularHistorial(ctx, id, baja.motivo);
  }
}

/** Sugerencias para el diagnóstico del historial (catálogo de la clínica, sin datos de pacientes). */
@Controller('odontograma')
export class DiagnosticosController {
  constructor(private readonly odontograma: OdontogramaService) {}

  @Get('diagnosticos')
  @Permiso('ficha_clinica', 'ver')
  diagnosticos(@Ctx() ctx: ContextoPedido): Promise<Diagnosticos> {
    return this.odontograma.diagnosticos(ctx);
  }
}
