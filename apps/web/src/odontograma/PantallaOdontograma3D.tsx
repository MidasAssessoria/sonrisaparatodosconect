/**
 * Odontograma 3D de un paciente (`/pacientes/:id/odontograma/3d`). Se abre desde la pestaña
 * «Odontograma» de la ficha para ESE paciente: no hay lista de pacientes propia. Cada toque se ve
 * al instante y se guarda contra la API (`GuardadoOdontograma`); sin `ficha_clinica:editar` es
 * solo lectura y tocar un diente abre su ficha.
 *
 * Carga aparte (React.lazy): three.js solo baja al abrir esta pantalla.
 *
 * `?turno=<id>` asocia los toques a un turno; `?medir=1` muestra la medición de rendimiento
 * (primer cuadro, costo por cuadro, cuadros por segundo al girar) para probar en la tablet.
 */
import {
  idSchema,
  type ClaseBlack,
  type Denticion,
  type EstadoHallazgo,
  type Odontograma,
  type Paciente,
} from '@conecta/shared';
import { AlertaClinica, Boton, Icono } from '@conecta/ui';
import { useId, useRef, useState, type ReactElement } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { ErrorConecta } from '../api/errores.js';
import { Esqueleto, MensajeError } from '../componentes/estados.js';
import { useTextos } from '../i18n/idioma.js';
import { alertasCabecera } from '../paginas/pacientes/FichaPaciente.js';
import { usePaciente } from '../paginas/pacientes/consultas.js';
import { nombreCompleto } from '../paginas/pacientes/formato.js';
import { useSesionLista } from '../sesion/ProveedorSesion.js';
import { claves, escribir, leer } from '../sesion/preferencias.js';
import { BarraGuardado } from './BarraGuardado.js';
import { useGuardadoOdontograma, useOdontograma } from './consultas.js';
import { FichaDiente } from './FichaDiente.js';
import { nombreDiente, nombreTipo } from './formato.js';
import {
  CLASES,
  HERRAMIENTAS,
  fdisDe,
  type ClaseElegida,
  type Herramienta,
} from './motor/modelo.js';
import type { Calidad, ControlOdontograma, Vista } from './motor/Odontograma3D.js';
import { Odontograma3D } from './motor/Odontograma3D.js';
import { calidadSugerida } from './motor/soporte.js';
import { Glifo, Segmento } from './piezas.js';
import { resumir } from './resumen.js';
import { ResumenHallazgos } from './ResumenHallazgos.js';
import { hallazgosDeEstado } from './traduccion.js';
import './odontograma.css';

const VISTAS: readonly Vista[] = ['completo', 'vestibular', 'lingual', 'oclusal'];

function calidadGuardada(): Calidad {
  const v = leer(claves.calidad3d);
  return v === 'alta' || v === 'simple' ? v : calidadSugerida();
}

export function PantallaOdontograma3D(): ReactElement {
  const t = useTextos();
  const { id = '' } = useParams();
  const paciente = usePaciente(id);
  const odontograma = useOdontograma(id);
  const volver = (
    <Link className="w-volver" to={`/pacientes/${encodeURIComponent(id)}/odontograma`}>
      <Icono nombre="chevron" tamano={20} className="w-volver__icono" />
      <span>{t.odontograma.volverFicha}</span>
    </Link>
  );
  if (paciente.isPending || odontograma.isPending)
    return (
      <>
        {volver}
        <Esqueleto filas={5} etiqueta={t.odontograma.cargando} />
      </>
    );
  if (!paciente.data || !odontograma.data) {
    const error = paciente.error ?? odontograma.error;
    const noEsta = error instanceof ErrorConecta && error.codigo === 'no_encontrado';
    return (
      <>
        {volver}
        {noEsta ? (
          <MensajeError texto={t.pacientes.ficha.noEncontrado} />
        ) : (
          <MensajeError
            error={error}
            onReintentar={() => {
              if (paciente.isError) void paciente.refetch();
              if (odontograma.isError) void odontograma.refetch();
            }}
          />
        )}
      </>
    );
  }
  return (
    <>
      {volver}
      {/* Otro paciente (buscador global) es otro visor: el guardado es por paciente. */}
      <Visor3D key={paciente.data.id} paciente={paciente.data} datos={odontograma.data} />
    </>
  );
}

