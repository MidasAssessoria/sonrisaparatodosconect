import type { OpcionesAgenda, PacienteResumen, Turno } from '@conecta/shared';
import { Avatar, Boton, Campo, HojaInferior, Icono } from '@conecta/ui';
import { useId, useState, type FormEvent } from 'react';
import type { CambiosTurno, NuevoTurno } from '../../api/cliente.js';
import { ErrorConecta, ErrorPacienteOcupado } from '../../api/errores.js';
import { AvisoPersistente, MensajeError } from '../../componentes/estados.js';
import { useEnvioUnico } from '../../componentes/useEnvioUnico.js';
import { useTextos } from '../../i18n/idioma.js';
import { useSesionLista } from '../../sesion/ProveedorSesion.js';
import { textoMinutos } from '../catalogos/formato.js';
import { MINIMO_BUSCADOR, useBuscarPacientes } from '../pacientes/consultas.js';
import { metaPaciente, nombreCompleto } from '../pacientes/formato.js';
import '../pacientes/pacientes.css';
import { useAccionesTurno, useDisponibilidad } from './consultas.js';
import {
  diaDe,
  horaAMinutos,
  inicioTramoEnCurso,
  instanteDe,
  minutosAHora,
  minutosATexto,
  minutosDelDia,
  redondearA15,
} from './tiempo.js';

/** Lo que se carga al abrir «Nuevo turno» (desde un hueco de la grilla o desde el botón). */
export interface InicialTurno {
  fecha: string;
  /** «09:30». */
  hora?: string | undefined;
  profesionalId?: string | undefined;
  /** `null` = «Todas»: la API deduce la sede. */
  sedeId?: string | null | undefined;
  sillonId?: string | null | undefined;
}

export type ModoFormulario =
  { modo: 'nuevo'; inicial: InicialTurno } | { modo: 'mover'; turno: Turno };

const DURACIONES = Array.from({ length: 32 }, (_, i) => (i + 1) * 15);

type CampoError =
  | 'paciente'
  | 'profesional'
  | 'sede'
  | 'tratamiento'
  | 'duracion'
  | 'fecha'
  | 'hora'
  | 'sillon'
  | 'nota';

const CAMPO_API: Record<string, CampoError> = {
  pacienteId: 'paciente',
  profesionalId: 'profesional',
  sedeId: 'sede',
  tratamientoId: 'tratamiento',
  duracionMin: 'duracion',
  inicio: 'hora',
  sillonId: 'sillon',
  nota: 'nota',
};

interface Valores {
  paciente: { id: string; nombre: string } | null;
  profesionalId: string;
  /** '' = que la API la deduzca («Todas»). */
  sedeId: string;
  tratamientoId: string;
  duracion: number;
  fecha: string;
  hora: string;
  sillonId: string;
  /**
   * ¿La persona eligió el sillón a mano? Al mover, sin tocarlo no se manda la clave (la API lo
   * ajusta sola al tramo nuevo); `null` («El del profesional») = el fijo del tramo nuevo.
   */
  sillonTocado: boolean;
  nota: string;
}

function valoresIniciales(m: ModoFormulario, sedeActiva: string | null, zona: string): Valores {
  if (m.modo === 'mover') {
    const t = m.turno;
    return {
      paciente: { id: t.paciente.id, nombre: t.paciente.nombre },
      profesionalId: t.profesional.id,
      sedeId: t.sedeId,
      tratamientoId: t.tratamiento?.id ?? '',
      duracion: t.duracionMin,
      fecha: diaDe(t.inicio, zona),
      hora: minutosAHora(minutosDelDia(t.inicio, zona)),
      sillonId: t.sillon?.id ?? '',
      sillonTocado: false,
      nota: t.nota ?? '',
    };
  }
  const i = m.inicial;
  return {
    paciente: null,
    profesionalId: i.profesionalId ?? '',
    sedeId: (i.sedeId === undefined ? sedeActiva : i.sedeId) ?? '',
    tratamientoId: '',
    duracion: 30,
    fecha: i.fecha,
    hora: i.hora ?? '',
    sillonId: i.sillonId ?? '',
    sillonTocado: false,
    nota: '',
  };
}

