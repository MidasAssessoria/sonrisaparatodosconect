/**
 * Qué puede dibujar este equipo. Sin three.js: lo usan también el resumen 2D y la pantalla antes de
 * bajar el motor.
 */
import type { Calidad } from './motor.js';

/** ¿El navegador puede crear un contexto WebGL? Se prueba una vez y se suelta el contexto enseguida. */
let cache: boolean | null = null;

export function hayWebGL(): boolean {
  if (cache !== null) return cache;
  try {
    const cv = document.createElement('canvas');
    const gl = cv.getContext('webgl2') ?? cv.getContext('webgl');
    cache = !!gl;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    cache = false;
  }
  return cache;
}

interface NavegadorConMemoria {
  deviceMemory?: number;
  hardwareConcurrency?: number;
}

/**
 * Calidad por defecto del visor (riesgo R2). En un equipo táctil (tablet, celular) empieza en
 * «simple», salvo que el navegador diga que tiene memoria y núcleos de sobra (8 GB y 8 núcleos o
 * más); con mouse, «alta». La persona la cambia a mano y queda guardada en ese equipo.
 */
export function calidadSugerida(
  ventana: Pick<Window, 'matchMedia'> | undefined = typeof window === 'undefined'
    ? undefined
    : window,
  nav: NavegadorConMemoria | undefined = typeof navigator === 'undefined' ? undefined : navigator,
): Calidad {
  const tactil =
    typeof ventana?.matchMedia === 'function' && ventana.matchMedia('(pointer: coarse)').matches;
  if (!tactil) return 'alta';
  const sobrado = (nav?.deviceMemory ?? 0) >= 8 && (nav?.hardwareConcurrency ?? 0) >= 8;
  return sobrado ? 'alta' : 'simple';
}
