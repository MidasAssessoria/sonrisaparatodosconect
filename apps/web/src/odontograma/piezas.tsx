/**
 * Piezas chicas del odontograma (3D y resumen 2D): segmentos, glifos del catálogo y el chip del
 * estado de un hallazgo. Sin three.js.
 */
import type { EstadoHallazgo } from '@conecta/shared';
import { Chip } from '@conecta/ui';
import type { ReactElement } from 'react';
import { useTextos } from '../i18n/idioma.js';
import { CATALOGO, type Herramienta } from './motor/modelo.js';

export interface OpcionSegmento<T extends string> {
  id: T;
  texto: string;
}

/** Segmento del design system (`cn-segmento`) como grupo de radios. */
export function Segmento<T extends string>({
  etiqueta,
  opciones,
  valor,
  alCambiar,
  className,
}: {
  etiqueta: string;
  opciones: readonly OpcionSegmento<T>[];
  valor: T;
  alCambiar: (v: T) => void;
  className?: string;
}): ReactElement {
  return (
    <div
      className={['cn-segmento', className].filter(Boolean).join(' ')}
      role="radiogroup"
      aria-label={etiqueta}
    >
      {opciones.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={valor === o.id}
          className={'cn-segmento__opcion' + (valor === o.id ? ' is-activo' : '')}
          onClick={() => alCambiar(o.id)}
        >
          {o.texto}
        </button>
      ))}
    </div>
  );
}

const SVG_SANO = '<circle r="6.5" fill="none" stroke="currentColor" stroke-width="2"/>';

/** Glifo del catálogo (contenido SVG constante del código, nunca texto del usuario). */
export function Glifo({
  herramienta,
  tamano = 24,
}: {
  herramienta: Herramienta;
  tamano?: number;
}): ReactElement {
  return (
    <svg
      className="cn-glifo"
      viewBox="-10 -10 20 20"
      width={tamano}
      height={tamano}
      aria-hidden={true}
      focusable="false"
      dangerouslySetInnerHTML={{
        __html: herramienta === 'sano' ? SVG_SANO : CATALOGO[herramienta].icono,
      }}
    />
  );
}

/**
 * Estado de tratamiento: color + ícono + texto. Sin azul ni rojo (en Odontología esos son los
 * colores clínicos): por realizar en sol con reloj, realizado en turquesa con tilde.
 */
export function ChipEstado({ estado }: { estado: EstadoHallazgo | null }): ReactElement {
  const t = useTextos().odontograma;
  if (!estado) return <Chip tono="neutro">{t.ficha.sinEstado}</Chip>;
  return estado === 'realizado' ? (
    <Chip tono="exito">{t.estados.realizado}</Chip>
  ) : (
    <Chip tono="progreso" icono="reloj">
      {t.estados.por_realizar}
    </Chip>
  );
}
