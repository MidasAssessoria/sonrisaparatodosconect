/**
 * Cómo se nombran dientes, caras y hallazgos en pantalla. Los nombres de los 14 tipos salen del
 * catálogo del motor (`CATALOGO`, los mismos de la barra de herramientas y la leyenda).
 */
import type { Cara, TipoHallazgo } from '@conecta/shared';
import { CARA, CATALOGO, ROM, info, nombreCara } from './motor/modelo.js';

export function nombreTipo(tipo: TipoHallazgo): string {
  return CATALOGO[tipo].nombre;
}

/** «Primer molar inferior izquierdo». */
export function nombreDiente(fdi: number): string {
  return info(fdi).nombre;
}

/** «oclusal», «incisal», «palatina», «lingual»… según el diente. */
export function textoCara(fdi: number, cara: Cara): string {
  return nombreCara(info(fdi), CARA[cara]);
}

interface Describible {
  fdi: number;
  tipo: TipoHallazgo;
  cara: Cara | null;
  claseBlack: string | null;
  gradoMovilidad: number | null;
}

/** «Caries clase I, cara oclusal», «Movilidad grado II», «Fístula». */
export function describirHallazgo(h: Describible): string {
  if (h.tipo === 'caries' && h.cara)
    return `Caries clase ${h.claseBlack ?? '?'}, cara ${textoCara(h.fdi, h.cara)}`;
  if (h.tipo === 'movilidad' && h.gradoMovilidad)
    return `Movilidad grado ${ROM[h.gradoMovilidad] ?? h.gradoMovilidad}`;
  return nombreTipo(h.tipo);
}

/** Versión corta para listas por tipo: «16 I oclusal», «31 II», «28». */
export function detalleCorto(h: Describible): string {
  if (h.tipo === 'caries' && h.cara)
    return `${h.fdi} ${h.claseBlack ?? '?'} ${textoCara(h.fdi, h.cara)}`;
  if (h.tipo === 'movilidad' && h.gradoMovilidad)
    return `${h.fdi} grado ${ROM[h.gradoMovilidad] ?? h.gradoMovilidad}`;
  return String(h.fdi);
}
