import type { Turno } from '@conecta/shared';
import { Icono } from '@conecta/ui';
import { useEffect, useRef, type CSSProperties } from 'react';
import { useTextos } from '../../i18n/idioma.js';
import { ChipEstadoTurno, ChipOnline } from './estados.js';
import {
  alto,
  arriba,
  estiloCarril,
  PX_POR_MINUTO,
  type ColumnaDia,
  type Dia,
  type Hueco,
  type TurnoEnGrilla,
} from './grilla.js';
import { minutosATexto, minutosDelDia } from './tiempo.js';

export interface PropsGrilla {
  dia: Dia;
  /** Minuto actual del día si la grilla es la de hoy; `null` en otro día. */
  ahoraMin: number | null;
  /** Columnas a dibujar (en el celular, una sola). */
  columnas: ColumnaDia[];
  puedeCrear: boolean;
  /** Con «Todas las sedes»: nombre de la sede de cada turno o tramo. */
  nombreSede: ((id: string) => string) | null;
  zona: string;
  onHueco: (columna: ColumnaDia, hueco: Hueco) => void;
  onTurno: (turno: Turno) => void;
}

/**
 * Agenda del día: una columna por profesional con sus tramos, bloqueos y turnos sobre una grilla
 * con el intervalo de la sede. Los huecos libres son botones (no dependen del hover).
 *
 * La grilla es su propio contenedor de scroll en los dos ejes (con alto máximo): así la cabecera
 * de profesionales queda fija arriba (`sticky` dentro de ese contenedor) y la columna de horas
 * fija a la izquierda, aunque haya muchos profesionales. Al abrir el día de hoy se desplaza hasta
 * la hora actual.
 */
