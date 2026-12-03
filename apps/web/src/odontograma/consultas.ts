import type {
  AnularEntradaHistorial,
  CrearEntradaHistorial,
  EntradaHistorialDiente,
  HistorialDiente,
  Odontograma,
} from '@conecta/shared';
import {
  hashKey,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useSesionLista } from '../sesion/ProveedorSesion.js';
import { GuardadoOdontograma, type Instantanea } from './guardado.js';

export const clavesOdontograma = {
  paciente: (clinicaId: string, pid: string) => ['odontograma', clinicaId, pid] as const,
  historial: (clinicaId: string, pid: string, fdi: number) =>
    ['odontograma', clinicaId, pid, 'historial', fdi] as const,
  diagnosticos: (clinicaId: string) => ['odontograma-diagnosticos', clinicaId] as const,
};

/** Hallazgos vigentes y dentición sugerida. Cada apertura queda en auditoría (`ver`). */
export function useOdontograma(pid: string, habilitada = true) {
  const { api, sesion } = useSesionLista();
  return useQuery({
    queryKey: clavesOdontograma.paciente(sesion.clinica.id, pid),
    queryFn: () => api.odontograma.obtener(pid),
    enabled: habilitada,
  });
}

/*
 * Un guardado por paciente y por cliente de consultas, vivo mientras viva la consulta del
 * odontograma en la caché: el 3D y el resumen 2D comparten los toques pendientes y los avisos (un
 * error que llega después de volver a la ficha se ve ahí), y al cerrar sesión (`clear()`) o cuando
 * la consulta se descarta, el guardado se olvida con ella.
 */
const registro = new WeakMap<QueryClient, Map<string, GuardadoOdontograma>>();

function guardadoDe(
  qc: QueryClient,
  clave: readonly unknown[],
  crear: () => GuardadoOdontograma,
): GuardadoOdontograma {
  let mapa = registro.get(qc);
  if (!mapa) {
    const nuevo = new Map<string, GuardadoOdontograma>();
    registro.set(qc, nuevo);
    qc.getQueryCache().subscribe((ev) => {
      if (ev.type === 'removed') nuevo.delete(ev.query.queryHash);
    });
    mapa = nuevo;
  }
  const hash = hashKey(clave);
  let g = mapa.get(hash);
  if (!g) {
    g = crear();
    mapa.set(hash, g);
  }
  return g;
}

/**
 * Guardado optimista del odontograma de un paciente ya cargado. Devuelve el guardado (acciones) y
 * su instantánea (lo que se dibuja, lo pendiente, el último aviso).
 */
export function useGuardadoOdontograma(
  pid: string,
  datos: Odontograma,
): { guardado: GuardadoOdontograma; estado: Instantanea } {
  const { api, sesion } = useSesionLista();
  const qc = useQueryClient();
  const clave = clavesOdontograma.paciente(sesion.clinica.id, pid);
  const [guardado] = useState(() =>
    guardadoDe(
      qc,
      clave,
      () =>
        new GuardadoOdontograma(
          datos.hallazgos,
          {
            cambiar: (cuerpo) => api.odontograma.cambiar(pid, cuerpo),
            cambiarEstado: (id, estado) => api.odontograma.cambiarEstado(id, { estado }),
          },
          {
            alConfirmar: (hallazgos) =>
              qc.setQueryData<Odontograma>(clave, (prev) => (prev ? { ...prev, hallazgos } : prev)),
          },
        ),
    ),
  );
  // Otra carga de la API (volver a la pantalla, recargar): se toman los dientes sin pendientes.
  useEffect(() => guardado.sincronizar(datos.hallazgos), [guardado, datos.hallazgos]);
  const estado = useSyncExternalStore(guardado.suscribir, guardado.instantanea);
  return { guardado, estado };
}

/** Historial de un diente (más nuevo primero, anuladas incluidas). */
export function useHistorialDiente(pid: string, fdi: number, habilitada = true) {
  const { api, sesion } = useSesionLista();
  return useQuery({
    queryKey: clavesOdontograma.historial(sesion.clinica.id, pid, fdi),
    queryFn: () => api.odontograma.historial(pid, fdi),
    enabled: habilitada,
  });
}

/** Sugerencias de diagnóstico (catálogo de la clínica). */
export function useDiagnosticos(habilitada = true) {
  const { api, sesion } = useSesionLista();
  return useQuery({
    queryKey: clavesOdontograma.diagnosticos(sesion.clinica.id),
    queryFn: () => api.odontograma.diagnosticos(),
    enabled: habilitada,
    staleTime: 10 * 60_000,
  });
}

function reemplazarEntrada(
  prev: HistorialDiente | undefined,
  entrada: EntradaHistorialDiente,
  alFrente: boolean,
): HistorialDiente | undefined {
  if (!prev) return prev;
  if (!alFrente)
    return { ...prev, entradas: prev.entradas.map((e) => (e.id === entrada.id ? entrada : e)) };
  // La fecha clínica puede ser anterior a otras entradas: se ordena como la API (más nueva primero).
  const entradas = [entrada, ...prev.entradas.filter((e) => e.id !== entrada.id)].sort(
    (a, b) => b.fecha.localeCompare(a.fecha) || b.registradaEn.localeCompare(a.registradaEn),
  );
  return { ...prev, entradas };
}

export function useAgregarHistorial(pid: string, fdi: number) {
  const { api, sesion } = useSesionLista();
  const qc = useQueryClient();
  const clave = clavesOdontograma.historial(sesion.clinica.id, pid, fdi);
  return useMutation({
    mutationFn: (datos: CrearEntradaHistorial) => api.odontograma.agregarHistorial(pid, fdi, datos),
    onSuccess: (entrada) => {
      qc.setQueryData<HistorialDiente>(clave, (prev) => reemplazarEntrada(prev, entrada, true));
    },
  });
}

export function useAnularHistorial(pid: string, fdi: number) {
  const { api, sesion } = useSesionLista();
  const qc = useQueryClient();
  const clave = clavesOdontograma.historial(sesion.clinica.id, pid, fdi);
  return useMutation({
    mutationFn: ({ id, datos }: { id: string; datos: AnularEntradaHistorial }) =>
      api.odontograma.anularHistorial(id, datos),
    onSuccess: (entrada) => {
      qc.setQueryData<HistorialDiente>(clave, (prev) => reemplazarEntrada(prev, entrada, false));
    },
  });
}
