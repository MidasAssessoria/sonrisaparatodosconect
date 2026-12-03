/**
 * Reglas fijas del odontograma (doc 12, reglas 1 y 2), compartidas por la web, la API y las pruebas
 * de la base. La base las repite en SQL (`diente_catalogo` y su función de validación): una prueba
 * compara las dos para que no se separen.
 */

export const CARAS = ['O', 'M', 'D', 'V', 'L'] as const;
export type Cara = (typeof CARAS)[number];

export const CLASES_BLACK = ['I', 'II', 'III', 'IV', 'V'] as const;
export type ClaseBlack = (typeof CLASES_BLACK)[number];

export const DENTICIONES = ['adulto', 'temporal'] as const;
export type Denticion = (typeof DENTICIONES)[number];

export type TipoDiente = 'incisivo' | 'canino' | 'premolar' | 'molar';

/** Numeración FDI de dos dígitos: adultos 11–48 (cuadrantes 1–4, posiciones 1–8); temporales 51–85 (5–8, 1–5). */
export function esFdiValido(fdi: number): boolean {
  if (!Number.isInteger(fdi)) return false;
  const q = Math.floor(fdi / 10);
  const p = fdi % 10;
  if (q >= 1 && q <= 4) return p >= 1 && p <= 8;
  if (q >= 5 && q <= 8) return p >= 1 && p <= 5;
  return false;
}

/** Todos los FDI de una dentición, en orden numérico. */
export function fdisDe(denticion: Denticion): number[] {
  const [desde, posiciones] = denticion === 'adulto' ? [1, 8] : [5, 5];
  const out: number[] = [];
  for (let q = desde; q < desde + 4; q++)
    for (let p = 1; p <= posiciones; p++) out.push(q * 10 + p);
  return out;
}

export function denticionDe(fdi: number): Denticion {
  return Math.floor(fdi / 10) >= 5 ? 'temporal' : 'adulto';
}

export function tipoDiente(fdi: number): TipoDiente {
  if (!esFdiValido(fdi)) throw new RangeError(`Número FDI inválido: ${fdi}`);
  const p = fdi % 10;
  if (p <= 2) return 'incisivo';
  if (p === 3) return 'canino';
  if (denticionDe(fdi) === 'temporal') return 'molar';
  return p <= 5 ? 'premolar' : 'molar';
}

/** Incisivo o canino. */
export const esAnterior = (fdi: number): boolean => {
  const t = tipoDiente(fdi);
  return t === 'incisivo' || t === 'canino';
};

/**
 * Clase de Black permitida en esa cara de ese diente (doc 12 regla 2). Devuelve el motivo del
 * rechazo, o `null` si la combinación es válida.
 *   - Posteriores (premolares y molares): I en oclusal (y en vestibular o lingual solo molares:
 *     fosas), II en proximales (M, D), V en caras libres (V, L). III y IV no.
 *   - Anteriores (incisivos y caninos): I en lingual/palatina, III y IV en proximales (M, D),
 *     V en caras libres (V, L). II no.
 */
export function motivoClaseInvalida(fdi: number, cara: Cara, clase: ClaseBlack): string | null {
  const t = tipoDiente(fdi);
  const anterior = t === 'incisivo' || t === 'canino';
  const proximal = cara === 'M' || cara === 'D';
  const libre = cara === 'V' || cara === 'L';
  switch (clase) {
    case 'I':
      if (anterior)
        return cara === 'L'
          ? null
          : 'En incisivos y caninos la clase I va en la cara lingual o palatina.';
      if (cara === 'O') return null;
      if (libre && t === 'molar') return null;
      return 'La clase I va en la cara oclusal (o en las fosas vestibulares y linguales de los molares).';
    case 'II':
      if (anterior) return 'La clase II es para premolares y molares.';
      return proximal ? null : 'La clase II va en una cara proximal (mesial o distal).';
    case 'III':
    case 'IV':
      if (!anterior) return `La clase ${clase} es para incisivos y caninos.`;
      return proximal ? null : `La clase ${clase} va en una cara proximal (mesial o distal).`;
    case 'V':
      return libre ? null : 'La clase V va en una cara libre (vestibular o lingual/palatina).';
  }
}
