import {
  cambiarEstadoTurnoSchema,
  cancelarTurnoSchema,
  type EstadoTurno,
  type Turno,
  type TurnoDetalle,
} from '@conecta/shared';
import { AlertaClinica, Boton, Campo, HojaInferior } from '@conecta/ui';
import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Esqueleto, MensajeError } from '../../componentes/estados.js';
import { useEnvioUnico } from '../../componentes/useEnvioUnico.js';
import { useTextos } from '../../i18n/idioma.js';
import { useSesionLista } from '../../sesion/ProveedorSesion.js';
import { formatoFechaHora } from '../../utilidades/fechas.js';
import { textoAlertaMedica } from '../pacientes/formato.js';
import { useAccionesTurno, useTurno } from './consultas.js';
import {
  ChipEstadoTurno,
  ChipOnline,
  esModificable,
  type EstadoAvance,
  esRetroceso,
  estaEnCurso,
  puedeMarcarAusente,
  RECORRIDO,
  siguienteEstado,
} from './estados.js';
import { diaDe, minutosATexto, minutosDelDia, textoDia } from './tiempo.js';

type Modo = 'ver' | 'estado' | 'ausente' | 'cancelar';

/**
 * Detalle del turno en una hoja: datos, alertas del paciente, registro de estados y lo que se
 * puede hacer según el estado y los permisos. Marcar atendida no cobra: el cobro llega con Caja
 * (Sprint 9), así que todavía no hay «Cobrar».
 */
export function DetalleTurno({
  turnoId,
  zona,
  ahora,
  onCerrar,
  onMover,
}: {
  turnoId: string;
  zona: string;
  ahora: Date;
  onCerrar: () => void;
  onMover: (turno: Turno) => void;
}) {
  const t = useTextos().agenda;
  const consulta = useTurno(turnoId);
  const [modo, setModo] = useState<Modo>('ver');
  const detalle = consulta.data;

  return (
    <HojaInferior
      abierta
      titulo={detalle ? detalle.paciente.nombre : t.detalle}
      onCerrar={onCerrar}
      className="w-hoja-turno"
    >
      {consulta.isPending ? (
        <Esqueleto filas={4} etiqueta={t.cargando} />
      ) : consulta.isError || !detalle ? (
        <MensajeError error={consulta.error} onReintentar={() => void consulta.refetch()} />
      ) : modo === 'ver' ? (
        <VistaTurno
          turno={detalle}
          zona={zona}
          ahora={ahora}
          onModo={setModo}
          onMover={() => onMover(detalle)}
        />
      ) : (
        <CambioTurno turno={detalle} modo={modo} onVolver={() => setModo('ver')} />
      )}
    </HojaInferior>
  );
}