function Visor3D({ paciente, datos }: { paciente: Paciente; datos: Odontograma }): ReactElement {
  const textos = useTextos();
  const t = textos.odontograma;
  const { puede } = useSesionLista();
  const editar = puede('ficha_clinica', 'editar');
  const [parametros] = useSearchParams();
  const turno = idSchema.safeParse(parametros.get('turno'));
  const turnoId = turno.success ? turno.data : null;
  const medir = parametros.get('medir') === '1';

  const { guardado, estado } = useGuardadoOdontograma(paciente.id, datos);
  const [denticion, setDenticion] = useState<Denticion>(datos.denticion.sugerida);
  const [vista, setVista] = useState<Vista>('completo');
  const [herramienta, setHerramienta] = useState<Herramienta>('caries');
  const [clase, setClase] = useState<ClaseElegida>('auto');
  const [estadoNuevo, setEstadoNuevo] = useState<EstadoHallazgo>('por_realizar');
  const [calidad, setCalidad] = useState<Calidad>(calidadGuardada);
  const [elegido, setElegido] = useState<number | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [primerCuadro, setPrimerCuadro] = useState<number | null>(null);
  const control = useRef<ControlOdontograma | null>(null);

  const alertas = alertasCabecera(paciente, textos.pacientes.ficha.origenAnamnesis);
  const resumen = resumir(hallazgosDeEstado(estado.estado));
  const ayuda = editar
    ? herramienta === 'caries'
      ? t.ayudaClase[clase]
      : t.ayudaMarcar
    : t.ayudaLectura;

  function cambiarCalidad(c: Calidad) {
    setCalidad(c);
    escribir(claves.calidad3d, c);
  }

  return (
    <div className="w-od3d">
      <header className="w-od3d__cabecera">
        <h1 className="w-od3d__titulo">{t.titulo3d}</h1>
        <p className="w-secundario">
          {nombreCompleto(paciente)}
          {paciente.edad !== null ? ` · ${textos.pacientes.edad(paciente.edad)}` : ''}
        </p>
      </header>
      {alertas.length ? <AlertaClinica className="w-od3d__alertas" alertas={alertas} /> : null}

      <div className="w-od3d__controles">
        <div className="w-od3d__grupo">
          <Segmento
            etiqueta={t.denticion}
            opciones={[
              { id: 'adulto', texto: t.denticiones.adulto },
              { id: 'temporal', texto: t.denticiones.temporal },
            ]}
            valor={denticion}
            alCambiar={setDenticion}
          />
          <p className="w-secundario w-od3d__nota">
            {t.sugerida(datos.edad, datos.denticion.sugerida === 'temporal')}
            {datos.denticion.mixta ? ` ${t.mixta}` : ''}
          </p>
        </div>
        <Segmento
          etiqueta={t.vista}
          opciones={VISTAS.map((v) => ({ id: v, texto: t.vistas[v] }))}
          valor={vista}
          alCambiar={setVista}
        />
        <Boton onClick={() => control.current?.centrar()}>{t.centrar}</Boton>
      </div>

      <div className="w-od3d__cuerpo">
        <div className="w-od3d__principal">
          <Odontograma3D
            className="w-od3d__visor"
            denticion={denticion}
            estado={estado.estado}
            herramienta={herramienta}
            estadoNuevo={estadoNuevo}
            claseCaries={clase}
            vista={vista}
            soloLectura={!editar}
            calidad={calidad}
            seleccionado={elegido}
            onCambio={(ev) => {
              guardado.tocar(ev, turnoId);
              setMensaje(ev.mensaje);
            }}
            onRechazo={(m) => setMensaje(m)}
            onElegirDiente={(f) => setElegido(Number(f))}
            onControl={(c) => {
              control.current = c;
            }}
            onPrimerCuadro={(ms) => setPrimerCuadro(Math.round(ms))}
          />
          <BarraGuardado
            guardado={guardado}
            estado={estado}
            editar={editar}
            mensaje={mensaje ?? ayuda}
          />
        </div>

        <div className="w-od3d__lateral">
          {editar ? (
            <>
              <div
                className="cn-leyenda cn-leyenda--herramientas w-od3d__herramientas"
                role="toolbar"
                aria-label={t.herramientas}
              >
                <span className="cn-leyenda__rotulo">{t.marcar}</span>
                {[...HERRAMIENTAS, 'sano' as const].map((h) => (
                  <button
                    key={h}
                    type="button"
                    className={'cn-leyenda__item' + (herramienta === h ? ' is-activo' : '')}
                    aria-pressed={herramienta === h}
                    onClick={() => setHerramienta(h)}
                  >
                    <Glifo herramienta={h} />
                    {h === 'sano' ? t.sano : nombreTipo(h)}
                  </button>
                ))}
              </div>
              {herramienta === 'caries' ? (
                <Segmento<ClaseElegida>
                  etiqueta={t.clase}
                  opciones={[
                    { id: 'auto', texto: t.clasePorCara },
                    ...CLASES.map((c: ClaseBlack) => ({ id: c, texto: c })),
                  ]}
                  valor={clase}
                  alCambiar={setClase}
                />
              ) : null}
              <div className="w-od3d__grupo">
                <span className="w-od3d__rotulo">{t.estadoNuevo}</span>
                <Segmento
                  etiqueta={t.estadoNuevo}
                  opciones={[
                    { id: 'por_realizar', texto: t.estados.por_realizar },
                    { id: 'realizado', texto: t.estados.realizado },
                  ]}
                  valor={estadoNuevo}
                  alCambiar={setEstadoNuevo}
                />
              </div>
            </>
          ) : (
            <p className="w-od-nota" role="note">
              <Icono nombre="candado" tamano={18} />
              <span>{t.soloLectura}</span>
            </p>
          )}

          <ElegirDiente denticion={denticion} onElegir={setElegido} />
          <ResumenHallazgos resumen={resumen} onElegir={setElegido} />

          <div className="w-od3d__grupo">
            <span className="w-od3d__rotulo">{t.calidad}</span>
            <Segmento
              etiqueta={t.calidad}
              opciones={[
                { id: 'simple', texto: t.calidades.simple },
                { id: 'alta', texto: t.calidades.alta },
              ]}
              valor={calidad}
              alCambiar={cambiarCalidad}
            />
            <p className="w-secundario">{t.calidadAyuda}</p>
          </div>
          {medir ? <Medicion control={control} primerCuadro={primerCuadro} /> : null}
        </div>
      </div>

      <FichaDiente
        pid={paciente.id}
        fdi={elegido}
        guardado={guardado}
        estado={estado}
        estadoNuevo={estadoNuevo}
        turnoId={turnoId}
        onCerrar={() => setElegido(null)}
      />
    </div>
  );
}

