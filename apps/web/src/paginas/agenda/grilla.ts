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

export interface Hueco {
  /** Minuto en que empieza el primer paso libre del renglón. */
  inicio: number;
  /** Renglón de la grilla donde se dibuja el botón. */
  renglon: number;
  sedeId: string;
  sillonId: string | null;
}

export interface ColumnaDia {
  profesional: ProfesionalAgenda;
  tramos: (TramoAgenda & { desde: number; hasta: number })[];
  fuera: Franja[];
  bloqueos: (Franja & { motivo: string })[];
  turnos: (Turno & { desde: number; hasta: number })[];
  huecos: Hueco[];
}

export interface Dia {
  inicio: number;
  fin: number;
  intervalo: number;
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

  const columnas: ColumnaDia[] = agenda.profesionales
    .map((profesional) => {
      const tramos = tramosPorProfesional.get(profesional.id) ?? [];
      const turnos = turnosDelDia.filter((t) => t.profesional.id === profesional.id);
      const bloqueos = profesional.bloqueos
        .map((b) => ({
          desde: Math.max(inicio, minutosDesdeDia(b.desde, dia, zona)),
          hasta: Math.min(fin, minutosDesdeDia(b.hasta, dia, zona)),
          motivo: b.motivo,
        }))
        .filter((b) => b.hasta > b.desde);
      const fuera = complemento(inicio, fin, tramos);
      const ocupados: Franja[] = [...bloqueos, ...turnos.filter((t) => ocupaLugar(t.estado))];

      const huecos: Hueco[] = [];
      for (let renglon = inicio; renglon < fin; renglon += intervalo) {
        for (let m = renglon; m < renglon + intervalo; m += PASO_MIN) {
          const paso = { desde: m, hasta: m + PASO_MIN };
          const tramo = tramos.find((t) => t.desde <= paso.desde && t.hasta >= paso.hasta);
          if (!tramo) continue;
          if (ocupados.some((o) => solapa(o, paso))) continue;
          if (Date.parse(instanteDe(dia, m, zona)) < desdeAhora) continue;
          huecos.push({
            inicio: m,
            renglon,
            sedeId: tramo.sedeId,
            sillonId: tramo.sillon?.id ?? null,
          });
          break;
        }
      }
      return { profesional, tramos, fuera, bloqueos, turnos, huecos };
    })
    .filter((c) => c.tramos.length > 0 || c.turnos.length > 0);

  return { inicio, fin, intervalo, abierto: horarios.length > 0, columnas };
}

/** Posición vertical (px) de un minuto del día en la grilla. */
export function arriba(dia: Pick<Dia, 'inicio'>, minuto: number): number {
  return (minuto - dia.inicio) * PX_POR_MINUTO;
}

export function alto(desde: number, hasta: number): number {
  return (hasta - desde) * PX_POR_MINUTO;
}
