import type { Agenda, Turno } from '@conecta/shared';
import { ocupaLugar } from './estados.js';
import {
  diaDe,
  horaAMinutos,
  inicioTramoEnCurso,
  instanteDe,
  minutosDelDia,
  minutosDesdeDia,
} from './tiempo.js';

/*
 * Cuentas de la grilla del día, sin React: qué columnas hay, desde qué hora hasta cuál, dónde va
 * cada turno, qué franjas quedan fuera del tramo del profesional, los bloqueos y los huecos que se
 * pueden tocar para agendar. Todo en minutos desde la medianoche de la zona de la clínica.
 */

/** Píxeles por minuto: un turno de 15 minutos mide 45 px (zona táctil de 44 px). */
export const PX_POR_MINUTO = 3;

export const PASO_MIN = 15;

type ProfesionalAgenda = Agenda['profesionales'][number];
type TramoAgenda = ProfesionalAgenda['tramos'][number];

export interface Franja {
  desde: number;
  hasta: number;
}

/**
 * Carril horizontal dentro de la columna. Un turno que no ocupa lugar (ausente, cancelado) nunca
 * tapa a uno activo ni al hueco que liberó: si se pisan, el inactivo va en un carril lateral
 * angosto y lo activo (turno o hueco) en el principal; si no se pisa con nada, ancho completo.
 */
export type Carril = 'completo' | 'principal' | 'lateral';

export interface Hueco {
  /** Minuto en que empieza el primer paso libre del bloque (siempre múltiplo de 15). */
  inicio: number;
  /** Bloque de la grilla donde se dibuja el botón (`pasoHueco` minutos). */
  bloque: number;
  sedeId: string;
  sillonId: string | null;
  carril: Carril;
}

export type TurnoEnGrilla = Turno & { desde: number; hasta: number; carril: Carril };

export interface ColumnaDia {
  profesional: ProfesionalAgenda;
  tramos: (TramoAgenda & { desde: number; hasta: number })[];
  fuera: Franja[];
  bloqueos: (Franja & { motivo: string | null })[];
  turnos: TurnoEnGrilla[];
  huecos: Hueco[];
}

export interface Dia {
  inicio: number;
  fin: number;
  intervalo: number;
  /**
   * Alto (en minutos) de cada botón de hueco: el intervalo si es múltiplo de 15; si no (10, 20…),
   * 15, para que todo hueco empiece en un paso que el formulario acepta.
   */
  pasoHueco: number;
  /** ¿Algún horario de sede abre ese día? */
  abierto: boolean;
  columnas: ColumnaDia[];
}

const solapa = (a: Franja, b: Franja) => a.desde < b.hasta && a.hasta > b.desde;

/** Lo que queda de [desde, hasta) fuera de las franjas (ordenadas o no). */
export function complemento(desde: number, hasta: number, franjas: Franja[]): Franja[] {
  const orden = [...franjas].sort((a, b) => a.desde - b.desde);
  const libres: Franja[] = [];
  let cursor = desde;
  for (const f of orden) {
    if (f.hasta <= cursor) continue;
    if (f.desde > cursor) libres.push({ desde: cursor, hasta: Math.min(f.desde, hasta) });
    cursor = Math.max(cursor, f.hasta);
    if (cursor >= hasta) break;
  }
  if (cursor < hasta) libres.push({ desde: cursor, hasta });
  return libres.filter((f) => f.hasta > f.desde);
}

/**
 * Arma el día `dia` de la agenda. `ahora` define qué huecos ya pasaron: un turno puede empezar,
 * como mucho, al comienzo del tramo de 15 minutos en curso (contrato).
 */
