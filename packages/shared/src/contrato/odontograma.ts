import { z } from 'zod';

import {
  CARAS,
  CLASES_BLACK,
  DENTICIONES,
  esFdiValido,
  motivoClaseInvalida,
} from '../odontograma.js';
import { fechaHoraSchema, idSchema } from './comun.js';

/*
 * Odontograma (Sprint 6). Módulo de permisos: `ficha_clinica`.
 *
 *   - Lo que se guarda son HALLAZGOS: una fila por hallazgo en el tiempo (`hallazgo_dental`), con
 *     vigencia. Marcar abre una fila; quitar la marca la CIERRA (`vigente_hasta`), nunca la borra.
 *     El odontograma de hoy son los hallazgos vigentes. Cada alta y cada cierre quedan en auditoría.
 *   - Un TOQUE en el 3D puede cambiar varias cosas a la vez (doc 12 reglas 2 y 3: «ausente» limpia
 *     caries, extracción y periodontal; otra clase en la misma cara reemplaza la caries; movilidad
 *     sube de grado cerrando el anterior). Por eso se guarda con un solo pedido atómico por diente
 *     (`POST /pacientes/:id/odontograma/cambios`): cerrar unos hallazgos y abrir otros, todo o nada.
 *     Deshacer es otro cambio (cerrar lo que se abrió y volver a abrir lo que se cerró, con
 *     `reabre` para conservar quién y cuándo lo detectó y lo realizó).
 *   - La base hace cumplir que el estado vigente sea coherente, aunque dos personas marquen a la
 *     vez: FDI del catálogo, cara solo para caries, clase de Black válida para ese diente y esa
 *     cara (`motivoClaseInvalida`), a lo sumo una caries vigente por cara, a lo sumo un hallazgo
 *     vigente de cada otro tipo por diente, movilidad 1–3, «ausente» sin estado de tratamiento y
 *     sin caries, extracción ni periodontal vigentes en el mismo diente, y extracción indicada sin
 *     caries vigentes en el mismo diente. Si el cambio choca con lo
 *     que otra persona guardó en el medio, 409 `conflicto` con los hallazgos vigentes del diente
 *     en `actual` para que la pantalla se ponga al día.
 *   - Estado de tratamiento: `por_realizar` o `realizado` (null solo para «ausente»). Se cambia
 *     por hallazgo (`PATCH /hallazgos/:id/estado`) y guarda quién y cuándo lo marcó realizado.
 *   - Historial del diente: entradas con diagnóstico, tratamiento o nota (al menos uno). No se
 *     editan ni se borran: se anulan con motivo.
 *   - Dentición: «pediátrico» = menor de `clinica.edad_pediatrica` años (12 por defecto). En edad
 *     de dentición mixta (6 años hasta la edad pediátrica) o si el paciente tiene hallazgos vigentes
 *     en las dos denticiones, la pantalla ofrece las dos. Siempre se puede cambiar a mano.
 *   - Abrir el odontograma de un paciente (`GET`) queda en auditoría como `ver`.
 *
 * Permisos: ver `ficha_clinica:ver`; marcar y cambiar el estado `ficha_clinica:editar`; agregar al
 * historial `ficha_clinica:crear`; anular una entrada del historial `ficha_clinica:anular`.
 * Diferencia con docs/plan.md (Sprint 6): en lugar de `POST /pacientes/:id/hallazgos` y
 * `POST /hallazgos/:id/cerrar` sueltos hay un solo pedido de cambios por diente (atómico).
 */

export const TIPOS_HALLAZGO = [
  'caries',
  'extraccion_indicada',
  'periodontal',
  'corona',
  'implante',
  'endodoncia',
  'ausente',
  'protesis',
  'sellante',
  'lesion_periapical',
  'fractura',
  'reabsorcion',
  'movilidad',
  'fistula',
] as const;
export type TipoHallazgo = (typeof TIPOS_HALLAZGO)[number];

export const ESTADOS_HALLAZGO = ['por_realizar', 'realizado'] as const;
export type EstadoHallazgo = (typeof ESTADOS_HALLAZGO)[number];

/** Hallazgos que sugieren pedir una radiografía (doc 12 regla 10). */
export const TIPOS_SUGIEREN_RADIOGRAFIA = ['movilidad', 'fistula', 'lesion_periapical'] as const;

export const fdiSchema = z
  .number()
  .int()
  .refine(esFdiValido, 'El número de diente (FDI) no existe.');

