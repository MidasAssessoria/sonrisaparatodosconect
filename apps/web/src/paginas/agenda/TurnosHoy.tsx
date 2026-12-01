import type { Turno } from '@conecta/shared';
import { Boton, EstadoVacio, Icono, TarjetaMetrica } from '@conecta/ui';
import { useNavigate } from 'react-router';
import { Esqueleto, MensajeError } from '../../componentes/estados.js';
import { useEnvioUnico } from '../../componentes/useEnvioUnico.js';
import { useTextos } from '../../i18n/idioma.js';
import { useSesionLista } from '../../sesion/ProveedorSesion.js';
import { diaEnZona } from '../../utilidades/fechas.js';
import './agenda.css';
import { useAccionesTurno, useAgenda, useAhora, useSedeAgenda } from './consultas.js';
import { ChipEstadoTurno, ChipOnline, siguienteEstado } from './estados.js';
import { diaDe, minutosATexto, minutosDelDia } from './tiempo.js';

/**
 * Inicio v1: «Turnos de hoy» de la sede activa (o de todas) con el botón que avanza un paso
 * (Confirmar → Pasar a sala → Marcar atendida). «Hoy» es el día de la zona de la clínica. Solo se
 * muestra con `agenda:ver`; el botón, con `agenda:editar`. Sin «Cobrar» hasta que llegue Caja.
 */
export function TurnosHoy() {
  const t = useTextos();
  const { sesion, puede } = useSesionLista();
  const navegar = useNavigate();
  const zona = sesion.clinica.zonaHoraria;
  const ahora = useAhora();
  const hoy = diaEnZona(zona, ahora);
  const sede = useSedeAgenda();
  const agenda = useAgenda(hoy, hoy, sede.sedeId, sede.habilitada);
  const { cambiarEstado } = useAccionesTurno();
  const enviarUnaVez = useEnvioUnico();
  const puedeEditar = puede('agenda', 'editar');
  const conSedes = sede.todas && sesion.sedes.length > 1;

  const turnos = (agenda.data?.turnos ?? [])
    .filter((tu) => tu.estado !== 'cancelada' && diaDe(tu.inicio, zona) === hoy)
    .sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio));
  const atendidos = turnos.filter((tu) => tu.estado === 'atendida').length;
  const porAtender = turnos.filter((tu) => siguienteEstado(tu.estado) !== null).length;

  const avanzar = (tu: Turno) => {
    const estado = siguienteEstado(tu.estado);
    if (!estado) return;
    void enviarUnaVez(() =>
      cambiarEstado.mutateAsync({ id: tu.id, datos: { estado, motivo: null } }),
    ).catch(() => undefined);
  };
  const abrir = (tu: Turno) => void navegar(`/agenda?turno=${encodeURIComponent(tu.id)}`);

  let cuerpo;
  if (!sede.habilitada) {
    cuerpo = <p className="w-secundario">{t.inicio.elegiSede}</p>;
  } else if (agenda.isPending) {
    cuerpo = <Esqueleto filas={3} etiqueta={t.agenda.cargando} />;
  } else if (agenda.isError) {
    cuerpo = <MensajeError error={agenda.error} onReintentar={() => void agenda.refetch()} />;
  } else if (turnos.length === 0) {
    cuerpo = (
      <EstadoVacio
        titulo={t.inicio.sinTurnosHoy}
        texto={t.inicio.sinTurnosHoyTexto}
        ilustracion={false}
      />
    );
  } else {
    cuerpo = (
      <ul className="w-hoy" aria-label={t.inicio.turnosHoy}>
        {turnos.map((tu) => {
          const siguiente = siguienteEstado(tu.estado);
          const hora = minutosATexto(minutosDelDia(tu.inicio, zona));
          return (
            <li key={tu.id} className="w-hoy__fila">
              <span className="w-hoy__hora">{hora}</span>
              <button type="button" className="w-hoy__paciente" onClick={() => abrir(tu)}>
                {tu.paciente.conAlerta ? (
                  <Icono
                    nombre="alerta"
                    tamano={16}
                    titulo={t.agenda.conAlerta}
                    className="w-turno__alerta"
                  />
                ) : null}
                <strong>{tu.paciente.nombre}</strong>
              </button>
              <span className="w-hoy__dato">
                {tu.tratamiento?.nombre ?? t.agenda.sinTratamiento}
              </span>
              <span className="w-hoy__dato w-secundario">
                {[
                  tu.profesional.nombre,
                  tu.sillon?.nombre,
                  conSedes ? sesion.sedes.find((s) => s.id === tu.sedeId)?.nombre : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <span className="w-hoy__estado">
                <ChipEstadoTurno estado={tu.estado} />
                {tu.origen === 'online' ? <ChipOnline /> : null}
              </span>
              <span className="w-hoy__accion">
                {puedeEditar && siguiente ? (
                  <Boton
                    variante="secundario"
                    aria-label={t.agenda.avanzarAria(
                      t.agenda.avanzar[siguiente],
                      tu.paciente.nombre,
                    )}
                    cargando={cambiarEstado.isPending && cambiarEstado.variables?.id === tu.id}
                    onClick={() => avanzar(tu)}
                  >
                    {t.agenda.avanzar[siguiente]}
                  </Boton>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <section className="w-seccion w-turnos-hoy" aria-labelledby="w-inicio-turnos">
      <div className="w-tarjeta__cabecera">
        <h2 id="w-inicio-turnos" className="w-seccion__titulo">
          {t.inicio.turnosHoy}
        </h2>
        <Boton variante="secundario" icono="agenda" onClick={() => void navegar('/agenda')}>
          {t.inicio.verAgenda}
        </Boton>
      </div>
      {sede.habilitada && agenda.data ? (
        <TarjetaMetrica
          etiqueta={t.inicio.turnosHoy}
          icono="agenda"
          valor={turnos.length}
          cambio={t.inicio.resumenHoy(atendidos, porAtender)}
        />
      ) : null}
      {cambiarEstado.isError ? <MensajeError error={cambiarEstado.error} /> : null}
      {cuerpo}
    </section>
  );
}