export function armarDia(agenda: Agenda, dia: string, zona: string, ahora: Date): Dia {
  const horarios = agenda.horarios.filter((h) => h.fecha === dia);
  const intervalo = horarios.length ? Math.min(...horarios.map((h) => h.intervaloMin)) : 30;

  const turnosDelDia = agenda.turnos
    .filter((t) => diaDe(t.inicio, zona) === dia)
    .map((t) => {
      const desde = minutosDelDia(t.inicio, zona);
      return {
        ...t,
        desde,
        hasta: desde + Math.round((Date.parse(t.fin) - Date.parse(t.inicio)) / 60_000),
      };
    })
    .sort((a, b) => a.desde - b.desde);

  const limites: number[] = [];
  for (const h of horarios) limites.push(horaAMinutos(h.horaInicio), horaAMinutos(h.horaFin));
  const tramosPorProfesional = new Map<string, ColumnaDia['tramos']>();
  for (const p of agenda.profesionales) {
    const tramos = p.tramos
      .filter((t) => t.fecha === dia)
      .map((t) => ({ ...t, desde: horaAMinutos(t.horaInicio), hasta: horaAMinutos(t.horaFin) }))
      .sort((a, b) => a.desde - b.desde);
    tramosPorProfesional.set(p.id, tramos);
    for (const t of tramos) limites.push(t.desde, t.hasta);
  }
  for (const t of turnosDelDia) limites.push(t.desde, Math.min(t.hasta, 24 * 60));

  let inicio = limites.length ? Math.min(...limites) : 8 * 60;
  let fin = limites.length ? Math.max(...limites) : 18 * 60;
  inicio = Math.floor(inicio / intervalo) * intervalo;
  fin = Math.ceil(fin / intervalo) * intervalo;
  if (fin <= inicio) fin = inicio + intervalo;

  const desdeAhora = inicioTramoEnCurso(ahora);

  const pasoHueco = intervalo % PASO_MIN === 0 ? intervalo : PASO_MIN;
  const primerBloque = Math.ceil(inicio / PASO_MIN) * PASO_MIN;
  /** Horario de cada sede ese día (una sede puede abrir en dos tramos). */
  const horarioDe = (sedeId: string): Franja[] =>
    horarios
      .filter((h) => h.sedeId === sedeId)
      .map((h) => ({ desde: horaAMinutos(h.horaInicio), hasta: horaAMinutos(h.horaFin) }));

  const columnas: ColumnaDia[] = agenda.profesionales
    .map((profesional) => {
      const tramos = tramosPorProfesional.get(profesional.id) ?? [];
      // Lo que de verdad se puede agendar: el tramo recortado con el horario de su sede.
      const atiende = tramos.flatMap((t) =>
        horarioDe(t.sedeId)
          .map((h) => ({
            desde: Math.max(t.desde, h.desde),
            hasta: Math.min(t.hasta, h.hasta),
            sedeId: t.sedeId,
            sillonId: t.sillon?.id ?? null,
          }))
          .filter((f) => f.hasta > f.desde),
      );
      const bloqueos = profesional.bloqueos
        .map((b) => ({
          desde: Math.max(inicio, minutosDesdeDia(b.desde, dia, zona)),
          hasta: Math.min(fin, minutosDesdeDia(b.hasta, dia, zona)),
          motivo: b.motivo,
        }))
        .filter((b) => b.hasta > b.desde);
      const fuera = complemento(inicio, fin, atiende);
      const delProfesional = turnosDelDia.filter((t) => t.profesional.id === profesional.id);
      const activos = delProfesional.filter((t) => ocupaLugar(t.estado));
      const inactivos = delProfesional.filter((t) => !ocupaLugar(t.estado));
      const ocupados: Franja[] = [...bloqueos, ...activos];
      const pisaInactivo = (f: Franja) => inactivos.some((i) => solapa(i, f));

      const huecos: Hueco[] = [];
      for (let bloque = primerBloque; bloque < fin; bloque += pasoHueco) {
        for (let m = bloque; m < bloque + pasoHueco; m += PASO_MIN) {
          const paso = { desde: m, hasta: m + PASO_MIN };
          const franja = atiende.find((t) => t.desde <= paso.desde && t.hasta >= paso.hasta);
          if (!franja) continue;
          if (ocupados.some((o) => solapa(o, paso))) continue;
          if (Date.parse(instanteDe(dia, m, zona)) < desdeAhora) continue;
          huecos.push({
            inicio: m,
            bloque,
            sedeId: franja.sedeId,
            sillonId: franja.sillonId,
            carril: pisaInactivo({ desde: bloque, hasta: bloque + pasoHueco })
              ? 'principal'
              : 'completo',
          });
          break;
        }
      }
      const bloquesHueco = huecos.map((h) => ({ desde: h.bloque, hasta: h.bloque + pasoHueco }));
      const turnos: TurnoEnGrilla[] = delProfesional.map((t) => {
        let carril: Carril = 'completo';
        if (ocupaLugar(t.estado)) {
          if (pisaInactivo(t)) carril = 'principal';
        } else if ([...activos, ...bloquesHueco].some((o) => solapa(o, t))) {
          carril = 'lateral';
        }
        return { ...t, carril };
      });
      return { profesional, tramos, fuera, bloqueos, turnos, huecos };
    })
    .filter((c) => c.tramos.length > 0 || c.turnos.length > 0);

  return { inicio, fin, intervalo, pasoHueco, abierto: horarios.length > 0, columnas };
}

/** Lado izquierdo y derecho de cada carril, en el estilo del elemento. */
export function estiloCarril(carril: Carril): { left: string; right: string } {
  switch (carril) {
    case 'principal':
      return { left: '4px', right: '38%' };
    case 'lateral':
      return { left: '64%', right: '4px' };
    default:
      return { left: '4px', right: '4px' };
  }
}

/** Posición vertical (px) de un minuto del día en la grilla. */
export function arriba(dia: Pick<Dia, 'inicio'>, minuto: number): number {
  return (minuto - dia.inicio) * PX_POR_MINUTO;
}

export function alto(desde: number, hasta: number): number {
  return (hasta - desde) * PX_POR_MINUTO;
}
