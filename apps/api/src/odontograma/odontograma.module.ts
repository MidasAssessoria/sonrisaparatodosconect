import { Module } from '@nestjs/common';
import {
  DiagnosticosController,
  HallazgosController,
  HistorialDienteController,
  OdontogramaPacienteController,
} from './odontograma.controller.js';
import { OdontogramaService } from './odontograma.service.js';

/**
 * Odontograma sobre el paciente real: hallazgos vigentes, cambios atómicos por diente, estado de
 * tratamiento, historial por diente y diagnósticos sugeridos (Sprint 6, contrato/odontograma.ts).
 */
@Module({
  controllers: [
    OdontogramaPacienteController,
    HallazgosController,
    HistorialDienteController,
    DiagnosticosController,
  ],
  providers: [OdontogramaService],
})
export class OdontogramaModule {}
