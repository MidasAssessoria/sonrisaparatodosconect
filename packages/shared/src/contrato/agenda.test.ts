import { describe, expect, it } from 'vitest';

import {
  cambiarEstadoTurnoSchema,
  consultaAgendaSchema,
  consultaDisponibilidadSchema,
  crearTurnoSchema,
  editarTurnoSchema,
} from '../index.js';

const ID = '00000000-0000-4000-8000-000000000001';
const base = { pacienteId: ID, profesionalId: ID, inicio: '2026-12-02T12:30:00Z', duracionMin: 45 };

describe('contrato del Sprint 5: agenda', () => {
  it('crear turno: valores por defecto («Todas», sin sillón ni tratamiento, sin confirmar)', () => {
    expect(crearTurnoSchema.parse(base)).toEqual({
      ...base,
      sedeId: null,
      tratamientoId: null,
      sillonId: null,
      nota: null,
      confirmarPacienteOcupado: false,
    });
  });

  it('la hora y la duración van en pasos de 15 minutos', () => {
    expect(crearTurnoSchema.safeParse({ ...base, inicio: '2026-12-02T12:40:00Z' }).success).toBe(
      false,
    );
    expect(crearTurnoSchema.safeParse({ ...base, inicio: '2026-12-02T12:30:10Z' }).success).toBe(
      false,
    );
    // Con zona: 09:45 en Asunción (−03:00) es un paso válido.
    expect(
      crearTurnoSchema.safeParse({ ...base, inicio: '2026-12-02T09:45:00-03:00' }).success,
    ).toBe(true);
    expect(crearTurnoSchema.safeParse({ ...base, duracionMin: 40 }).success).toBe(false);
    expect(crearTurnoSchema.safeParse({ ...base, duracionMin: 0 }).success).toBe(false);
    expect(crearTurnoSchema.safeParse({ ...base, duracionMin: 495 }).success).toBe(false);
    expect(editarTurnoSchema.safeParse({ duracionMin: 50 }).success).toBe(false);
  });

  it('la agenda se pide de a una semana como máximo, y el fin no antes del inicio', () => {
    expect(
      consultaAgendaSchema.safeParse({ desde: '2026-12-01', hasta: '2026-12-07' }).success,
    ).toBe(true);
    expect(
      consultaAgendaSchema.safeParse({ desde: '2026-12-01', hasta: '2026-12-08' }).success,
    ).toBe(false);
    expect(
      consultaAgendaSchema.safeParse({ desde: '2026-12-02', hasta: '2026-12-01' }).success,
    ).toBe(false);
    expect(
      consultaAgendaSchema.parse({
        desde: '2026-12-01',
        hasta: '2026-12-01',
        incluirCancelados: '1',
      }).incluirCancelados,
    ).toBe(true);
  });

  it('disponibilidad: la duración llega como texto en la consulta', () => {
    expect(
      consultaDisponibilidadSchema.parse({ fecha: '2026-12-01', duracionMin: '30' }).duracionMin,
    ).toBe(30);
    expect(
      consultaDisponibilidadSchema.safeParse({ fecha: '2026-12-01', duracionMin: '20' }).success,
    ).toBe(false);
  });

  it('cambiar estado: cancelada no se pide por esta ruta; el motivo es opcional', () => {
    expect(cambiarEstadoTurnoSchema.safeParse({ estado: 'cancelada' }).success).toBe(false);
    expect(cambiarEstadoTurnoSchema.parse({ estado: 'en sala' })).toEqual({
      estado: 'en sala',
      motivo: null,
    });
  });
});
