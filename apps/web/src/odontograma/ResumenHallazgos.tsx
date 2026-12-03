/**
 * Resumen en texto del odontograma: conteo por tipo con sus dientes, «N por realizar · N
 * realizados» y los dientes que sugieren radiografía. Es también la alternativa textual al 3D:
 * cada diente es un botón que abre su ficha.
 */
import type { EstadoHallazgo } from '@conecta/shared';
import { Chip } from '@conecta/ui';
import { useId, type ReactElement } from 'react';
import { useTextos } from '../i18n/idioma.js';
import { describirHallazgo, detalleCorto, nombreTipo } from './formato.js';
import { ChipEstado, Glifo } from './piezas.js';
import type { Resumen } from './resumen.js';

/** Por realizar primero, después realizados y por último lo que no lleva estado («ausente»). */
const GRUPOS_ESTADO: readonly (EstadoHallazgo | null)[] = ['por_realizar', 'realizado', null];

export function ResumenHallazgos({
  resumen,
  onElegir,
  titulo,
}: {
  resumen: Resumen;
  onElegir: (fdi: number) => void;
  titulo?: string;
}): ReactElement {
  const t = useTextos().odontograma;
  const idTitulo = useId();
  return (
    <section className="w-od-resumen" aria-labelledby={idTitulo}>
      <h2 id={idTitulo} className="w-od-seccion__titulo">
        {titulo ?? t.porTipo}
      </h2>
      {resumen.total === 0 ? (
        <p className="w-secundario">{t.sinHallazgos}</p>
      ) : (
        <>
          <p className="w-od-resumen__totales">
            {t.porRealizarRealizados(resumen.porRealizar, resumen.realizados)}
          </p>
          <ul className="w-od-tipos">
            {resumen.porTipo.map((g) => (
              <li key={g.tipo} className="w-od-tipo">
                <span className="w-od-tipo__nombre">
                  <Glifo herramienta={g.tipo} />
                  <span>{nombreTipo(g.tipo)}</span>
                  <span className="w-od-tipo__cuenta">{g.hallazgos.length}</span>
                </span>
                {GRUPOS_ESTADO.map((estado) => {
                  const lista = g.hallazgos.filter((h) => h.estado === estado);
                  if (!lista.length) return null;
                  return (
                    <span key={estado ?? 'sin'} className="w-od-tipo__dientes">
                      {estado ? <ChipEstado estado={estado} /> : null}
                      {lista.map((h) => (
                        <button
                          key={`${h.fdi}-${h.cara ?? ''}`}
                          type="button"
                          className="w-od-chip-diente"
                          aria-label={`${h.fdi}: ${describirHallazgo(h)}${
                            estado ? `, ${t.estados[estado].toLowerCase()}` : ''
                          }`}
                          onClick={() => onElegir(h.fdi)}
                        >
                          {detalleCorto(h)}
                        </button>
                      ))}
                    </span>
                  );
                })}
              </li>
            ))}
          </ul>
        </>
      )}
      {resumen.sugierenRadiografia.length ? (
        <div className="w-od-rx">
          <Chip tono="progreso" icono="alerta">
            {t.sugiereRx}
          </Chip>
          <p className="w-od-rx__texto">
            {t.sugiereRxTexto(resumen.sugierenRadiografia.join(', '))}
          </p>
        </div>
      ) : null}
    </section>
  );
}
