/**
 * Arcadas del resumen 2D en SVG (sin three.js). Colores clínicos fijos del design system: caries
 * negra (punto en la cara), extracción con X azul, problema periodontal con arco rojo, sano sin
 * marca; el resto de los hallazgos con su color de catálogo. Cada diente es un botón (teclado y
 * lector de pantalla incluidos) que abre su ficha.
 */
import type { Cara, Denticion } from '@conecta/shared';
import { useId, type ReactElement } from 'react';
import { useTextos } from '../i18n/idioma.js';
import { describirHallazgo, nombreDiente } from './formato.js';
import {
  CATALOGO,
  TIPO_DE_MARCADOR,
  info,
  normM,
  orden,
  type EstadoOdontograma,
  type MarcaDiente,
} from './motor/modelo.js';
import { hallazgosDeEstado } from './traduccion.js';

export interface PropsArcadas2D {
  denticion: Denticion;
  estado: EstadoOdontograma;
  /** Dientes resaltados porque sugieren radiografía. */
  resaltados: ReadonlySet<number>;
  seleccionado?: number | null;
  onElegir: (fdi: number) => void;
}

export function Arcadas2D({
  denticion,
  estado,
  resaltados,
  seleccionado = null,
  onElegir,
}: PropsArcadas2D): ReactElement {
  const t = useTextos().odontograma;
  const idTitulo = useId();
  const temporal = denticion === 'temporal';
  const o = orden(temporal);
  const mitad = temporal ? 5 : 8;
  const fila = (fdis: number[], superior: boolean) => (
    <div className="w-od-arcada__fila">
      <span className="w-od-arcada__rotulo">{superior ? t.superior : t.inferior}</span>
      <div className="w-od-arcada__mitades">
        {[fdis.slice(0, mitad), fdis.slice(mitad)].map((lado, i) => (
          <ul
            key={i}
            className="w-od-arcada__mitad"
            aria-label={`${superior ? t.superior : t.inferior} ${i === 0 ? t.derecha : t.izquierda}`.toLowerCase()}
          >
            {lado.map((fdi) => (
              <li key={fdi}>
                <BotonDiente
                  fdi={fdi}
                  marca={estado[String(fdi)]}
                  superior={superior}
                  resaltado={resaltados.has(fdi)}
                  seleccionado={seleccionado === fdi}
                  onElegir={onElegir}
                />
              </li>
            ))}
          </ul>
        ))}
      </div>
    </div>
  );
  return (
    <section className="w-od-arcada" aria-labelledby={idTitulo}>
      <h3 id={idTitulo} className="w-od-arcada__titulo">
        {t.arcadas(temporal)}
      </h3>
      <div className="w-od-arcada__lados" aria-hidden="true">
        <span>{t.derecha}</span>
        <span>{t.izquierda}</span>
      </div>
      {fila(o.sup, true)}
      {fila(o.inf, false)}
    </section>
  );
}

function BotonDiente({
  fdi,
  marca,
  superior,
  resaltado,
  seleccionado,
  onElegir,
}: {
  fdi: number;
  marca: MarcaDiente | undefined;
  superior: boolean;
  resaltado: boolean;
  seleccionado: boolean;
  onElegir: (fdi: number) => void;
}): ReactElement {
  const t = useTextos().odontograma;
  const lista = marca ? hallazgosDeEstado({ [String(fdi)]: marca }) : [];
  const texto = lista.length
    ? lista
        .map(
          (h) => describirHallazgo(h) + (h.estado ? ` (${t.estados[h.estado].toLowerCase()})` : ''),
        )
        .join('; ')
    : t.dienteSano;
  const etiqueta =
    t.descripcionDiente(fdi, nombreDiente(fdi), texto) + (resaltado ? `. ${t.sugiereRx}` : '');
  const clases = ['w-od-diente'];
  if (resaltado) clases.push('is-rx');
  if (seleccionado) clases.push('is-sel');
  return (
    <button
      type="button"
      className={clases.join(' ')}
      aria-label={etiqueta}
      aria-pressed={seleccionado || undefined}
      onClick={() => onElegir(fdi)}
    >
      {superior ? null : <span className="w-od-diente__num">{fdi}</span>}
      <GlifoDiente fdi={fdi} marca={marca} superior={superior} />
      {superior ? <span className="w-od-diente__num">{fdi}</span> : null}
      {resaltado ? (
        <span className="w-od-diente__rx" aria-hidden="true">
          Rx
        </span>
      ) : null}
    </button>
  );
}

/** Posición de cada cara en el dibujo (vista oclusal, derecha del paciente a la izquierda). */
function posicionCara(fdi: number, cara: Cara, superior: boolean): [number, number] {
  const derecha = info(fdi).der;
  switch (cara) {
    case 'O':
      return [18, 22];
    case 'V':
      return [18, superior ? 11 : 33];
    case 'L':
      return [18, superior ? 33 : 11];
    case 'M':
      return [derecha ? 28 : 8, 22];
    case 'D':
      return [derecha ? 8 : 28, 22];
  }
}

/** Corona de 36 × 44 con las marcas. Decorativo: el texto va en la etiqueta del botón. */
export function GlifoDiente({
  fdi,
  marca,
  superior,
}: {
  fdi: number;
  marca: MarcaDiente | undefined;
  superior: boolean;
}): ReactElement {
  const m = normM(marca);
  const ausente = m.mk.includes('ausente');
  const otros = m.mk.filter((k) => k !== 'ausente');
  return (
    <svg
      className="w-od-glifo"
      viewBox="0 0 36 44"
      width={36}
      height={44}
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x={3}
        y={4}
        width={30}
        height={36}
        rx={10}
        className={ausente ? 'w-od-glifo__corona is-ausente' : 'w-od-glifo__corona'}
      />
      {ausente ? <path d="M8 36 L28 8" className="w-od-glifo__tachado" /> : null}
      {m.per ? (
        <path
          d={superior ? 'M6 4 Q18 -2 30 4' : 'M6 40 Q18 46 30 40'}
          className="w-od-glifo__periodontal"
        />
      ) : null}
      {m.car.map((l) => {
        const [x, y] = posicionCara(fdi, l.cara, superior);
        const hecha = m.rea.includes(`car:${l.cara}`);
        return (
          <circle
            key={l.cara}
            cx={x}
            cy={y}
            r={hecha ? 4 : 4.5}
            className={hecha ? 'w-od-glifo__caries is-realizada' : 'w-od-glifo__caries'}
          />
        );
      })}
      {otros.slice(0, 5).map((k, i) => (
        <circle
          key={k}
          cx={8 + i * 5}
          cy={superior ? 38 : 6}
          r={2.4}
          fill={CATALOGO[TIPO_DE_MARCADOR[k]].color}
        />
      ))}
      {m.ext ? <path d="M7 8 L29 36 M29 8 L7 36" className="w-od-glifo__extraccion" /> : null}
    </svg>
  );
}
