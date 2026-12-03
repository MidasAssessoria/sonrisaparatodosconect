/** Conteos del odontograma (resumen 2D y pie del 3D). Lógica pura. */
import { TIPOS_SUGIEREN_RADIOGRAFIA, type Denticion, type TipoHallazgo } from '@conecta/shared';
import { HERRAMIENTAS, denticionDe } from './motor/modelo.js';
import type { HallazgoVisible } from './traduccion.js';

export interface GrupoTipo {
  tipo: TipoHallazgo;
  hallazgos: HallazgoVisible[];
}

export interface Resumen {
  /** Solo los tipos con algún hallazgo, en el orden de la barra de herramientas. */
  porTipo: GrupoTipo[];
  total: number;
  porRealizar: number;
  realizados: number;
  /** Dientes con movilidad, fístula o lesión periapical (doc 12 regla 10), de menor a mayor. */
  sugierenRadiografia: number[];
  /** Hallazgos por dentición (para avisar si hay en la que no se está mirando). */
  porDenticion: Record<Denticion, number>;
}

const SUGIEREN: readonly TipoHallazgo[] = TIPOS_SUGIEREN_RADIOGRAFIA;

export function resumir(hallazgos: readonly HallazgoVisible[]): Resumen {
  const porTipo: GrupoTipo[] = [];
  for (const tipo of HERRAMIENTAS) {
    const lista = hallazgos.filter((h) => h.tipo === tipo);
    if (lista.length) porTipo.push({ tipo, hallazgos: lista });
  }
  const rx = new Set<number>();
  const porDenticion: Record<Denticion, number> = { adulto: 0, temporal: 0 };
  let porRealizar = 0;
  let realizados = 0;
  for (const h of hallazgos) {
    if (h.estado === 'por_realizar') porRealizar++;
    else if (h.estado === 'realizado') realizados++;
    if (SUGIEREN.includes(h.tipo)) rx.add(h.fdi);
    porDenticion[denticionDe(h.fdi)]++;
  }
  return {
    porTipo,
    total: hallazgos.length,
    porRealizar,
    realizados,
    sugierenRadiografia: [...rx].sort((a, b) => a - b),
    porDenticion,
  };
}
