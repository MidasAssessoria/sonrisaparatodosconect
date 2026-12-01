import type { CambiarEstadoTurno, CancelarTurno, TurnoDetalle } from '@conecta/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { CambiosTurno, NuevoTurno } from '../../api/cliente.js';
import { esReintentable } from '../../api/errores.js';
import { useSesionLista } from '../../sesion/ProveedorSesion.js';

export const claves = {
  /** Todas las agendas de la clínica (se invalidan juntas al guardar un turno). */
  agendas: (clinicaId: string) => ['agenda', clinicaId] as const,
  agenda: (clinicaId: string, desde: string, hasta: string, sedeId: string | null) =>
    ['agenda', clinicaId, desde, hasta, sedeId ?? 'todas'] as const,
  opciones: (clinicaId: string, sedeId: string | null) =>
    ['agenda-opciones', clinicaId, sedeId ?? 'todas'] as const,
  disponibilidad: (clinicaId: string, consulta: object) =>
    ['disponibilidad', clinicaId, consulta] as const,
  turno: (clinicaId: string, id: string) => ['turno', clinicaId, id] as const,
};

/**
 * Sede de las consultas de la agenda según el selector: una sede, «Todas» (`null`, sin `sedeId`)
 * o ninguna (el usuario no ve sedes: no se pide nada).
 */
export function useSedeAgenda(): { sedeId: string | null; habilitada: boolean; todas: boolean } {
  const { sedeActiva } = useSesionLista();
  if (sedeActiva.tipo === 'sede') return { sedeId: sedeActiva.id, habilitada: true, todas: false };
  if (sedeActiva.tipo === 'todas') return { sedeId: null, habilitada: true, todas: true };
  return { sedeId: null, habilitada: false, todas: false };
}

const reintentar = (n: number, e: unknown) => n < 2 && esReintentable(e);

export function useAgenda(desde: string, hasta: string, sedeId: string | null, habilitada = true) {
  const { api, sesion } = useSesionLista();
  return useQuery({
    queryKey: claves.agenda(sesion.clinica.id, desde, hasta, sedeId),
    queryFn: () => api.turnos.agenda({ desde, hasta, sedeId: sedeId ?? undefined }),
    enabled: habilitada,
    placeholderData: keepPreviousData,
    retry: reintentar,
  });
}

export function useOpcionesAgenda(sedeId: string | null, habilitada = true) {
  const { api, sesion } = useSesionLista();
  return useQuery({
    queryKey: claves.opciones(sesion.clinica.id, sedeId),
    queryFn: () => api.turnos.opciones(sedeId ?? undefined),
    enabled: habilitada,
    staleTime: 60_000,
    retry: reintentar,
  });
}

export function useDisponibilidad(
  consulta: {
    fecha: string;
    duracionMin: number;
    sedeId?: string | undefined;
    profesionalId?: string | undefined;
    excluirTurnoId?: string | undefined;
    sillonId?: string | undefined;
  } | null,
) {
  const { api, sesion } = useSesionLista();
  return useQuery({
    queryKey: claves.disponibilidad(sesion.clinica.id, consulta ?? {}),
    queryFn: () => api.turnos.disponibilidad(consulta!),
    enabled: consulta !== null,
    staleTime: 10_000,
    retry: reintentar,
  });
}

export function useTurno(id: string | null) {
  const { api, sesion } = useSesionLista();
  return useQuery({
    queryKey: claves.turno(sesion.clinica.id, id ?? ''),
    queryFn: () => api.turnos.obtener(id!),
    enabled: id !== null,
    retry: reintentar,
  });
}

/** Mutaciones de turnos: cada una refresca las agendas y deja el detalle al día. */
export function useAccionesTurno() {
  const { api, sesion } = useSesionLista();
  const cliente = useQueryClient();
  const clinicaId = sesion.clinica.id;
  const refrescar = () => cliente.invalidateQueries({ queryKey: claves.agendas(clinicaId) });
  const fijarDetalle = (d: TurnoDetalle) => cliente.setQueryData(claves.turno(clinicaId, d.id), d);

  const crear = useMutation({
    mutationFn: (datos: NuevoTurno) => api.turnos.crear(datos),
    onSuccess: () => {
      void refrescar();
    },
  });
  const editar = useMutation({
    mutationFn: ({ id, datos }: { id: string; datos: CambiosTurno }) =>
      api.turnos.editar(id, datos),
    onSuccess: (t) => {
      void refrescar();
      void cliente.invalidateQueries({ queryKey: claves.turno(clinicaId, t.id) });
    },
  });
  const cambiarEstado = useMutation({
    mutationFn: ({ id, datos }: { id: string; datos: CambiarEstadoTurno }) =>
      api.turnos.cambiarEstado(id, datos),
    onSuccess: (d) => {
      fijarDetalle(d);
      void refrescar();
    },
  });
  const cancelar = useMutation({
    mutationFn: ({ id, baja }: { id: string; baja: CancelarTurno }) =>
      api.turnos.cancelar(id, baja),
    onSuccess: (d) => {
      fijarDetalle(d);
      void refrescar();
    },
  });
  return { crear, editar, cambiarEstado, cancelar };
}

/** Hora actual, renovada cada minuto (línea de «ahora», «Ausente» pasada la hora). */
export function useAhora(cadaMs = 60_000): Date {
  const [ahora, setAhora] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setAhora(new Date()), cadaMs);
    return () => clearInterval(id);
  }, [cadaMs]);
  return ahora;
}

const CONSULTA_CELULAR = '(max-width: 767px)';

function suscribirPantalla(aviso: () => void) {
  if (typeof window.matchMedia !== 'function') return () => undefined;
  const m = window.matchMedia(CONSULTA_CELULAR);
  m.addEventListener('change', aviso);
  return () => m.removeEventListener('change', aviso);
}

/** ¿Pantalla de celular (menos de 768 px)? Sin `matchMedia` (pruebas), escritorio. */
export function useEsCelular(): boolean {
  return useSyncExternalStore(
    suscribirPantalla,
    () => typeof window.matchMedia === 'function' && window.matchMedia(CONSULTA_CELULAR).matches,
    () => false,
  );
}