/**
 * «Nuevo turno» y «Mover turno»: el mismo formulario; mover manda `PATCH` solo con lo que cambió.
 * Muestra los horarios libres del día (`GET /disponibilidad`) y avisa antes de mandar si la hora
 * elegida no está libre; la que decide es la API (409 de superposición o de paciente ocupado).
 */
export function FormularioTurno({
  modo,
  opciones,
  sedeActiva,
  zona,
  ahora,
  onCerrar,
  onGuardado,
}: {
  modo: ModoFormulario;
  opciones: OpcionesAgenda;
  /** Sede del selector; `null` = «Todas». */
  sedeActiva: string | null;
  zona: string;
  ahora: Date;
  onCerrar: () => void;
  onGuardado: (turno: Turno, modo: ModoFormulario['modo']) => void;
}) {
  const t = useTextos().agenda;
  const tp = useTextos().pacientes;
  const { puede } = useSesionLista();
  const idForm = useId();
  const { crear, editar } = useAccionesTurno();
  const enviarUnaVez = useEnvioUnico();
  const [v, setV] = useState<Valores>(() => valoresIniciales(modo, sedeActiva, zona));
  const [errores, setErrores] = useState<Partial<Record<CampoError, string>>>({});
  const [errorGeneral, setErrorGeneral] = useState<unknown>(null);
  const [ocupado, setOcupado] = useState<ErrorPacienteOcupado | null>(null);
  const moviendo = modo.modo === 'mover';
  const original = moviendo ? valoresIniciales(modo, sedeActiva, zona) : null;

  const cambiar = (parcial: Partial<Valores>) => {
    setV((previo) => ({ ...previo, ...parcial }));
    setOcupado(null);
    setErrores((previos) => {
      const quedan = { ...previos };
      for (const k of Object.keys(parcial)) {
        const campo = (k === 'paciente' ? 'paciente' : k.replace(/Id$/, '')) as CampoError;
        delete quedan[campo];
      }
      return quedan;
    });
  };

  const sedes = opciones.sedes;
  const sedeElegida = sedes.find((s) => s.id === v.sedeId);
  const profesional = opciones.profesionales.find((p) => p.id === v.profesionalId);
  const tratamiento = opciones.tratamientos.find((x) => x.id === v.tratamientoId);
  const horaMin = /^\d{2}:\d{2}$/.test(v.hora) ? horaAMinutos(v.hora) : null;

  // Horarios libres del día para el profesional elegido. Al mover, el propio turno no cuenta como
  // ocupado (`excluirTurnoId`): correrlo dentro de su hueco no es «no hay lugar».
  const consulta =
    v.fecha && v.profesionalId
      ? {
          fecha: v.fecha,
          duracionMin: v.duracion,
          profesionalId: v.profesionalId,
          ...(v.sedeId ? { sedeId: v.sedeId } : {}),
          ...(modo.modo === 'mover' ? { excluirTurnoId: modo.turno.id } : {}),
          // Un sillón elegido a mano también resta sus turnos (si no, se dice «libre» y llega 409).
          ...(v.sedeId && v.sillonTocado && v.sillonId ? { sillonId: v.sillonId } : {}),
        }
      : null;
  const disponibilidad = useDisponibilidad(consulta);
  const libres = [
    ...new Set(
      (disponibilidad.data?.huecos ?? [])
        .filter((h) => h.profesionalId === v.profesionalId && diaDe(h.inicio, zona) === v.fecha)
        .map((h) => minutosDelDia(h.inicio, zona)),
    ),
  ].sort((a, b) => a - b);
  const avisoHora =
    horaMin === null || !disponibilidad.data
      ? null
      : libres.includes(horaMin)
        ? 'libre'
        : 'ocupada';

  function validar(): string | null {
    const e: Partial<Record<CampoError, string>> = {};
    if (!v.paciente) e.paciente = t.faltaPaciente;
    if (!v.profesionalId) e.profesional = t.faltaProfesional;
    if (!v.fecha) e.fecha = t.faltaFecha;
    if (horaMin === null) e.hora = t.faltaHora;
    else if (horaMin % 15 !== 0) e.hora = t.horaPasos;
    let inicio: string | null = null;
    if (!e.fecha && !e.hora && horaMin !== null) {
      inicio = instanteDe(v.fecha, horaMin, zona);
      const cambioHorario = !original || original.fecha !== v.fecha || original.hora !== v.hora;
      if (cambioHorario && Date.parse(inicio) < inicioTramoEnCurso(ahora)) e.hora = t.enElPasado;
    }
    setErrores(e);
    return Object.keys(e).length ? null : inicio;
  }

  async function guardar(confirmarPacienteOcupado: boolean) {
    const inicio = validar();
    if (!inicio || !v.paciente) return;
    setErrorGeneral(null);
    setOcupado(null);
    try {
      let turno: Turno | undefined;
      if (modo.modo === 'nuevo') {
        const cuerpo: NuevoTurno = {
          sedeId: v.sedeId || null,
          pacienteId: v.paciente.id,
          profesionalId: v.profesionalId,
          tratamientoId: v.tratamientoId || null,
          sillonId: v.sedeId && v.sillonId ? v.sillonId : null,
          inicio,
          duracionMin: v.duracion,
          nota: v.nota.trim() || null,
          confirmarPacienteOcupado,
        };
        turno = await enviarUnaVez(() => crear.mutateAsync(cuerpo));
      } else {
        const o = modo.turno;
        const cambios: CambiosTurno = {};
        if (v.profesionalId !== o.profesional.id) cambios.profesionalId = v.profesionalId;
        if (v.sedeId && v.sedeId !== o.sedeId) cambios.sedeId = v.sedeId;
        if ((v.tratamientoId || null) !== (o.tratamiento?.id ?? null))
          cambios.tratamientoId = v.tratamientoId || null;
        if (v.sillonTocado && (v.sillonId || null) !== (o.sillon?.id ?? null))
          cambios.sillonId = v.sillonId || null;
        if (Date.parse(inicio) !== Date.parse(o.inicio)) cambios.inicio = inicio;
        if (v.duracion !== o.duracionMin) cambios.duracionMin = v.duracion;
        if ((v.nota.trim() || null) !== (o.nota ?? null)) cambios.nota = v.nota.trim() || null;
        if (Object.keys(cambios).length === 0) {
          onCerrar();
          return;
        }
        if (confirmarPacienteOcupado) cambios.confirmarPacienteOcupado = true;
        turno = await enviarUnaVez(() => editar.mutateAsync({ id: o.id, datos: cambios }));
      }
      if (turno) onGuardado(turno, modo.modo);
    } catch (e) {
      if (e instanceof ErrorPacienteOcupado) {
        setOcupado(e);
        return;
      }
      if (e instanceof ErrorConecta && e.codigo === 'datos_invalidos' && e.detalles.length) {
        const porCampo: Partial<Record<CampoError, string>> = {};
        const sueltos: string[] = [];
        for (const d of e.detalles) {
          const campo = CAMPO_API[d.campo];
          if (campo) porCampo[campo] = d.mensaje;
          else sueltos.push(d.mensaje);
        }
        setErrores(porCampo);
        setErrorGeneral(new ErrorConecta(e.codigo, sueltos[0] ?? t.revisar, { estado: e.estado }));
        return;
      }
      setErrorGeneral(e);
    }
  }

  function enviar(e: FormEvent) {
    e.preventDefault();
    void guardar(false);
  }

  const enviando = crear.isPending || editar.isPending;
  const existente = ocupado?.existente ?? null;
  const textoOcupado = existente
    ? t.pacienteOcupado(
        existente.paciente.nombre,
        existente.profesional.nombre,
        minutosATexto(minutosDelDia(existente.inicio, zona)),
        minutosATexto(minutosDelDia(existente.fin, zona)),
      )
    : null;

  return (
    <HojaInferior
      abierta
      titulo={moviendo ? t.moverTurno : t.nuevoTurno}
      onCerrar={onCerrar}
      className="w-hoja-turno"
      acciones={
        <>
          <Boton variante="secundario" onClick={onCerrar}>
            {t.volver}
          </Boton>
          <Boton type="submit" form={idForm} variante="primario" cargando={enviando}>
            {moviendo ? t.guardarCambios : t.guardarTurno}
          </Boton>
        </>
      }
    >
      <form id={idForm} className="w-formulario" onSubmit={enviar} noValidate>
        {moviendo ? (
          <p className="w-turno-form__paciente">
            <Avatar nombre={v.paciente?.nombre ?? ''} tamano="sm" decorativo />
            <strong>{v.paciente?.nombre}</strong>
          </p>
        ) : (
          <ElegirPaciente
            elegido={v.paciente}
            onElegir={(p) => cambiar({ paciente: p })}
            error={errores.paciente}
            permitido={puede('pacientes', 'ver')}
            textos={{ ...t, meta: (p: PacienteResumen) => metaPaciente(tp, p) }}
          />
        )}

        <Campo
          etiqueta={t.profesional}
          tipo="select"
          requerido
          value={v.profesionalId}
          opciones={[
            ...(v.profesionalId ? [] : [{ valor: '', texto: t.elegiProfesional }]),
            ...opciones.profesionales.map((p) => ({
              valor: p.id,
              texto: p.especialidad ? `${p.nombre} · ${p.especialidad}` : p.nombre,
            })),
          ]}
          onChange={(e) => cambiar({ profesionalId: e.target.value })}
          error={errores.profesional}
        />

        <Campo
          etiqueta={t.sede}
          tipo="select"
          value={v.sedeId}
          opciones={[
            ...(!moviendo && sedeActiva === null ? [{ valor: '', texto: t.sedeDeducida }] : []),
            ...sedes.map((s) => ({ valor: s.id, texto: s.nombre })),
          ]}
          ayuda={v.sedeId ? undefined : t.sedeDeducidaAyuda}
          onChange={(e) => cambiar({ sedeId: e.target.value, sillonId: '', sillonTocado: false })}
          error={errores.sede}
        />

        <Campo
          etiqueta={t.tratamiento}
          tipo="select"
          value={v.tratamientoId}
          opciones={[
            { valor: '', texto: t.sinTratamiento },
            ...opciones.tratamientos.map((x) => ({ valor: x.id, texto: x.nombre })),
          ]}
          onChange={(e) => {
            const elegido = opciones.tratamientos.find((x) => x.id === e.target.value);
            cambiar({
              tratamientoId: e.target.value,
              ...(elegido ? { duracion: redondearA15(elegido.duracionMin) } : {}),
            });
          }}
          error={errores.tratamiento}
        />

        <Campo
          etiqueta={t.duracion}
          tipo="select"
          value={String(v.duracion)}
          opciones={DURACIONES.map((d) => ({ valor: String(d), texto: textoMinutos(d) }))}
          ayuda={
            tratamiento
              ? t.duracionPropuesta(textoMinutos(redondearA15(tratamiento.duracionMin)))
              : undefined
          }
          onChange={(e) => cambiar({ duracion: Number(e.target.value) })}
          error={errores.duracion}
        />

        <div className="w-turno-form__fecha-hora">
          <Campo
            etiqueta={t.fecha}
            tipo="date"
            requerido
            value={v.fecha}
            onChange={(e) => cambiar({ fecha: e.target.value })}
            error={errores.fecha}
          />
          <Campo
            etiqueta={t.hora}
            tipo="time"
            requerido
            step={900}
            value={v.hora}
            onChange={(e) => cambiar({ hora: e.target.value })}
            error={errores.hora}
          />
        </div>

        {consulta ? (
          <section className="w-libres" aria-label={t.libresDe(profesional?.nombre ?? '')}>
            <p className="cn-campo__etiqueta">{t.libresDe(profesional?.nombre ?? '')}</p>
            {disponibilidad.isPending ? (
              <p className="w-secundario" role="status">
                {t.libresCargando}
              </p>
            ) : disponibilidad.isError ? (
              <MensajeError
                error={disponibilidad.error}
                onReintentar={() => void disponibilidad.refetch()}
              />
            ) : libres.length === 0 ? (
              <p className="w-secundario">{t.sinLibres}</p>
            ) : (
              <ul className="w-libres__lista">
                {libres.map((m) => (
                  <li key={m}>
                    <button
                      type="button"
                      className="w-libres__hora"
                      aria-pressed={horaMin === m}
                      aria-label={t.elegirLibre(minutosATexto(m))}
                      onClick={() => cambiar({ hora: minutosAHora(m) })}
                    >
                      {minutosATexto(m)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {avisoHora === 'libre' ? (
              <p className="w-aviso-hora w-aviso-hora--libre" role="status">
                <Icono nombre="check" tamano={18} />
                <span>{t.horaLibre}</span>
              </p>
            ) : avisoHora === 'ocupada' ? (
              <p className="w-aviso-hora w-aviso-hora--ocupada" role="status">
                <Icono nombre="alerta" tamano={18} />
                <span>{t.horaOcupada}</span>
              </p>
            ) : null}
          </section>
        ) : null}

        <Campo
          etiqueta={t.sillon}
          tipo="select"
          value={v.sillonId}
          disabled={!sedeElegida}
          opciones={[
            { valor: '', texto: t.sillonDelProfesional },
            ...(sedeElegida?.sillones ?? []).map((s) => ({ valor: s.id, texto: s.nombre })),
          ]}
          ayuda={sedeElegida ? undefined : t.sillonSinSede}
          onChange={(e) => cambiar({ sillonId: e.target.value, sillonTocado: true })}
          error={errores.sillon}
        />

        <Campo
          etiqueta={t.nota}
          tipo="textarea"
          maxLength={500}
          value={v.nota}
          onChange={(e) => cambiar({ nota: e.target.value })}
          error={errores.nota}
        />

        {ocupado ? (
          <AvisoPersistente
            titulo={ocupado.message}
            texto={textoOcupado}
            accion={
              <Boton variante="primario" cargando={enviando} onClick={() => void guardar(true)}>
                {t.agendarIgual}
              </Boton>
            }
          />
        ) : null}
        {errorGeneral ? <MensajeError error={errorGeneral} /> : null}
      </form>
    </HojaInferior>
  );
}

/** Buscador de pacientes (`GET /buscar`) para elegir a quién se agenda. */
function ElegirPaciente({
  elegido,
  onElegir,
  error,
  permitido,
  textos: t,
}: {
  elegido: { id: string; nombre: string } | null;
  onElegir: (p: { id: string; nombre: string } | null) => void;
  error: string | undefined;
  permitido: boolean;
  textos: {
    paciente: string;
    buscarPaciente: string;
    buscarAyuda: string;
    buscando: string;
    sinResultados: (q: string) => string;
    elegirPaciente: (n: string) => string;
    cambiarPaciente: string;
    sinPermisoPacientes: string;
    meta: (p: PacienteResumen) => string;
  };
}) {
  const [texto, setTexto] = useState('');
  const { resultados, buscando } = useBuscarPacientes(texto, permitido && !elegido);
  const idResultados = useId();

  if (elegido) {
    return (
      <div className="w-turno-form__paciente">
        <Avatar nombre={elegido.nombre} tamano="sm" decorativo />
        <span>
          <span className="cn-campo__etiqueta">{t.paciente}</span> <strong>{elegido.nombre}</strong>
        </span>
        <Boton variante="fantasma" onClick={() => onElegir(null)}>
          {t.cambiarPaciente}
        </Boton>
      </div>
    );
  }
  if (!permitido) {
    return <MensajeError texto={t.sinPermisoPacientes} />;
  }
  const activos = resultados?.filter((p) => p.activo);
  let estado = '';
  if (buscando && !activos) estado = t.buscando;
  else if (!activos) estado = texto.trim().length < MINIMO_BUSCADOR ? t.buscarAyuda : '';
  else if (activos.length === 0) estado = t.sinResultados(texto.trim());

  return (
    <div className="w-campo-buscador">
      <Campo
        etiqueta={t.paciente}
        requerido
        placeholder={t.buscarPaciente}
        value={texto}
        autoComplete="off"
        onChange={(e) => setTexto(e.target.value)}
        error={error}
        aria-controls={activos?.length ? idResultados : undefined}
      />
      {estado ? (
        <p className="w-secundario" role="status">
          {estado}
        </p>
      ) : null}
      {activos?.length ? (
        <ul id={idResultados} className="w-familiar-resultados" aria-label={t.paciente}>
          {activos.map((p) => {
            const nombre = nombreCompleto(p);
            return (
              <li key={p.id}>
                <button
                  type="button"
                  className="w-familiar-opcion"
                  aria-label={t.elegirPaciente(nombre)}
                  onClick={() => onElegir({ id: p.id, nombre })}
                >
                  <Avatar nombre={nombre} tamano="sm" decorativo />
                  <span className="w-familiar-elegido__texto">
                    <strong>{nombre}</strong>
                    <span className="w-secundario">{t.meta(p)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