/** Lista para abrir la ficha de cualquier diente sin tocar el 3D (teclado, lector de pantalla). */
function ElegirDiente({
  denticion,
  onElegir,
}: {
  denticion: Denticion;
  onElegir: (fdi: number) => void;
}): ReactElement {
  const t = useTextos().odontograma;
  const id = useId();
  const fdis = [...fdisDe(denticion)].sort((a, b) => a - b);
  return (
    <div className="cn-campo">
      <label className="cn-campo__etiqueta" htmlFor={id}>
        {t.abrirDiente}
      </label>
      <div className="cn-campo__select">
        <select
          id={id}
          className="cn-campo__control"
          value=""
          onChange={(e) => {
            if (e.target.value) onElegir(Number(e.target.value));
          }}
        >
          <option value="">{t.elegirDiente}</option>
          {fdis.map((f) => (
            <option key={f} value={f}>
              {`${f} · ${nombreDiente(f)}`}
            </option>
          ))}
        </select>
        <Icono nombre="chevron-abajo" tamano={20} className="cn-campo__flecha" />
      </div>
    </div>
  );
}

/** Medición en el equipo (`?medir=1`): las herramientas de la prueba técnica, sobre el paciente real. */
function Medicion({
  control,
  primerCuadro,
}: {
  control: { current: ControlOdontograma | null };
  primerCuadro: number | null;
}): ReactElement {
  const t = useTextos().odontograma;
  const [texto, setTexto] = useState<string | null>(null);
  const [midiendo, setMidiendo] = useState(false);
  async function medir() {
    const c = control.current;
    if (!c) return;
    setMidiendo(true);
    const k = c.medirCosto(30);
    const g = await c.medirGiro(4000);
    const m = c.metricas();
    setTexto(
      `Primer cuadro ${primerCuadro ?? '—'} ms · calidad ${m.calidad} (densidad ${m.pixelRatio}) · costo por cuadro ${k.msPorCuadro} ms ` +
        `(hasta ${k.fpsPosible} cuadros/s) · al girar ${g.fps} cuadros/s (peor ${g.msPeor} ms) · ` +
        `${m.llamadas} llamadas de dibujo, ${m.triangulos.toLocaleString('es-PY')} triángulos · ` +
        `armado ${Math.round(m.msConstruccion)} ms`,
    );
    setMidiendo(false);
  }
  return (
    <section className="w-od-tarjeta" aria-label={t.medicion}>
      <Boton onClick={() => void medir()} cargando={midiendo} disabled={midiendo}>
        {t.medicion}
      </Boton>
      {texto ? (
        <p className="w-secundario" data-testid="medicion">
          {texto}
        </p>
      ) : null}
    </section>
  );
}
