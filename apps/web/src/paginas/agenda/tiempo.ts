import { desfaseMinutos, diaEnZona, ZONA_PREDETERMINADA } from '../../utilidades/fechas.js';

/*
 * Cuentas de calendario de la agenda, siempre en la zona de la clínica. Nada usa los métodos
 * locales de `Date` (`getHours`, `getDay`…): la tablet puede tener otra zona configurada.
 */

const MIN = 60_000;
const DIA_MIN = 24 * 60;

/** «08:30» → 510. */
export function horaAMinutos(hora: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hora);
  if (!m) return Number.NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** 510 → «08:30». */
export function minutosAHora(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** 510 → «8:30» (como se muestran las horas). */
export function minutosATexto(min: number): string {
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
}

/** Día del calendario de la zona en el que cae un instante. */
export function diaDe(iso: string | Date, zona: string = ZONA_PREDETERMINADA): string {
  return diaEnZona(zona, typeof iso === 'string' ? new Date(iso) : iso);
}

/** Minutos desde la medianoche (de la zona) del día en que cae el instante. */
export function minutosDelDia(iso: string | Date, zona: string = ZONA_PREDETERMINADA): number {
  const t = (typeof iso === 'string' ? new Date(iso) : iso).getTime();
  const local = t + desfaseMinutos(t, zona) * MIN;
  const min = Math.floor(local / MIN);
  return ((min % DIA_MIN) + DIA_MIN) % DIA_MIN;
}

/**
 * Minutos de un instante respecto de la medianoche de `dia` (puede ser negativo o pasar de 1440
 * si el instante cae en otro día). Sirve para recortar bloqueos que cruzan días.
 */
export function minutosDesdeDia(
  iso: string | Date,
  dia: string,
  zona: string = ZONA_PREDETERMINADA,
): number {
  const t = (typeof iso === 'string' ? new Date(iso) : iso).getTime();
  const local = t + desfaseMinutos(t, zona) * MIN;
  const [a, m, d] = partesDia(dia);
  return Math.round((local - Date.UTC(a, m, d)) / MIN);
}

function partesDia(dia: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dia);
  if (!m) throw new RangeError(`Día inválido: ${dia}`);
  return [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
}

/** «2026-12-01» + 3 → «2026-12-04». */
export function sumarDias(dia: string, n: number): string {
  const [a, m, d] = partesDia(dia);
  return new Date(Date.UTC(a, m, d + n)).toISOString().slice(0, 10);
}

/** 0 = domingo … 6 = sábado, del día del calendario (sin zona: es una fecha, no un instante). */
export function diaDeSemana(dia: string): number {
  const [a, m, d] = partesDia(dia);
  return new Date(Date.UTC(a, m, d)).getUTCDay();
}

/** Lunes de la semana del día. */
export function lunesDe(dia: string): string {
  const ds = diaDeSemana(dia);
  return sumarDias(dia, ds === 0 ? -6 : 1 - ds);
}

/**
 * Fecha («2026-12-01») y minutos del día de la zona → instante ISO en UTC («…Z»), como lo
 * guarda y lo responde la API.
 */
export function instanteDe(dia: string, minutos: number, zona: string = ZONA_PREDETERMINADA) {
  const [a, m, d] = partesDia(dia);
  const local = Date.UTC(a, m, d) + minutos * MIN;
  // El instante t cumple t + desfase(t) = hora local; dos pasadas alcanzan.
  const t0 = local - desfaseMinutos(local, zona) * MIN;
  const t1 = local - desfaseMinutos(t0, zona) * MIN;
  return new Date(t1).toISOString().replace('.000Z', 'Z');
}

/** Comienzo del tramo de 15 minutos en curso (lo más temprano que puede empezar un turno). */
export function inicioTramoEnCurso(ahora: Date): number {
  const paso = 15 * MIN;
  return Math.floor(ahora.getTime() / paso) * paso;
}

/** Redondea hacia arriba a 15 (la duración que se propone para un tratamiento), entre 15 y 480. */
export function redondearA15(min: number): number {
  return Math.min(480, Math.max(15, Math.ceil(min / 15) * 15));
}

/** «2026-12-01» → «mar 1 de dic» (sin año). */
export function textoDia(dia: string, conAnio = false): string {
  const [a, m, d] = partesDia(dia);
  const fecha = new Date(Date.UTC(a, m, d, 12));
  const f = new Intl.DateTimeFormat('es-PY', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
    ...(conAnio ? { year: 'numeric' } : {}),
  });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(fecha)) p[x.type] = x.value;
  const limpio = (s: string | undefined) => (s ?? '').replace('.', '').toLowerCase();
  const base = `${limpio(p['weekday'])} ${p['day']} de ${limpio(p['month'])}`;
  return conAnio ? `${base} de ${p['year']}` : base;
}

/** «2026-12-01» → «martes 1 de diciembre de 2026». */
export function textoDiaLargo(dia: string): string {
  const [a, m, d] = partesDia(dia);
  const fecha = new Date(Date.UTC(a, m, d, 12));
  const f = new Intl.DateTimeFormat('es-PY', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(fecha)) p[x.type] = x.value;
  return `${(p['weekday'] ?? '').toLowerCase()} ${p['day']} de ${(p['month'] ?? '').toLowerCase()} de ${p['year']}`;
}