export function GrillaDia({
  dia,
  ahoraMin,
  columnas,
  puedeCrear,
  nombreSede,
  zona,
  onHueco,
  onTurno,
}: PropsGrilla) {
  const t = useTextos().agenda;
  const altoTotal = alto(dia.inicio, dia.fin);
  const horas: number[] = [];
  for (let m = Math.ceil(dia.inicio / 60) * 60; m < dia.fin; m += 60) horas.push(m);
  const refGrilla = useRef<HTMLDivElement>(null);
  const enRango = ahoraMin !== null && ahoraMin >= dia.inicio && ahoraMin <= dia.fin;
  const topAhora = enRango ? arriba(dia, ahoraMin) : null;
  useEffect(() => {
    // Solo al abrir: después, la persona decide dónde mirar.
    if (refGrilla.current && topAhora !== null) {
      refGrilla.current.scrollTop = Math.max(0, topAhora - 2 * 60 * PX_POR_MINUTO);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const estilo = {
    '--w-alto-renglon': `${dia.intervalo * PX_POR_MINUTO}px`,
    '--w-columnas': columnas.length,
  } as CSSProperties;

  return (
    <div
      ref={refGrilla}
      className="w-grilla"
      style={estilo}
      role="region"
      aria-label={t.grillaDia}
      tabIndex={0}
    >
      <div className="w-grilla__cabecera">
        <span className="w-grilla__esquina" aria-hidden="true" />
        {columnas.map((c) => (
          <div key={c.profesional.id} className="w-grilla__profesional">
            <span className="w-grilla__nombre">
              <span
                className="w-punto-color"
                style={{ background: c.profesional.color }}
                aria-hidden="true"
              />
              {c.profesional.nombre}
            </span>
            <span className="w-secundario">
              {c.tramos.length
                ? c.tramos
                    .map((tr) =>
                      [
                        t.sillonTramo(
                          tr.sillon?.nombre ?? t.sinSillon,
                          minutosATexto(tr.desde),
                          minutosATexto(tr.hasta),
                        ),
                        nombreSede ? nombreSede(tr.sedeId) : null,
                      ]
                        .filter(Boolean)
                        .join(' · '),
                    )
                    .join(' / ')
                : (c.profesional.especialidad ?? '')}
            </span>
          </div>
        ))}
      </div>
      <div className="w-grilla__cuerpo" style={{ height: altoTotal }}>
        <div className="w-grilla__horas" aria-hidden="true">
          {horas.map((m) => (
            <span key={m} className="w-grilla__hora" style={{ top: arriba(dia, m) }}>
              {minutosATexto(m)}
            </span>
          ))}
        </div>
        {columnas.map((c) => (
          <section
            key={c.profesional.id}
            className="w-grilla__columna"
            aria-label={t.columna(c.profesional.nombre)}
            style={{ '--w-color-profesional': c.profesional.color } as CSSProperties}
          >
            {c.fuera.map((f) => (
              <div
                key={`fuera-${f.desde}`}
                className="w-grilla__fuera"
                data-franja="fuera"
                style={{ top: arriba(dia, f.desde), height: alto(f.desde, f.hasta) }}
              >
                <span className="cn-oculto">{t.fueraDeHorario}</span>
              </div>
            ))}
            {c.bloqueos.map((b) => (
              <div
                key={`bloqueo-${b.desde}`}
                className="w-grilla__bloqueo"
                data-franja="bloqueo"
                style={{ top: arriba(dia, b.desde), height: alto(b.desde, b.hasta) }}
              >
                <Icono nombre="candado" tamano={16} />
                <span>{b.motivo ? t.bloqueado(b.motivo) : t.noDisponible}</span>
              </div>
            ))}
            {puedeCrear
              ? c.huecos.map((h) => (
                  <button
                    key={`hueco-${h.bloque}`}
                    type="button"
                    className="w-grilla__hueco"
                    data-carril={h.carril}
                    style={{
                      top: arriba(dia, h.bloque),
                      height: dia.pasoHueco * PX_POR_MINUTO,
                      ...estiloCarril(h.carril),
                      zIndex: 1,
                    }}
                    aria-label={t.huecoLibre(c.profesional.nombre, minutosATexto(h.inicio))}
                    onClick={() => onHueco(c, h)}
                  >
                    <Icono nombre="mas" tamano={18} />
                    <span>{minutosATexto(h.inicio)}</span>
                  </button>
                ))
              : null}
            {c.turnos.map((tu) => (
              <BloqueTurno
                key={tu.id}
                turno={tu}
                top={arriba(dia, tu.desde)}
                height={alto(tu.desde, tu.hasta)}
                nombreSede={nombreSede}
                zona={zona}
                onTurno={onTurno}
              />
            ))}
          </section>
        ))}
        {topAhora !== null && ahoraMin !== null ? (
          <div className="w-grilla__ahora" style={{ top: topAhora }} role="note">
            <span className="w-grilla__ahora-texto">{t.ahora(minutosATexto(ahoraMin))}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function BloqueTurno({
  turno,
  top,
  height,
  nombreSede,
  zona,
  onTurno,
}: {
  turno: TurnoEnGrilla;
  top: number;
  height: number;
  nombreSede: ((id: string) => string) | null;
  zona: string;
  onTurno: (turno: Turno) => void;
}) {
  const t = useTextos().agenda;
  const desde = minutosATexto(minutosDelDia(turno.inicio, zona));
  const hasta = minutosATexto(minutosDelDia(turno.fin, zona));
  return (
    <button
      type="button"
      className={`w-turno w-turno--${turno.estado.replace(' ', '-')}`}
      data-carril={turno.carril}
      style={{
        top,
        height,
        ...estiloCarril(turno.carril),
        // Lo inactivo en carril lateral queda arriba (no tapa nada); lo activo, sobre el hueco.
        zIndex: turno.carril === 'lateral' ? 3 : 2,
      }}
      aria-label={[
        t.turnoAria(turno.paciente.nombre, desde, hasta, t.estados[turno.estado]),
        turno.tratamiento?.nombre,
        turno.paciente.conAlerta ? t.conAlerta : null,
        turno.origen === 'online' ? t.online : null,
        nombreSede ? nombreSede(turno.sedeId) : null,
      ]
        .filter(Boolean)
        .join(', ')}
      onClick={() => onTurno(turno)}
    >
      <span className="w-turno__fila">
        <span className="w-turno__paciente">
          {turno.paciente.conAlerta ? (
            <Icono nombre="alerta" tamano={16} titulo={t.conAlerta} className="w-turno__alerta" />
          ) : null}
          {turno.paciente.nombre}
        </span>
        <ChipEstadoTurno estado={turno.estado} />
      </span>
      <span className="w-turno__meta">
        {[desde, turno.tratamiento?.nombre].filter(Boolean).join(' · ')}
      </span>
      {turno.origen === 'online' || nombreSede ? (
        <span className="w-turno__fila">
          {turno.origen === 'online' ? <ChipOnline /> : null}
          {nombreSede ? <span className="w-turno__sede">{nombreSede(turno.sedeId)}</span> : null}
        </span>
      ) : null}
    </button>
  );
}
