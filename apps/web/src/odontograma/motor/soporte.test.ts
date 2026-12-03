import { describe, expect, it } from 'vitest';
import { calidadSugerida } from './soporte.js';

const pantalla = (tactil: boolean) => ({
  matchMedia: (q: string) => ({ matches: tactil && q === '(pointer: coarse)' }) as MediaQueryList,
});

describe('calidadSugerida (riesgo R2)', () => {
  it('con mouse, alta; en un equipo táctil, simple salvo que sobren memoria y núcleos', () => {
    expect(calidadSugerida(pantalla(false), { deviceMemory: 2, hardwareConcurrency: 4 })).toBe(
      'alta',
    );
    // tablet de gama media (4 GB, 8 núcleos): simple
    expect(calidadSugerida(pantalla(true), { deviceMemory: 4, hardwareConcurrency: 8 })).toBe(
      'simple',
    );
    // el navegador no lo dice (Safari, Firefox): simple
    expect(calidadSugerida(pantalla(true), {})).toBe('simple');
    expect(calidadSugerida(pantalla(true), { deviceMemory: 8, hardwareConcurrency: 8 })).toBe(
      'alta',
    );
    expect(calidadSugerida(undefined, undefined)).toBe('alta');
  });
});
