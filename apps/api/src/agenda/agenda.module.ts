import { Module } from '@nestjs/common';
import {
  AgendaController,
  DisponibilidadController,
  TurnosController,
} from './agenda.controller.js';
import { AgendaService } from './agenda.service.js';

/** Agenda por sede, turnos, disponibilidad y estados (Sprint 5, contrato/agenda.ts). */
@Module({
  controllers: [AgendaController, DisponibilidadController, TurnosController],
  providers: [AgendaService],
})
export class AgendaModule {}