export const hallazgoSchema = z.object({
  id: idSchema,
  fdi: z.number().int(),
  tipo: z.enum(TIPOS_HALLAZGO),
  /** Solo caries. */
  cara: z.enum(CARAS).nullable(),
  claseBlack: z.enum(CLASES_BLACK).nullable(),
  /** Solo movilidad: 1 a 3. */
  gradoMovilidad: z.number().int().nullable(),
  /** null solo para «ausente». */
  estado: z.enum(ESTADOS_HALLAZGO).nullable(),
  nota: z.string().nullable(),
  detectadoEn: fechaHoraSchema,
  detectadoPor: z.string().nullable(),
  realizadoEn: fechaHoraSchema.nullable(),
  realizadoPor: z.string().nullable(),
});
export type Hallazgo = z.infer<typeof hallazgoSchema>;

/**
 * `GET /api/v1/pacientes/:id/odontograma` — `ficha_clinica:ver`. Los hallazgos vigentes y lo que
 * la pantalla necesita para elegir la dentición. Auditado como `ver`.
 */
export const odontogramaSchema = z.object({
  pacienteId: idSchema,
  hallazgos: z.array(hallazgoSchema),
  denticion: z.object({
    /** Por edad: `temporal` si es menor de la edad pediátrica de la clínica; sin fecha, `adulto`. */
    sugerida: z.enum(DENTICIONES),
    /** Ofrecer las dos (edad de dentición mixta, o hallazgos vigentes en las dos). */
    mixta: z.boolean(),
  }),
  edad: z.number().int().nullable(),
});
export type Odontograma = z.infer<typeof odontogramaSchema>;

export const nuevoHallazgoSchema = z
  .object({
    tipo: z.enum(TIPOS_HALLAZGO),
    cara: z.enum(CARAS).nullable().default(null),
    claseBlack: z.enum(CLASES_BLACK).nullable().default(null),
    gradoMovilidad: z.number().int().min(1).max(3).nullable().default(null),
    estado: z.enum(ESTADOS_HALLAZGO).nullable(),
    nota: z.string().trim().max(500).nullable().default(null),
    /**
     * Deshacer: id de un hallazgo CERRADO de este diente que se vuelve a abrir igual. La API exige
     * que tenga el mismo tipo, cara, clase y grado, abre una fila nueva copiando `detectadoEn/Por`
     * y `realizadoEn/Por`, y lo audita como restauración. Sin `reabre`, es un hallazgo nuevo.
     */
    reabre: idSchema.nullable().default(null),
  })
  .superRefine((h, ctx) => {
    const caries = h.tipo === 'caries';
    if (caries !== (h.cara !== null) || caries !== (h.claseBlack !== null))
      ctx.addIssue({
        code: 'custom',
        path: ['cara'],
        message: 'Solo la caries lleva cara y clase de Black, y las lleva siempre.',
      });
    if ((h.tipo === 'movilidad') !== (h.gradoMovilidad !== null))
      ctx.addIssue({
        code: 'custom',
        path: ['gradoMovilidad'],
        message: 'Solo la movilidad lleva grado (I a III), y lo lleva siempre.',
      });
    if ((h.tipo === 'ausente') !== (h.estado === null))
      ctx.addIssue({
        code: 'custom',
        path: ['estado'],
        message: 'Elegí «por realizar» o «realizado» (el diente ausente no lleva estado).',
      });
  });
export type NuevoHallazgo = z.infer<typeof nuevoHallazgoSchema>;

/**
 * `POST /api/v1/pacientes/:id/odontograma/cambios` — `ficha_clinica:editar`. Un toque: en un
 * diente, cierra los hallazgos vigentes de `cerrar` y abre los de `agregar`, en una transacción.
 * Responde `ResultadoCambioOdontograma` (vigentes del diente e ids abiertos). 400 con `detalles` por campo
 * (`agregar.<i>.claseBlack`…) si una regla no se cumple; 409 si un id de `cerrar` ya no está
 * vigente o si `agregar` choca con un hallazgo vigente (otra persona marcó en el medio), con
 * `actual` (los hallazgos vigentes del diente).
 */
export const cambioOdontogramaSchema = z
  .object({
    fdi: fdiSchema,
    cerrar: z.array(idSchema).max(20).default([]),
    agregar: z.array(nuevoHallazgoSchema).max(10).default([]),
    /** Turno en el que se marcó, si lo hay. */
    turnoId: idSchema.nullable().default(null),
  })
  .superRefine((c, ctx) => {
    if (c.cerrar.length === 0 && c.agregar.length === 0)
      ctx.addIssue({ code: 'custom', path: ['agregar'], message: 'No hay nada para guardar.' });
    c.agregar.forEach((h, i) => {
      if (h.tipo !== 'caries' || h.cara === null || h.claseBlack === null) return;
      const motivo = esFdiValido(c.fdi) ? motivoClaseInvalida(c.fdi, h.cara, h.claseBlack) : null;
      if (motivo)
        ctx.addIssue({ code: 'custom', path: ['agregar', i, 'claseBlack'], message: motivo });
    });
  });
