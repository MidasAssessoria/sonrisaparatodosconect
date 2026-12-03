/** Ayudas de las pruebas del odontograma (Sprint 6). */
import type { NuevoHallazgo } from '@conecta/shared';
import type pg from 'pg';
import { conContexto, type TransaccionConecta } from '../src/index.js';
import {
  crearClinicaDePrueba,
  crearPacienteDePrueba,
  crearProfesionalDePrueba,
  crearUsuarioDePrueba,
  type ClinicaDePrueba,
  type UsuarioDePrueba,
} from '../src/pruebas/index.js';

export interface FichaDePrueba {
  clinica: ClinicaDePrueba;
  clinicaId: string;
  pacienteId: string;
  /** Odontólogo con su profesional asociado (ficha_clinica: todo). */
  odontologo: UsuarioDePrueba;
  profesionalId: string;
  /** Asistente (ficha_clinica: solo ver). */
  asistente: UsuarioDePrueba;
  /** Recepción (sin ficha_clinica). */
  recepcion: UsuarioDePrueba;
}

/** Una clínica con un paciente adulto, un odontólogo (con profesional), una asistente y recepción. */
export async function crearFichaDePrueba(
  admin: pg.Pool,
  opciones: { fechaNac?: string | null } = {},
): Promise<FichaDePrueba> {
  const clinica = await crearClinicaDePrueba(admin);
  const { clinicaId } = clinica;
  const { pacienteId } = await crearPacienteDePrueba(admin, {
    clinicaId,
    fechaNac: opciones.fechaNac === undefined ? '1990-05-12' : opciones.fechaNac,
  });
  const odontologo = await crearUsuarioDePrueba(admin, {
    clinicaId,
    rol: 'odontologo',
    nombre: 'Dra. Odontóloga de prueba',
  });
  const { profesionalId } = await crearProfesionalDePrueba(admin, {
    clinicaId,
    membresiaId: odontologo.membresiaId,
    nombre: 'Dra. Profesional de prueba',
  });
  const asistente = await crearUsuarioDePrueba(admin, { clinicaId, rol: 'asistente' });
  const recepcion = await crearUsuarioDePrueba(admin, { clinicaId, rol: 'recepcion' });
  return { clinica, clinicaId, pacienteId, odontologo, profesionalId, asistente, recepcion };
}

/** Ejecuta `fn` como app_api con el contexto de esa persona en esa clínica (commit al final). */
export function como<T>(
  pool: pg.Pool,
  clinicaId: string,
  usuarioId: string,
  fn: (tx: TransaccionConecta) => Promise<T>,
): Promise<T> {
  return conContexto(pool, { clinicaId, usuarioId }, fn);
}

/** Un hallazgo nuevo con los defaults del contrato (null en lo que no viene). */
export function nuevo(h: Partial<NuevoHallazgo> & Pick<NuevoHallazgo, 'tipo'>): NuevoHallazgo {
  return {
    cara: null,
    claseBlack: null,
    gradoMovilidad: null,
    estado: h.tipo === 'ausente' ? null : 'por_realizar',
    nota: null,
    reabre: null,
    ...h,
  };
}

/** Caries por realizar en esa cara con esa clase. */
export const caries = (
  cara: NonNullable<NuevoHallazgo['cara']>,
  claseBlack: NonNullable<NuevoHallazgo['claseBlack']>,
  extra: Partial<NuevoHallazgo> = {},
): NuevoHallazgo => nuevo({ tipo: 'caries', cara, claseBlack, ...extra });
