import type { Turno } from '@conecta/shared';
import { AvisoExito, Boton, Campo, EncabezadoPagina, EstadoVacio } from '@conecta/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Esqueleto, MensajeError } from '../../componentes/estados.js';
import { useTextos } from '../../i18n/idioma.js';
import { useSesionLista } from '../../sesion/ProveedorSesion.js';
import { diaEnZona } from '../../utilidades/fechas.js';
import { Segmento } from '../personal/componentes.js';
import './agenda.css';
import {
  useAgenda,
  useAhora,
  useEsCelular,
  useOpcionesAgenda,
  useSedeAgenda,
} from './consultas.js';
import { DetalleTurno } from './DetalleTurno.js';
import { FormularioTurno, type ModoFormulario } from './FormularioTurno.js';
import { armarDia } from './grilla.js';
import { GrillaDia } from './GrillaDia.js';
import { diasDeLaSemana, ListaSemana } from './ListaSemana.js';
import {
  lunesDe,
  minutosAHora,
  minutosDelDia,
  sumarDias,
  textoDia,
  textoDiaLargo,
} from './tiempo.js';

type Vista = 'dia' | 'semana';

const esDia = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

/**
 * Agenda (día y semana) de la sede elegida arriba, o de todas. La vista, la fecha y el turno
 * abierto viven en la URL (`?vista=semana&fecha=2026-12-01&turno=…`): se pueden compartir y
 * Atrás vuelve a donde estaba.
 */