export type CambioOdontograma = z.infer<typeof cambioOdontogramaSchema>;

export const hallazgosDienteSchema = z.object({
  fdi: z.number().int(),
  hallazgos: z.array(hallazgoSchema),
});
export type HallazgosDiente = z.infer<typeof hallazgosDienteSchema>;

/** Respuesta de `POST …/odontograma/cambios`: los vigentes del diente y los ids abiertos, en el orden de `agregar`. */
export const resultadoCambioOdontogramaSchema = hallazgosDienteSchema.extend({
  abiertos: z.array(idSchema),
});
export type ResultadoCambioOdontograma = z.infer<typeof resultadoCambioOdontogramaSchema>;

/** Cuerpo del 409 de un cambio que choca con lo guardado en el medio. */
export const errorConflictoOdontogramaSchema = z.object({
  codigo: z.literal('conflicto'),
  mensaje: z.string(),
  detalles: z.array(z.object({ campo: z.string(), mensaje: z.string() })).optional(),
  actual: hallazgosDienteSchema,
});

/**
 * `PATCH /api/v1/hallazgos/:id/estado` — `ficha_clinica:editar`. Solo un hallazgo vigente con
 * estado (no «ausente»). Responde el `Hallazgo`. Si el hallazgo ya no está vigente (otra persona
 * lo quitó), 409 `conflicto` con `actual` (los vigentes de su diente), igual que en `cambios`.
 */
export const cambiarEstadoHallazgoSchema = z.object({ estado: z.enum(ESTADOS_HALLAZGO) });
export type CambiarEstadoHallazgo = z.infer<typeof cambiarEstadoHallazgoSchema>;

export const entradaHistorialDienteSchema = z.object({
  id: idSchema,
  fdi: z.number().int(),
  /** Fecha clínica (puede ser anterior al registro). */
  fecha: z.iso.date(),
  diagnostico: z.string().nullable(),
  tratamiento: z.string().nullable(),
  nota: z.string().nullable(),
  profesional: z.object({ id: idSchema, nombre: z.string() }).nullable(),
  turnoId: idSchema.nullable(),
  registradaPor: z.string().nullable(),
  registradaEn: fechaHoraSchema,
  anulacion: z
    .object({ motivo: z.string(), por: z.string().nullable(), en: fechaHoraSchema })
    .nullable(),
});
export type EntradaHistorialDiente = z.infer<typeof entradaHistorialDienteSchema>;

/**
 * `GET /api/v1/pacientes/:id/dientes/:fdi/historial` — `ficha_clinica:ver`: entradas del diente,
 * de la más nueva a la más vieja (las anuladas también, marcadas).
 */
export const historialDienteSchema = z.object({
  fdi: z.number().int(),
  entradas: z.array(entradaHistorialDienteSchema),
});
export type HistorialDiente = z.infer<typeof historialDienteSchema>;

/**
 * `POST /api/v1/pacientes/:id/dientes/:fdi/historial` — `ficha_clinica:crear`. Al menos uno de
 * diagnóstico, tratamiento o nota. Sin `profesionalId`, el profesional de quien registra (si lo
 * tiene). La fecha no puede ser futura (zona de la clínica). Responde 201 con la entrada.
 */
export const crearEntradaHistorialSchema = z
  .object({
    fecha: z.iso.date().nullable().default(null),
    diagnostico: z.string().trim().max(200).nullable().default(null),
    tratamiento: z.string().trim().max(200).nullable().default(null),
    nota: z.string().trim().max(1000).nullable().default(null),
    profesionalId: idSchema.nullable().default(null),
    turnoId: idSchema.nullable().default(null),
  })
  .refine((e) => Boolean(e.diagnostico || e.tratamiento || e.nota), {
    message: 'Escribí al menos el diagnóstico, el tratamiento o una nota.',
    path: ['diagnostico'],
  });
export type CrearEntradaHistorial = z.infer<typeof crearEntradaHistorialSchema>;

/**
 * `POST /api/v1/historial-diente/:id/anular` — `ficha_clinica:anular`. Cuerpo `motivo`. Responde la
 * entrada anulada.
 */
export const anularEntradaHistorialSchema = z.object({
  motivo: z.string().trim().min(3, 'Contanos por qué se anula la entrada.').max(300),
});
export type AnularEntradaHistorial = z.infer<typeof anularEntradaHistorialSchema>;

/**
 * `GET /api/v1/odontograma/diagnosticos` — `ficha_clinica:ver`: sugerencias para el historial
 * (catálogo por clínica, sembrado con los diagnósticos de la maqueta).
 */
export const diagnosticosSchema = z.object({ diagnosticos: z.array(z.string()) });
export type Diagnosticos = z.infer<typeof diagnosticosSchema>;
