/**
 * Ficha del diente (hoja inferior en el celular, modal desde 768 px): hallazgos vigentes con su
 * estado, marcado sin 3D (lista accesible por teclado, doc 12 regla 12) e historial del diente.
 * Se abre con una pulsación larga en el 3D, tocando un diente del resumen 2D o desde una lista.
 */
import {
  CARAS,
  CLASES_BLACK,
  motivoClaseInvalida,
  type Cara,
  type ClaseBlack,
  type EntradaHistorialDiente,
  type EstadoHallazgo,
} from '@conecta/shared';
import { Boton, Campo, Chip, HojaInferior, Icono } from '@conecta/ui';
import { useId, useState, type FormEvent, type ReactElement } from 'react';
import { ErrorConecta } from '../api/errores.js';
import { MensajeError } from '../componentes/estados.js';
import { useEnvioUnico } from '../componentes/useEnvioUnico.js';
import { useTextos } from '../i18n/idioma.js';
import { useSesionLista } from '../sesion/ProveedorSesion.js';
import { diaEnZona, formatoFechaHora } from '../utilidades/fechas.js';
import { formatoDia } from '../paginas/pacientes/formato.js';
import {
  useAgregarHistorial,
  useAnularHistorial,
  useDiagnosticos,
  useHistorialDiente,
} from './consultas.js';
import { describirHallazgo, nombreDiente, nombreTipo, textoCara } from './formato.js';
import type { GuardadoOdontograma, Instantanea } from './guardado.js';
import { HERRAMIENTAS, denticionDe, info, type Herramienta } from './motor/modelo.js';
import { puntoDeCara, resolverToque } from './motor/reglas.js';
import { ChipEstado, Glifo } from './piezas.js';
import { hallazgosDeEstado } from './traduccion.js';

export interface PropsFichaDiente {
  pid: string;
  /** `null` = cerrada. */
  fdi: number | null;
  guardado: GuardadoOdontograma;
  estado: Instantanea;
  onCerrar: () => void;
  /** Estado con que nacen las marcas nuevas (el interruptor de la pantalla). */
  estadoNuevo?: EstadoHallazgo;
  turnoId?: string | null;
}

export function FichaDiente(props: PropsFichaDiente): ReactElement | null {
  const t = useTextos().odontograma;
  const { fdi, onCerrar } = props;
  if (fdi === null) return null;
  return (
    <HojaInferior
      abierta
      titulo={t.ficha.titulo(fdi, nombreDiente(fdi))}
      onCerrar={onCerrar}
      className="w-od-ficha"
    >
      <CuerpoFicha {...props} fdi={fdi} key={fdi} />
    </HojaInferior>
  );
}

function CuerpoFicha({
  pid,
  fdi,
  guardado,
  estado,
  estadoNuevo = 'por_realizar',
  turnoId = null,
}: PropsFichaDiente & { fdi: number }): ReactElement {
  const t = useTextos().odontograma;
  const { puede } = useSesionLista();
  const editar = puede('ficha_clinica', 'editar');
  return (
    <div className="w-od-ficha__cuerpo">
      <p className="w-secundario">{t.ficha.denticion(denticionDe(fdi) === 'temporal')}</p>
      <HallazgosVigentes fdi={fdi} guardado={guardado} estado={estado} editar={editar} />
      {editar ? (
        <MarcarDiente
          fdi={fdi}
          guardado={guardado}
          estado={estado}
          estadoNuevo={estadoNuevo}
          turnoId={turnoId}
        />
      ) : null}
      <HistorialDiente pid={pid} fdi={fdi} />
    </div>
  );
}

/* ---------- hallazgos vigentes ---------- */