export function Agenda() {
  const t = useTextos().agenda;
  const { sesion, puede } = useSesionLista();
  const zona = sesion.clinica.zonaHoraria;
  const ahora = useAhora();
  const hoy = diaEnZona(zona, ahora);
  const [parametros, setParametros] = useSearchParams();
  const vista: Vista = parametros.get('vista') === 'semana' ? 'semana' : 'dia';
  const fecha = esDia(parametros.get('fecha')) ? parametros.get('fecha')! : hoy;
  const turnoAbierto = parametros.get('turno');
  const sede = useSedeAgenda();
  const celular = useEsCelular();
  const [formulario, setFormulario] = useState<ModoFormulario | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [profesionalCelular, setProfesionalCelular] = useState<string | null>(null);

  const lunes = lunesDe(fecha);
  const desde = vista === 'dia' ? fecha : lunes;
  const hasta = vista === 'dia' ? fecha : sumarDias(lunes, 6);
  const agenda = useAgenda(desde, hasta, sede.sedeId, sede.habilitada);
  const opciones = useOpcionesAgenda(sede.sedeId, sede.habilitada);

  const cambiarParametros = (cambios: Record<string, string | null>, reemplazar = false) => {
    const nuevos = new URLSearchParams(parametros);
    for (const [k, v] of Object.entries(cambios)) {
      if (v === null) nuevos.delete(k);
      else nuevos.set(k, v);
    }
    setParametros(nuevos, { replace: reemplazar });
  };
  const irA = (dia: string) => cambiarParametros({ fecha: dia === hoy ? null : dia });
  const paso = vista === 'dia' ? 1 : 7;
  const abrirTurno = (tu: Turno) => cambiarParametros({ turno: tu.id });

  const nombreSede = (id: string) =>
    sesion.sedes.find((s) => s.id === id)?.nombre ??
    opciones.data?.sedes.find((s) => s.id === id)?.nombre ??
    '';
  const conSedes = sede.todas && sesion.sedes.length > 1 ? nombreSede : null;

  const puedeCrear = puede('agenda', 'crear') && !!opciones.data;

  if (!sede.habilitada) {
    return (
      <>
        <EncabezadoPagina titulo={t.titulo} />
        <EstadoVacio titulo={t.sinSedes} texto={t.sinSedesTexto} />
      </>
    );
  }

  let contenido;
  if (agenda.isPending) {
    contenido = <Esqueleto filas={6} etiqueta={t.cargando} />;
  } else if (agenda.isError) {
    contenido = <MensajeError error={agenda.error} onReintentar={() => void agenda.refetch()} />;
  } else if (vista === 'semana') {
    contenido = (
      <ListaSemana
        agenda={agenda.data}
        dias={diasDeLaSemana(agenda.data, lunes, zona)}
        hoy={hoy}
        zona={zona}
        nombreSede={conSedes}
        onTurno={abrirTurno}
        onDia={(dia) => cambiarParametros({ vista: null, fecha: dia === hoy ? null : dia })}
      />
    );
  } else {
    const dia = armarDia(agenda.data, fecha, zona, ahora);
    if (dia.columnas.length === 0) {
      contenido = (
        <EstadoVacio
          titulo={dia.abierto ? t.sinProfesionales : t.sedeCerrada}
          texto={t.sinProfesionalesTexto}
          ilustracion={false}
        />
      );
    } else {
      const elegido =
        dia.columnas.find((c) => c.profesional.id === profesionalCelular) ?? dia.columnas[0]!;
      const columnas = celular ? [elegido] : dia.columnas;
      contenido = (
        <>
          {celular ? (
            <Campo
              etiqueta={t.profesionalVisible}
              tipo="select"
              className="w-agenda__profesional"
              value={elegido.profesional.id}
              opciones={dia.columnas.map((c) => ({
                valor: c.profesional.id,
                texto: c.profesional.nombre,
              }))}
              onChange={(e) => setProfesionalCelular(e.target.value)}
            />
          ) : null}
          <GrillaDia
            dia={dia}
            ahoraMin={fecha === hoy ? minutosDelDia(ahora, zona) : null}
            columnas={columnas}
            puedeCrear={puedeCrear}
            nombreSede={conSedes}
            zona={zona}
            onHueco={(c, h) =>
              setFormulario({
                modo: 'nuevo',
                inicial: {
                  fecha,
                  hora: minutosAHora(h.inicio),
                  profesionalId: c.profesional.id,
                  sedeId: h.sedeId,
                  sillonId: null,
                },
              })
            }
            onTurno={abrirTurno}
          />
        </>
      );
    }
  }

  const tituloFecha =
    vista === 'dia'
      ? textoDiaLargo(fecha)
      : `${textoDia(lunes)} – ${textoDia(sumarDias(lunes, 6), true)}`;

  return (
    <div className="w-agenda">
      <EncabezadoPagina
        titulo={t.titulo}
        acciones={
          <>
            <Segmento<Vista>
              etiqueta={t.vista}
              valor={vista}
              opciones={[
                { valor: 'dia', texto: t.dia },
                { valor: 'semana', texto: t.semana },
              ]}
              onCambio={(v) => cambiarParametros({ vista: v === 'dia' ? null : v })}
            />
            {puede('agenda', 'crear') ? (
              <Boton
                variante="primario"
                icono="mas"
                disabled={!opciones.data}
                onClick={() =>
                  setFormulario({
                    modo: 'nuevo',
                    inicial: { fecha: fecha < hoy ? hoy : fecha },
                  })
                }
              >
                {t.nuevoTurno}
              </Boton>
            ) : null}
          </>
        }
      />
      <p className="w-secundario w-agenda__subtitulo">{t.subtitulo}</p>

      <div className="w-agenda__navegacion">
        <div className="w-botonera">
          <Boton
            icono="chevron"
            className="w-agenda__atras"
            aria-label={vista === 'dia' ? t.anterior : t.semanaAnterior}
            onClick={() => irA(sumarDias(fecha, -paso))}
          />
          <Boton onClick={() => cambiarParametros({ fecha: null })} disabled={fecha === hoy}>
            {t.hoy}
          </Boton>
          <Boton
            icono="chevron"
            aria-label={vista === 'dia' ? t.siguiente : t.semanaSiguiente}
            onClick={() => irA(sumarDias(fecha, paso))}
          />
        </div>
        <h2 className="w-agenda__fecha">{tituloFecha}</h2>
        <Campo
          etiqueta={t.fecha}
          tipo="date"
          className="w-agenda__elegir-fecha"
          value={fecha}
          onChange={(e) => {
            if (esDia(e.target.value)) irA(e.target.value);
          }}
        />
      </div>

      {opciones.isError ? (
        <MensajeError error={opciones.error} onReintentar={() => void opciones.refetch()} />
      ) : null}

      {contenido}

      {formulario && opciones.data ? (
        <FormularioTurno
          key={formulario.modo === 'mover' ? formulario.turno.id : 'nuevo'}
          modo={formulario}
          opciones={opciones.data}
          sedeActiva={sede.sedeId}
          zona={zona}
          ahora={ahora}
          onCerrar={() => setFormulario(null)}
          onGuardado={(turno, modo) => {
            setFormulario(null);
            setAviso(modo === 'nuevo' ? t.agendado : t.movido);
            if (modo === 'mover') cambiarParametros({ turno: turno.id }, true);
          }}
        />
      ) : null}

      {turnoAbierto && !formulario ? (
        <DetalleTurno
          key={turnoAbierto}
          turnoId={turnoAbierto}
          zona={zona}
          ahora={ahora}
          onCerrar={() => cambiarParametros({ turno: null })}
          onMover={(tu) => setFormulario({ modo: 'mover', turno: tu })}
        />
      ) : null}

      {aviso ? <AvisoExito titulo={aviso} flotante onCerrar={() => setAviso(null)} /> : null}
    </div>
  );
}
