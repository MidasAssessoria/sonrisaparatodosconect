import type { EstadoTurno, Turno } from '@conecta/shared';
import { Chip, type IconoNombre, type Tono } from '@conecta/ui';
import { useTextos } from '../../i18n/idioma.js';

/*
 * Estados del turno (contrato/agenda.ts): agendada → confirmada → en sala → atendida; cancelada y
 * ausente son finales. Estado = color + ícono + texto (README del design system): agendado en
 * cielo, confirmado y atendido en turquesa, en sala en sol, ausente y cancelado en neutro.
 */

/** Los cuatro estados del recorrido normal, en orden. */
export const RECORRIDO: readonly EstadoTurno[] = ['agendada', 'confirmada', 'en sala', 'atendida'];

export const INFO_ESTADO: Record<EstadoTurno, { tono: Tono; icono: IconoNombre }> = {
  agendada: { tono: 'info', icono: 'agenda' },
  confirmada: { tono: 'exito', icono: 'check' },
  'en sala': { tono: 'progreso', icono: 'reloj' },
  atendida: { tono: 'exito', icono: 'odontologia' },
  cancelada: { tono: 'neutro', icono: 'cerrar' },
  ausente: { tono: 'neutro', icono: 'alerta' },
};

export function ChipEstadoTurno({ estado }: { estado: EstadoTurno }) {
  const t = useTextos().agenda;
  const info = INFO_ESTADO[estado];
  return (
    <Chip tono={info.tono} icono={info.icono} className="w-chip-turno">
      {t.estados[estado]}
    </Chip>
  );
}

export function ChipOnline() {
  const t = useTextos().agenda;
  return (
    <Chip tono="categoria" icono="idioma" className="w-chip-turno">
      {t.online}
    </Chip>
  );
}

export type EstadoAvance = 'confirmada' | 'en sala' | 'atendida';

/** Estado al que lleva el avance rápido (un paso), o `null` si no hay. */
export function siguienteEstado(estado: EstadoTurno): EstadoAvance | null {
  switch (estado) {
    case 'agendada':
      return 'confirmada';
    case 'confirmada':
      return 'en sala';
    case 'en sala':
      return 'atendida';
    default:
      return null;
  }
}

/** ¿Pasar de `actual` a `nuevo` es volver atrás (exige motivo)? */
export function esRetroceso(actual: EstadoTurno, nuevo: EstadoTurno): boolean {
  const a = RECORRIDO.indexOf(actual);
  const n = RECORRIDO.indexOf(nuevo);
  return a >= 0 && n >= 0 && n < a;
}

/** Sigue en el recorrido (se puede avanzar o volver). */
export function estaEnCurso(estado: EstadoTurno): boolean {
  return RECORRIDO.includes(estado);
}

/** Se puede mover, editar o cancelar: solo agendada o confirmada. */
export function esModificable(estado: EstadoTurno): boolean {
  return estado === 'agendada' || estado === 'confirmada';
}

/** «Ausente» solo desde agendada o confirmada y una vez pasada la hora de inicio. */
export function puedeMarcarAusente(turno: Pick<Turno, 'estado' | 'inicio'>, ahora: Date): boolean {
  return esModificable(turno.estado) && ahora.getTime() >= Date.parse(turno.inicio);
}

/** Ocupa el hueco (los cancelados y ausentes no). */
export function ocupaLugar(estado: EstadoTurno): boolean {
  return estado !== 'cancelada' && estado !== 'ausente';
}
