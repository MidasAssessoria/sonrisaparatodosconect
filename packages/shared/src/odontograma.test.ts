import { describe, expect, it } from 'vitest';

import {
  cambioOdontogramaSchema,
  crearEntradaHistorialSchema,
  esFdiValido,
  fdisDe,
  motivoClaseInvalida,
  nuevoHallazgoSchema,
  tipoDiente,
} from './index.js';

describe('odontograma: numeración FDI', () => {
  it('adultos 11–48 y temporales 51–85', () => {
    expect(fdisDe('adulto')).toHaveLength(32);
    expect(fdisDe('temporal')).toHaveLength(20);
    for (const f of [11, 18, 48, 51, 55, 85]) expect(esFdiValido(f)).toBe(true);
    for (const f of [10, 19, 49, 56, 86, 91, 1, 111, 11.5]) expect(esFdiValido(f)).toBe(false);
  });

  it('tipo de diente', () => {
    expect([11, 12, 13, 14, 15, 16, 17, 18].map(tipoDiente)).toEqual([
      'incisivo',
      'incisivo',
      'canino',
      'premolar',
      'premolar',
      'molar',
      'molar',
      'molar',
    ]);
    expect([51, 53, 54, 55].map(tipoDiente)).toEqual(['incisivo', 'canino', 'molar', 'molar']);
  });
});

describe('odontograma: clase de Black por diente y cara', () => {
  it('posteriores', () => {
    expect(motivoClaseInvalida(36, 'O', 'I')).toBeNull();
    expect(motivoClaseInvalida(36, 'V', 'I')).toBeNull(); // fosa vestibular de molar
    expect(motivoClaseInvalida(14, 'V', 'I')).not.toBeNull(); // premolar: no
    expect(motivoClaseInvalida(14, 'M', 'II')).toBeNull();
    expect(motivoClaseInvalida(14, 'O', 'II')).not.toBeNull();
    expect(motivoClaseInvalida(46, 'D', 'III')).toMatch(/incisivos y caninos/);
    expect(motivoClaseInvalida(46, 'L', 'V')).toBeNull();
  });

  it('anteriores', () => {
    expect(motivoClaseInvalida(11, 'L', 'I')).toBeNull();
    expect(motivoClaseInvalida(11, 'O', 'I')).not.toBeNull();
    expect(motivoClaseInvalida(11, 'M', 'II')).toMatch(/premolares y molares/);
    expect(motivoClaseInvalida(13, 'D', 'III')).toBeNull();
    expect(motivoClaseInvalida(13, 'M', 'IV')).toBeNull();
    expect(motivoClaseInvalida(13, 'V', 'IV')).not.toBeNull();
    expect(motivoClaseInvalida(52, 'V', 'V')).toBeNull();
    expect(motivoClaseInvalida(52, 'O', 'V')).not.toBeNull();
  });
});

describe('contrato del Sprint 6: odontograma', () => {
  it('cada tipo lleva sus campos', () => {
    expect(nuevoHallazgoSchema.safeParse({ tipo: 'caries', estado: 'por_realizar' }).success).toBe(
      false,
    );
    expect(
      nuevoHallazgoSchema.safeParse({
        tipo: 'caries',
        cara: 'O',
        claseBlack: 'I',
        estado: 'por_realizar',
      }).success,
    ).toBe(true);
    expect(
      nuevoHallazgoSchema.safeParse({ tipo: 'corona', cara: 'O', estado: 'realizado' }).success,
    ).toBe(false);
    expect(
      nuevoHallazgoSchema.safeParse({ tipo: 'movilidad', estado: 'por_realizar' }).success,
    ).toBe(false);
    expect(
      nuevoHallazgoSchema.safeParse({
        tipo: 'movilidad',
        gradoMovilidad: 2,
        estado: 'por_realizar',
      }).success,
    ).toBe(true);
    expect(nuevoHallazgoSchema.safeParse({ tipo: 'ausente', estado: 'realizado' }).success).toBe(
      false,
    );
    expect(nuevoHallazgoSchema.safeParse({ tipo: 'ausente', estado: null }).success).toBe(true);
  });

  it('un cambio valida la clase de Black contra el diente y no puede estar vacío', () => {
    const mal = cambioOdontogramaSchema.safeParse({
      fdi: 11,
      agregar: [{ tipo: 'caries', cara: 'M', claseBlack: 'II', estado: 'por_realizar' }],
    });
    expect(mal.success).toBe(false);
    expect(mal.error?.issues[0]?.path).toEqual(['agregar', 0, 'claseBlack']);
    expect(cambioOdontogramaSchema.safeParse({ fdi: 11 }).success).toBe(false);
    expect(cambioOdontogramaSchema.safeParse({ fdi: 19, cerrar: [] }).success).toBe(false);
  });

  it('el historial necesita diagnóstico, tratamiento o nota', () => {
    expect(crearEntradaHistorialSchema.safeParse({}).success).toBe(false);
    expect(crearEntradaHistorialSchema.safeParse({ nota: '  ' }).success).toBe(false);
    expect(crearEntradaHistorialSchema.parse({ tratamiento: 'Restauración' }).fecha).toBeNull();
  });
});
