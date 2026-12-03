/**
 * Pestaña «Odontograma» de la ficha (clínica): resumen 2D. Arcadas con los colores clínicos,
 * conteos por tipo, «N por realizar · N realizados», dientes que sugieren radiografía, dentición por
 * edad (las dos en edad mixta) y el acceso al 3D. Es también la alternativa sin 3D (doc 12 regla
 * 12): tocando un diente se abre su ficha y desde ahí se marca con una lista accesible por teclado.
 * No importa nada de three.js (la ficha no baja el motor).
 */
import type { Denticion, Odontograma, Paciente } from '@conecta/shared';
import { Icono } from '@conecta/ui';
import { useId, useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import { ErrorConecta } from '../api/errores.js';
import { Esqueleto, MensajeError } from '../componentes/estados.js';
import { useTextos } from '../i18n/idioma.js';
import { useSesionLista } from '../sesion/ProveedorSesion.js';
import { Arcadas2D } from './Arcadas2D.js';
import { BarraGuardado } from './BarraGuardado.js';
import { useGuardadoOdontograma, useOdontograma } from './consultas.js';
import { FichaDiente } from './FichaDiente.js';
import { nombreTipo } from './formato.js';
import { CATALOGO } from './motor/modelo.js';
import { hayWebGL } from './motor/soporte.js';
import { Segmento } from './piezas.js';
import { resumir } from './resumen.js';
import { ResumenHallazgos } from './ResumenHallazgos.js';
import { hallazgosDeEstado } from './traduccion.js';
import './odontograma.css';

export type VistaDenticion = Denticion | 'ambas';

/** Ruta del 3D de un paciente. */
export const ruta3d = (pid: string) => `/pacientes/${encodeURIComponent(pid)}/odontograma/3d`;

export function PestanaOdontograma({ paciente }: { paciente: Paciente }): ReactElement {
  const t = useTextos().odontograma;
  const consulta = useOdontograma(paciente.id);
  if (consulta.isPending) return <Esqueleto filas={5} etiqueta={t.cargando} />;
  if (!consulta.data) {
    const noEsta =
      consulta.error instanceof ErrorConecta && consulta.error.codigo === 'no_encontrado';
    return noEsta ? (
      <MensajeError error={consulta.error} />
    ) : (
      <MensajeError error={consulta.error} onReintentar={() => void consulta.refetch()} />
    );
  }
  return <ResumenOdontograma key={paciente.id} pid={paciente.id} datos={consulta.data} />;
}

function ResumenOdontograma({ pid, datos }: { pid: string; datos: Odontograma }): ReactElement {
  const t = useTextos().odontograma;
  const { puede } = useSesionLista();
  const editar = puede('ficha_clinica', 'editar');
  const { guardado, estado } = useGuardadoOdontograma(pid, datos);
  const [vista, setVista] = useState<VistaDenticion>(
    datos.denticion.mixta ? 'ambas' : datos.denticion.sugerida,
  );
  const [elegido, setElegido] = useState<number | null>(null);
  const [webgl] = useState(hayWebGL);
  const idTitulo = useId();

  const hallazgos = hallazgosDeEstado(estado.estado);
  const resumen = resumir(hallazgos);
  const resaltados = new Set(resumen.sugierenRadiografia);
  const denticiones: Denticion[] = vista === 'ambas' ? ['temporal', 'adulto'] : [vista];
  const ocultos = (['adulto', 'temporal'] as const).filter(
    (d) => !denticiones.includes(d) && resumen.porDenticion[d] > 0,
  );

  return (
    <div className="w-od-pestana">
      <section className="w-od-tarjeta w-od-pestana__arcadas" aria-labelledby={idTitulo}>
        <div className="w-od-tarjeta__cabecera">
          <h2 id={idTitulo} className="w-od-tarjeta__titulo">
            {t.resumen}
          </h2>
          <Segmento
            etiqueta={t.denticion}
            opciones={[
              { id: 'adulto', texto: t.denticiones.adulto },
              { id: 'temporal', texto: t.denticiones.temporal },
              { id: 'ambas', texto: t.denticiones.ambas },
            ]}
            valor={vista}
            alCambiar={setVista}
          />
        </div>
        <p className="w-secundario">
          {t.sugerida(datos.edad, datos.denticion.sugerida === 'temporal')}
          {datos.denticion.mixta ? ` ${t.mixta}` : ''}
        </p>
        {ocultos.map((d) => (
          <p key={d} className="w-od-nota" role="note">
            <Icono nombre="info" tamano={18} />
            <span>{t.ocultos(t.denticiones[d], resumen.porDenticion[d])}</span>
          </p>
        ))}
        {denticiones.map((d) => (
          <Arcadas2D
            key={d}
            denticion={d}
            estado={estado.estado}
            resaltados={resaltados}
            seleccionado={elegido}
            onElegir={setElegido}
          />
        ))}
        <Leyenda2D />
        <p className="w-secundario">{editar ? t.marcar2dAyuda : t.ver2dAyuda}</p>
        <BarraGuardado guardado={guardado} estado={estado} editar={editar} />
      </section>

      <aside className="w-od-pestana__lateral">
        <section className="w-od-tarjeta">
          <ResumenHallazgos resumen={resumen} onElegir={setElegido} />
        </section>
        <section className="w-od-tarjeta w-od-abrir3d">
          {webgl ? (
            <>
              <Link
                className="cn-boton cn-boton--primario cn-boton--lg w-od-abrir3d__boton"
                to={ruta3d(pid)}
              >
                <Icono nombre="odontologia" tamano={22} />
                <span>{t.abrir3d}</span>
              </Link>
              <p className="w-secundario">{t.abrir3dAyuda}</p>
            </>
          ) : (
            <p className="w-od-nota" role="note">
              <Icono nombre="info" tamano={18} />
              <span>{t.sin3d}</span>
            </p>
          )}
        </section>
      </aside>

      <FichaDiente
        pid={pid}
        fdi={elegido}
        guardado={guardado}
        estado={estado}
        onCerrar={() => setElegido(null)}
      />
    </div>
  );
}

/** Leyenda del resumen 2D: los tres colores clínicos fijos, sano y el resto por catálogo. */
function Leyenda2D(): ReactElement {
  const t = useTextos().odontograma;
  return (
    <div className="w-od-leyenda" aria-label={t.leyenda} role="group">
      <span className="w-od-leyenda__item">
        <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
          <circle cx={12} cy={12} r={6} className="w-od-glifo__caries" />
        </svg>
        {nombreTipo('caries')}
      </span>
      <span className="w-od-leyenda__item">
        <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" className="w-od-glifo__extraccion" />
        </svg>
        {nombreTipo('extraccion_indicada')}
      </span>
      <span className="w-od-leyenda__item">
        <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
          <path d="M4.5 15c4-5.3 11-5.3 15 0" className="w-od-glifo__periodontal" />
        </svg>
        {nombreTipo('periodontal')}
      </span>
      <span className="w-od-leyenda__item">
        <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
          <rect x={5} y={4} width={14} height={16} rx={5} className="w-od-glifo__corona" />
        </svg>
        {t.sanoLeyenda}
      </span>
      <span className="w-od-leyenda__item">
        <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
          <circle cx={8} cy={12} r={3} fill={CATALOGO.corona.color} />
          <circle cx={16} cy={12} r={3} fill={CATALOGO.endodoncia.color} />
        </svg>
        {t.leyendaOtros}
      </span>
      <span className="w-od-leyenda__item w-secundario">{t.leyendaRealizado}</span>
    </div>
  );
}