function HallazgosVigentes({
  fdi,
  guardado,
  estado,
  editar,
}: {
  fdi: number;
  guardado: GuardadoOdontograma;
  estado: Instantanea;
  editar: boolean;
}): ReactElement {
  const t = useTextos().odontograma;
  const idTitulo = useId();
  const pendiente = estado.dientesPendientes.has(fdi);
  const marca = estado.estado[String(fdi)];
  // Mientras se guarda, se muestra lo que se ve en el odontograma (todavía sin id para cambiarlo).
  const lista = pendiente
    ? hallazgosDeEstado(marca ? { [String(fdi)]: marca } : {}).map((h, i) => ({
        ...h,
        id: `pendiente-${i}`,
      }))
    : estado.hallazgos.filter((h) => h.fdi === fdi);
  return (
    <section className="w-od-seccion" aria-labelledby={idTitulo}>
      <h3 id={idTitulo} className="w-od-seccion__titulo">
        {t.ficha.hallazgos}
      </h3>
      {pendiente ? (
        <p className="w-od-nota" role="status">
          <Icono nombre="sincronizar" tamano={18} />
          <span>{t.ficha.guardandoDiente}</span>
        </p>
      ) : null}
      {lista.length === 0 ? (
        <p className="w-secundario">{t.ficha.sinHallazgos}</p>
      ) : (
        <ul className="w-od-hallazgos">
          {lista.map((h) => {
            const texto = describirHallazgo(h);
            return (
              <li key={h.id} className="w-od-hallazgo">
                <span className="w-od-hallazgo__nombre">
                  <Glifo herramienta={h.tipo} />
                  <span>{texto}</span>
                </span>
                <ChipEstado estado={h.estado} />
                {editar && !pendiente && h.estado ? (
                  <Boton
                    variante="secundario"
                    icono={h.estado === 'realizado' ? 'reloj' : 'check'}
                    aria-label={`${
                      h.estado === 'realizado' ? t.ficha.marcarPorRealizar : t.ficha.marcarRealizado
                    }: ${texto}`}
                    onClick={() =>
                      guardado.cambiarEstado(
                        h.id,
                        h.estado === 'realizado' ? 'por_realizar' : 'realizado',
                      )
                    }
                  >
                    {h.estado === 'realizado' ? t.ficha.marcarPorRealizar : t.ficha.marcarRealizado}
                  </Boton>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ---------- marcar sin 3D ---------- */

/** Caras de ese diente que admiten al menos una clase de Black. */
function carasValidas(fdi: number): Cara[] {
  return CARAS.filter((c) => CLASES_BLACK.some((k) => motivoClaseInvalida(fdi, c, k) === null));
}

function clasesValidas(fdi: number, cara: Cara): ClaseBlack[] {
  return CLASES_BLACK.filter((k) => motivoClaseInvalida(fdi, cara, k) === null);
}

function MarcarDiente({
  fdi,
  guardado,
  estado,
  estadoNuevo: estadoInicial,
  turnoId,
}: {
  fdi: number;
  guardado: GuardadoOdontograma;
  estado: Instantanea;
  estadoNuevo: EstadoHallazgo;
  turnoId: string | null;
}): ReactElement {
  const t = useTextos().odontograma;
  const idTitulo = useId();
  const nombre = useId();
  const caras = carasValidas(fdi);
  const [tipo, setTipo] = useState<Herramienta>('caries');
  const [cara, setCara] = useState<Cara | null>(caras[0] ?? null);
  const [clase, setClase] = useState<ClaseBlack | null>(
    caras[0] ? (clasesValidas(fdi, caras[0])[0] ?? null) : null,
  );
  const [estadoNuevo, setEstadoNuevo] = useState<EstadoHallazgo>(estadoInicial);

  const caries = tipo === 'caries';
  const resultado =
    caries && (!cara || !clase)
      ? null
      : resolverToque(
          estado.estado[String(fdi)],
          info(fdi),
          { fdi, cara: caries && cara ? puntoDeCara(cara) : null },
          { herramienta: tipo, estadoNuevo, clase: caries && clase ? clase : 'auto' },
        );

  function elegirCara(c: Cara) {
    setCara(c);
    const validas = clasesValidas(fdi, c);
    if (!clase || !validas.includes(clase)) setClase(validas[0] ?? null);
  }

  function aplicar(e: FormEvent) {
    e.preventDefault();
    if (resultado?.tipo !== 'cambio') return;
    guardado.tocar(resultado.evento, turnoId);
  }

  return (
    <section className="w-od-seccion" aria-labelledby={idTitulo}>
      <h3 id={idTitulo} className="w-od-seccion__titulo">
        {t.ficha.marcarTitulo}
      </h3>
      <p className="w-secundario">{t.ficha.marcarAyuda}</p>
      <form className="w-od-marcar" onSubmit={aplicar}>
        <fieldset className="w-od-opciones">
          <legend className="w-od-opciones__leyenda">{t.ficha.tipo}</legend>
          {[...HERRAMIENTAS, 'sano' as const].map((h) => (
            <label key={h} className="w-od-opcion">
              <input
                type="radio"
                name={`${nombre}-tipo`}
                value={h}
                checked={tipo === h}
                onChange={() => setTipo(h)}
              />
              <Glifo herramienta={h} />
              <span>{h === 'sano' ? t.sano : nombreTipo(h)}</span>
            </label>
          ))}
        </fieldset>
        {caries ? (
          caras.length ? (
            <>
              <fieldset className="w-od-opciones">
                <legend className="w-od-opciones__leyenda">{t.ficha.cara}</legend>
                {caras.map((c) => (
                  <label key={c} className="w-od-opcion">
                    <input
                      type="radio"
                      name={`${nombre}-cara`}
                      value={c}
                      checked={cara === c}
                      onChange={() => elegirCara(c)}
                    />
                    <span>{textoCara(fdi, c)}</span>
                  </label>
                ))}
              </fieldset>
              {cara ? (
                <fieldset className="w-od-opciones">
                  <legend className="w-od-opciones__leyenda">{t.ficha.claseBlack}</legend>
                  {clasesValidas(fdi, cara).map((k) => (
                    <label key={k} className="w-od-opcion">
                      <input
                        type="radio"
                        name={`${nombre}-clase`}
                        value={k}
                        checked={clase === k}
                        onChange={() => setClase(k)}
                      />
                      <span>{`Clase ${k}`}</span>
                    </label>
                  ))}
                </fieldset>
              ) : null}
            </>
          ) : (
            <p className="w-secundario">{t.ficha.sinCaras}</p>
          )
        ) : null}
        {tipo !== 'sano' && tipo !== 'ausente' ? (
          <fieldset className="w-od-opciones">
            <legend className="w-od-opciones__leyenda">{t.ficha.estadoNuevo}</legend>
            {(['por_realizar', 'realizado'] as const).map((e) => (
              <label key={e} className="w-od-opcion">
                <input
                  type="radio"
                  name={`${nombre}-estado`}
                  value={e}
                  checked={estadoNuevo === e}
                  onChange={() => setEstadoNuevo(e)}
                />
                <span>{t.estados[e]}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        <p className="w-od-resultado" role="status" aria-live="polite">
          {resultado === null
            ? ''
            : resultado.tipo === 'cambio'
              ? t.ficha.resultado(resultado.evento.mensaje)
              : resultado.mensaje}
        </p>
        <Boton type="submit" variante="primario" disabled={resultado?.tipo !== 'cambio'}>
          {t.ficha.aplicar}
        </Boton>
      </form>
    </section>
  );
}

/* ---------- historial ---------- */

const MAX = { diagnostico: 200, tratamiento: 200, nota: 1000 } as const;

function HistorialDiente({ pid, fdi }: { pid: string; fdi: number }): ReactElement {
  const t = useTextos().odontograma;
  const { puede } = useSesionLista();
  const idTitulo = useId();
  const consulta = useHistorialDiente(pid, fdi);
  const crear = puede('ficha_clinica', 'crear');
  const anular = puede('ficha_clinica', 'anular');
  const entradas = consulta.data?.entradas ?? [];
  return (
    <section className="w-od-seccion" aria-labelledby={idTitulo}>
      <h3 id={idTitulo} className="w-od-seccion__titulo">
        {t.ficha.historial}
        {consulta.data ? ` (${entradas.length})` : ''}
      </h3>
      {consulta.isPending ? (
        <p className="w-secundario" role="status">
          {t.ficha.historialCargando}
        </p>
      ) : consulta.isError && !consulta.data ? (
        <MensajeError error={consulta.error} onReintentar={() => void consulta.refetch()} />
      ) : entradas.length === 0 ? (
        <p className="w-secundario">{t.ficha.historialVacio}</p>
      ) : (
        <ol className="w-od-historial">
          {entradas.map((e) => (
            <EntradaHistorial key={e.id} pid={pid} fdi={fdi} entrada={e} puedeAnular={anular} />
          ))}
        </ol>
      )}
      {crear ? <AgregarHistorial pid={pid} fdi={fdi} /> : null}
    </section>
  );
}

function EntradaHistorial({
  pid,
  fdi,
  entrada: e,
  puedeAnular,
}: {
  pid: string;
  fdi: number;
  entrada: EntradaHistorialDiente;
  puedeAnular: boolean;
}): ReactElement {
  const t = useTextos().odontograma;
  const { sesion } = useSesionLista();
  const zona = sesion.clinica.zonaHoraria;
  const [anulando, setAnulando] = useState(false);
  const anulada = e.anulacion !== null;
  return (
    <li className={'w-od-entrada' + (anulada ? ' is-anulada' : '')}>
      <div className="w-od-entrada__cabecera">
        <span className="w-od-entrada__fecha">{formatoDia(e.fecha)}</span>
        {anulada ? (
          <Chip tono="neutro" icono="cerrar">
            {t.ficha.anulada}
          </Chip>
        ) : null}
      </div>
      <dl className="w-od-entrada__datos">
        {e.diagnostico ? (
          <div>
            <dt>{t.ficha.diagnostico}</dt>
            <dd>{e.diagnostico}</dd>
          </div>
        ) : null}
        {e.tratamiento ? (
          <div>
            <dt>{t.ficha.tratamiento}</dt>
            <dd>{e.tratamiento}</dd>
          </div>
        ) : null}
        {e.nota ? (
          <div>
            <dt>{t.ficha.nota}</dt>
            <dd>{e.nota}</dd>
          </div>
        ) : null}
      </dl>
      {e.profesional ? (
        <p className="w-secundario">{t.ficha.profesional(e.profesional.nombre)}</p>
      ) : null}
      <p className="w-secundario">
        {t.ficha.registro(e.registradaPor, formatoFechaHora(e.registradaEn, zona))}
      </p>
      {e.anulacion ? (
        <p className="w-secundario">
          {t.ficha.anuladaDetalle(e.anulacion.motivo, e.anulacion.por)}
        </p>
      ) : null}
      {puedeAnular && !anulada ? (
        anulando ? (
          <AnularEntrada pid={pid} fdi={fdi} entrada={e} alTerminar={() => setAnulando(false)} />
        ) : (
          <Boton
            variante="fantasma"
            icono="cerrar"
            aria-label={t.ficha.anularEntrada(formatoDia(e.fecha))}
            onClick={() => setAnulando(true)}
          >
            {t.ficha.anular}
          </Boton>
        )
      ) : null}
    </li>
  );
}

function AnularEntrada({
  pid,
  fdi,
  entrada,
  alTerminar,
}: {
  pid: string;
  fdi: number;
  entrada: EntradaHistorialDiente;
  alTerminar: () => void;
}): ReactElement {
  const t = useTextos().odontograma;
  const anular = useAnularHistorial(pid, fdi);
  const unico = useEnvioUnico();
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function enviar(ev: FormEvent) {
    ev.preventDefault();
    const limpio = motivo.trim();
    if (limpio.length < 3) {
      setError(t.ficha.motivoCorto);
      return;
    }
    if (limpio.length > 300) {
      setError(t.ficha.largo(300));
      return;
    }
    setError(null);
    const r = await unico(() =>
      anular.mutateAsync({ id: entrada.id, datos: { motivo: limpio } }).catch(() => null),
    );
    if (r) alTerminar();
  }

  return (
    <form className="w-od-anular" onSubmit={(ev) => void enviar(ev)} noValidate>
      <Campo
        etiqueta={t.ficha.motivo}
        tipo="textarea"
        rows={2}
        value={motivo}
        maxLength={300}
        error={error ?? undefined}
        onChange={(ev) => setMotivo(ev.target.value)}
      />
      {anular.isError ? <MensajeError error={anular.error} /> : null}
      <div className="w-od-acciones">
        <Boton type="submit" variante="peligro" cargando={anular.isPending}>
          {t.ficha.confirmarAnular}
        </Boton>
        <Boton variante="secundario" onClick={alTerminar}>
          {t.ficha.cancelar}
        </Boton>
      </div>
    </form>
  );
}

function AgregarHistorial({ pid, fdi }: { pid: string; fdi: number }): ReactElement {
  const t = useTextos().odontograma;
  const { sesion } = useSesionLista();
  const zona = sesion.clinica.zonaHoraria;
  const agregar = useAgregarHistorial(pid, fdi);
  const diagnosticos = useDiagnosticos();
  const unico = useEnvioUnico();
  const idTitulo = useId();
  const idLista = useId();
  const [hoy] = useState(() => diaEnZona(zona));
  const [fecha, setFecha] = useState(hoy);
  const [diagnostico, setDiagnostico] = useState('');
  const [tratamiento, setTratamiento] = useState('');
  const [nota, setNota] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [listo, setListo] = useState(false);

  function validar(): Record<string, string> {
    const e: Record<string, string> = {};
    if (!diagnostico.trim() && !tratamiento.trim() && !nota.trim())
      e['diagnostico'] = t.ficha.faltaAlgo;
    if (diagnostico.trim().length > MAX.diagnostico)
      e['diagnostico'] = t.ficha.largo(MAX.diagnostico);
    if (tratamiento.trim().length > MAX.tratamiento)
      e['tratamiento'] = t.ficha.largo(MAX.tratamiento);
    if (nota.trim().length > MAX.nota) e['nota'] = t.ficha.largo(MAX.nota);
    if (fecha && fecha > hoy) e['fecha'] = t.ficha.fechaFutura;
    return e;
  }

  async function enviar(ev: FormEvent) {
    ev.preventDefault();
    setListo(false);
    const e = validar();
    setErrores(e);
    if (Object.keys(e).length) return;
    const r = await unico(() =>
      agregar
        .mutateAsync({
          fecha: fecha || null,
          diagnostico: diagnostico.trim() || null,
          tratamiento: tratamiento.trim() || null,
          nota: nota.trim() || null,
          profesionalId: null,
          turnoId: null,
        })
        .catch((err: unknown) => {
          if (err instanceof ErrorConecta && err.detalles.length)
            setErrores(Object.fromEntries(err.detalles.map((d) => [d.campo, d.mensaje])));
          return null;
        }),
    );
    if (r) {
      setDiagnostico('');
      setTratamiento('');
      setNota('');
      setFecha(hoy);
      setListo(true);
    }
  }

  const sugerencias = diagnosticos.data?.diagnosticos ?? [];
  return (
    <form
      className="w-od-agregar"
      aria-labelledby={idTitulo}
      onSubmit={(ev) => void enviar(ev)}
      noValidate
    >
      <h4 id={idTitulo} className="w-od-seccion__subtitulo">
        {t.ficha.agregar}
      </h4>
      <Campo
        etiqueta={t.ficha.fecha}
        tipo="date"
        value={fecha}
        max={hoy}
        error={errores['fecha']}
        onChange={(ev) => setFecha(ev.target.value)}
      />
      <Campo
        etiqueta={t.ficha.diagnostico}
        value={diagnostico}
        list={idLista}
        maxLength={MAX.diagnostico}
        ayuda={sugerencias.length ? t.ficha.diagnosticoAyuda : undefined}
        error={errores['diagnostico']}
        onChange={(ev) => setDiagnostico(ev.target.value)}
      />
      <datalist id={idLista}>
        {sugerencias.map((d) => (
          <option key={d} value={d} />
        ))}
      </datalist>
      <Campo
        etiqueta={t.ficha.tratamiento}
        value={tratamiento}
        maxLength={MAX.tratamiento}
        error={errores['tratamiento']}
        onChange={(ev) => setTratamiento(ev.target.value)}
      />
      <Campo
        etiqueta={t.ficha.nota}
        tipo="textarea"
        rows={3}
        value={nota}
        maxLength={MAX.nota}
        error={errores['nota']}
        onChange={(ev) => setNota(ev.target.value)}
      />
      {agregar.isError && !Object.keys(errores).length ? (
        <MensajeError error={agregar.error} />
      ) : null}
      {listo ? (
        <p className="w-od-nota" role="status">
          <Icono nombre="check" tamano={18} />
          <span>{t.ficha.entradaGuardada}</span>
        </p>
      ) : null}
      <Boton type="submit" variante="secundario" icono="check" cargando={agregar.isPending}>
        {t.ficha.guardarEntrada}
      </Boton>
    </form>
  );
}