function VistaTurno({
  turno,
  zona,
  ahora,
  onModo,
  onMover,
}: {
  turno: TurnoDetalle;
  zona: string;
  ahora: Date;
  onModo: (m: Modo) => void;
  onMover: () => void;
}) {
  const t = useTextos().agenda;
  const { puede, sesion } = useSesionLista();
  const navegar = useNavigate();
  const { cambiarEstado } = useAccionesTurno();
  const enviarUnaVez = useEnvioUnico();
  const siguiente = siguienteEstado(turno.estado);
  const puedeEditar = puede('agenda', 'editar');
  const sede = sesion.sedes.find((s) => s.id === turno.sedeId)?.nombre ?? t.sinDato;
  const desde = minutosATexto(minutosDelDia(turno.inicio, zona));
  const hasta = minutosATexto(minutosDelDia(turno.fin, zona));

  const alertas = turno.alertas.map((a) => ({
    tipo: a.tipo,
    texto: textoAlertaMedica(a),
    origen: a.origen === 'anamnesis' ? t.deLaAnamnesis : undefined,
  }));

  const datos: [string, string][] = [
    [
      t.cuando,
      `${textoDia(diaDe(turno.inicio, zona))} · ${t.deHasta(desde, hasta)} (${t.minutos(turno.duracionMin)})`,
    ],
    [t.profesional, turno.profesional.nombre],
    [t.sede, sede],
    [t.sillon, turno.sillon?.nombre ?? t.sinSillon],
    [t.tratamiento, turno.tratamiento?.nombre ?? t.sinTratamiento],
    [t.telefono, turno.paciente.telefono ?? t.sinDato],
    [t.origen, t.origenes[turno.origen]],
    ...(turno.creadoPor ? [[t.creadoPor, turno.creadoPor] as [string, string]] : []),
    ...(turno.nota ? [[t.nota, turno.nota] as [string, string]] : []),
  ];

  async function avanzar(estado: EstadoAvance) {
    await enviarUnaVez(() =>
      cambiarEstado.mutateAsync({ id: turno.id, datos: { estado, motivo: null } }),
    ).catch(() => undefined);
  }

  return (
    <div className="w-detalle-turno">
      <div className="w-botonera">
        <ChipEstadoTurno estado={turno.estado} />
        {turno.origen === 'online' ? <ChipOnline /> : null}
      </div>

      {alertas.length ? (
        <AlertaClinica alertas={alertas} etiqueta={t.alertas} compacta={false} />
      ) : null}

      {turno.cancelacion ? (
        <p className="w-secundario">{t.cancelado(turno.cancelacion.motivo)}</p>
      ) : null}

      <dl className="w-datos w-datos--turno">
        {datos.map(([dt, dd]) => (
          <div key={dt}>
            <dt>{dt}</dt>
            <dd>{dd}</dd>
          </div>
        ))}
      </dl>

      {cambiarEstado.isError ? <MensajeError error={cambiarEstado.error} /> : null}

      <div className="w-botonera w-detalle-turno__acciones">
        {puedeEditar && siguiente ? (
          <Boton
            variante="primario"
            cargando={cambiarEstado.isPending}
            onClick={() => void avanzar(siguiente)}
          >
            {t.avanzar[siguiente]}
          </Boton>
        ) : null}
        {puedeEditar && estaEnCurso(turno.estado) ? (
          <Boton variante="secundario" onClick={() => onModo('estado')}>
            {t.cambiarEstado}
          </Boton>
        ) : null}
        {puedeEditar && puedeMarcarAusente(turno, ahora) ? (
          <Boton variante="secundario" icono="alerta" onClick={() => onModo('ausente')}>
            {t.ausente}
          </Boton>
        ) : null}
        {puedeEditar && esModificable(turno.estado) ? (
          <Boton variante="secundario" icono="agenda" onClick={onMover}>
            {t.mover}
          </Boton>
        ) : null}
        {puede('pacientes', 'ver') ? (
          <Boton
            variante="secundario"
            icono="pacientes"
            onClick={() => void navegar(`/pacientes/${turno.paciente.id}`)}
          >
            {t.irAFicha}
          </Boton>
        ) : null}
        {puede('agenda', 'anular') && esModificable(turno.estado) ? (
          <Boton variante="peligro" onClick={() => onModo('cancelar')}>
            {t.cancelar}
          </Boton>
        ) : null}
      </div>

      <section className="w-seccion" aria-labelledby="w-registro-estados">
        <h3 id="w-registro-estados" className="w-seccion__titulo">
          {t.registro}
        </h3>
        <ol className="w-registro">
          {turno.estados.map((c, i) => (
            <li key={i} className="w-registro__fila">
              <span>
                {c.estadoAnterior
                  ? t.registroCambio(t.estados[c.estadoAnterior], t.estados[c.estadoNuevo])
                  : t.registroAlta(t.estados[c.estadoNuevo])}
              </span>
              <span className="w-secundario">
                {t.registroPor(c.por ?? t.sinDato, formatoFechaHora(c.en, zona, ahora))}
              </span>
              {c.motivo ? <span className="w-secundario">{t.motivoRegistro(c.motivo)}</span> : null}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

/** Cambiar a cualquier estado del recorrido, marcar ausente o cancelar. */
function CambioTurno({
  turno,
  modo,
  onVolver,
}: {
  turno: TurnoDetalle;
  modo: Exclude<Modo, 'ver'>;
  onVolver: () => void;
}) {
  const t = useTextos().agenda;
  const idForm = useId();
  const { cambiarEstado, cancelar } = useAccionesTurno();
  const enviarUnaVez = useEnvioUnico();
  const opciones = RECORRIDO.filter((e) => e !== turno.estado);
  const [elegido, setElegido] = useState<EstadoTurno | null>(null);
  const [motivo, setMotivo] = useState('');
  const [errorMotivo, setErrorMotivo] = useState<string | null>(null);
  const pideMotivo =
    modo === 'cancelar' || (modo === 'estado' && !!elegido && esRetroceso(turno.estado, elegido));
  const mutacion = modo === 'cancelar' ? cancelar : cambiarEstado;

  async function enviar(e: FormEvent) {
    e.preventDefault();
    setErrorMotivo(null);
    try {
      if (modo === 'cancelar') {
        const r = cancelarTurnoSchema.safeParse({ motivo });
        if (!r.success) {
          setErrorMotivo(r.error.issues[0]?.message ?? t.faltaMotivo);
          return;
        }
        await enviarUnaVez(() => cancelar.mutateAsync({ id: turno.id, baja: r.data }));
      } else if (modo === 'ausente') {
        await enviarUnaVez(() =>
          cambiarEstado.mutateAsync({ id: turno.id, datos: { estado: 'ausente', motivo: null } }),
        );
      } else {
        if (!elegido || elegido === 'cancelada') return;
        const r = cambiarEstadoTurnoSchema.safeParse({
          estado: elegido,
          motivo: pideMotivo ? motivo : null,
        });
        if (!r.success) {
          setErrorMotivo(t.faltaMotivo);
          return;
        }
        await enviarUnaVez(() => cambiarEstado.mutateAsync({ id: turno.id, datos: r.data }));
      }
      onVolver();
    } catch {
      // El error queda en la mutación y se muestra abajo.
    }
  }

  const titulo =
    modo === 'cancelar' ? t.cancelar : modo === 'ausente' ? t.ausenteTitulo : t.cambiarEstado;
  const confirmar =
    modo === 'cancelar'
      ? t.confirmarCancelacion
      : modo === 'ausente'
        ? t.ausenteConfirmar
        : t.guardarEstado;

  return (
    <form id={idForm} className="w-formulario" onSubmit={(e) => void enviar(e)} noValidate>
      <h3 className="w-seccion__titulo">{titulo}</h3>
      {modo === 'cancelar' ? <p>{t.cancelarTexto}</p> : null}
      {modo === 'ausente' ? <p>{t.ausenteTexto}</p> : null}
      {modo === 'estado' ? (
        <fieldset className="w-grupo-casillas">
          <legend className="w-grupo-casillas__leyenda">{t.elegiEstado}</legend>
          {opciones.map((e) => (
            <label key={e} className="w-casilla">
              <input
                type="radio"
                name={`${idForm}-estado`}
                value={e}
                checked={elegido === e}
                onChange={() => setElegido(e)}
              />
              <span className="w-casilla__texto">
                <ChipEstadoTurno estado={e} />
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {modo === 'estado' && pideMotivo ? <p className="w-secundario">{t.volverAtras}</p> : null}
      {pideMotivo ? (
        <Campo
          etiqueta={modo === 'cancelar' ? t.motivoCancelacion : t.motivoRetroceso}
          tipo="textarea"
          requerido
          maxLength={300}
          value={motivo}
          onChange={(e) => setMotivo(e.target.value)}
          error={errorMotivo}
        />
      ) : null}
      {mutacion.isError ? <MensajeError error={mutacion.error} /> : null}
      <div className="w-botonera">
        <Boton variante="secundario" onClick={onVolver}>
          {t.volver}
        </Boton>
        <Boton
          type="submit"
          variante={modo === 'estado' ? 'primario' : 'peligro'}
          cargando={mutacion.isPending}
          disabled={modo === 'estado' && !elegido}
        >
          {confirmar}
        </Boton>
      </div>
    </form>
  );
}
