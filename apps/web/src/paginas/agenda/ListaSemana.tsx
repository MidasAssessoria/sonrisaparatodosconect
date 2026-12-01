import type { Agenda, Turno } from '@conecta/shared';
import { Icono } from '@conecta/ui';
import { useTextos } from '../../i18n/idioma.js';
import { ChipEstadoTurno, ChipOnline } from './estados.js';
import { diaDe, minutosATexto, minutosDelDia, sumarDias, textoDia } from './tiempo.js';

/** Días que muestra la semana: lunes a sábado, y el domingo si alguna sede abre o hay turnos. */
export function diasDeLaSemana(agenda: Agenda | undefined, lunes: string, zona: string): string[] {
  const dias = Array.from({ length: 6 }, (_, i) => sumarDias(lunes, i));
  const domingo = sumarDias(lunes, 6);
  const abreDomingo =
    !!agenda &&
    (agenda.horarios.some((h) => h.fecha === domingo) ||
      agenda.turnos.some((t) => diaDe(t.inicio, zona) === domingo));
  return abreDomingo ? [...dias, domingo] : dias;
}

/** Semana: una lista de turnos por día. Tocar un turno abre el detalle. */
export function ListaSemana({
  agenda,
  dias,
  hoy,
  zona,
  nombreSede,
  onTurno,
  onDia,
}: {
  agenda: Agenda;
  dias: string[];
  hoy: string;
  zona: string;
  nombreSede: ((id: string) => string) | null;
  onTurno: (turno: Turno) => void;
  onDia: (dia: string) => void;
}) {
  const t = useTextos().agenda;
  return (
    <div className="w-semana">
      {dias.map((dia) => {
        const turnos = agenda.turnos
          .filter((tu) => diaDe(tu.inicio, zona) === dia)
          .sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio));
        const abre = agenda.horarios.some((h) => h.fecha === dia);
        const titulo = textoDia(dia);
        return (
          <section
            key={dia}
            className={`w-semana__dia${dia === hoy ? ' is-hoy' : ''}`}
            aria-label={titulo}
          >
            <h2 className="w-semana__titulo">
              <button type="button" className="w-semana__ir" onClick={() => onDia(dia)}>
                <span>{titulo}</span>
                {dia === hoy ? <span className="w-semana__hoy">{t.hoy}</span> : null}
                <Icono nombre="chevron" tamano={18} />
              </button>
            </h2>
            {turnos.length === 0 ? (
              <p className="w-secundario w-semana__vacio">{abre ? t.sinTurnosDia : t.cerrado}</p>
            ) : (
              <ul className="w-semana__lista">
                {turnos.map((tu) => {
                  const desde = minutosATexto(minutosDelDia(tu.inicio, zona));
                  const hasta = minutosATexto(minutosDelDia(tu.fin, zona));
                  return (
                    <li key={tu.id}>
                      <button
                        type="button"
                        className="w-semana__turno"
                        style={{ borderInlineStartColor: tu.profesional.color }}
                        aria-label={[
                          t.turnoAria(tu.paciente.nombre, desde, hasta, t.estados[tu.estado]),
                          tu.profesional.nombre,
                          tu.paciente.conAlerta ? t.conAlerta : null,
                          tu.origen === 'online' ? t.online : null,
                          nombreSede ? nombreSede(tu.sedeId) : null,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                        onClick={() => onTurno(tu)}
                      >
                        <span className="w-semana__hora">{desde}</span>
                        <span className="w-semana__cuerpo">
                          <span className="w-turno__paciente">
                            {tu.paciente.conAlerta ? (
                              <Icono
                                nombre="alerta"
                                tamano={16}
                                titulo={t.conAlerta}
                                className="w-turno__alerta"
                              />
                            ) : null}
                            {tu.paciente.nombre}
                          </span>
                          <span className="w-secundario">
                            {[
                              tu.profesional.nombre,
                              tu.tratamiento?.nombre,
                              nombreSede ? nombreSede(tu.sedeId) : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </span>
                        <span className="w-semana__chips">
                          <ChipEstadoTurno estado={tu.estado} />
                          {tu.origen === 'online' ? <ChipOnline /> : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
