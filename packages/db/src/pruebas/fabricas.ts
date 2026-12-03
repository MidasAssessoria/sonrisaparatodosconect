/**
 * Utilidades para crear datos de prueba como rol de administración. Cada llamada usa ids nuevos,
 * así varias pruebas pueden compartir la base sin pisarse.
 *
 * Corren con el rol dueño de las tablas: `app.proteger_acceso()` no se les aplica (pueden crear
 * membresías ya activas, asignar sedes, etc.) y fijan contextos sin membresía, por eso usan
 * `verificarMembresia: false`. Lo que hace la API pasa por las reglas completas.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  ROLES_SISTEMA,
  type Cara,
  type CategoriaArchivo,
  type ClaseBlack,
  type EstadoHallazgo,
  type EstadoSede,
  type EstadoTurno,
  type OrigenTurno,
  type RolSistema,
  type TasaIva,
  type TipoAlerta,
  type TipoHallazgo,
  type TipoRelacion,
} from '@conecta/shared';
import type pg from 'pg';
import { conContextoCliente } from '../contexto.js';
import type { EstadoMembresia } from '../esquema.js';
import { hashTokenInvitacion } from '../funciones.js';

export interface ClinicaDePrueba {
  clinicaId: string;
  nombre: string;
  /** Usuario dueño (membresía activa con rol dueno). */
  duenoId: string;
  /** Membresía del dueño. */
  membresiaDuenoId: string;
  /** Id de cada rol de sistema de la clínica. */
  roles: Record<RolSistema, string>;
}

function sufijo(): string {
  return randomUUID().slice(0, 8);
}

const SIN_VERIFICAR = { verificarMembresia: false } as const;

/** Da de alta una clínica con `app.alta_clinica()` (5 roles, permisos y dueño activo). */
export async function crearClinicaDePrueba(
  admin: pg.Pool,
  opciones: { nombre?: string } = {},
): Promise<ClinicaDePrueba> {
  const clinicaId = randomUUID();
  const duenoId = randomUUID();
  const marca = sufijo();
  const nombre = opciones.nombre ?? `Clínica de prueba ${marca}`;
  return conContextoCliente(
    admin,
    { clinicaId, usuarioId: duenoId },
    async (cliente) => {
      await cliente.query(
        `select app.alta_clinica(p_nombre => $1, p_dueno_id => $2, p_dueno_nombre => $3,
                                 p_dueno_email => $4, p_clinica_id => $5)`,
        [nombre, duenoId, `Dueño ${marca}`, `dueno-${marca}@prueba.test`, clinicaId],
      );
      const { rows } = await cliente.query<{ codigo: RolSistema; id: string }>(
        'select codigo, id from app.rol where clinica_id = $1 and es_sistema',
        [clinicaId],
      );
      const roles = Object.fromEntries(rows.map((fila) => [fila.codigo, fila.id]));
      for (const codigo of ROLES_SISTEMA) {
        if (!roles[codigo]) throw new Error(`alta_clinica no creó el rol ${codigo}.`);
      }
      const membresia = await cliente.query<{ id: string }>(
        'select id from app.membresia where clinica_id = $1 and usuario_id = $2',
        [clinicaId, duenoId],
      );
      const membresiaDuenoId = membresia.rows[0]?.id;
      if (!membresiaDuenoId) throw new Error('alta_clinica no creó la membresía del dueño.');
      return {
        clinicaId,
        nombre,
        duenoId,
        membresiaDuenoId,
        roles: roles as Record<RolSistema, string>,
      };
    },
    SIN_VERIFICAR,
  );
}

export interface UsuarioDePrueba {
  usuarioId: string;
  membresiaId: string;
  email: string;
}

/**
 * Crea (o reutiliza, si se pasa `usuarioId` de uno existente) un usuario y su membresía en una
 * clínica. Por defecto: rol recepcion (o `rolId`, p. ej. uno de `crearRolDePrueba`), estado activo,
 * sin sedes. Una inactiva nace con motivo de baja. `sedeIds` y `sedeDefectoId`, si vienen, se le
 * asignan.
 */
export async function crearUsuarioDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    rol?: RolSistema;
    rolId?: string;
    estado?: EstadoMembresia;
    usuarioId?: string;
    nombre?: string;
    email?: string;
    sedeIds?: string[];
    sedeDefectoId?: string;
  },
): Promise<UsuarioDePrueba> {
  const usuarioId = opciones.usuarioId ?? randomUUID();
  const marca = sufijo();
  const email = opciones.email ?? `usuario-${marca}@prueba.test`;
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId },
    async (cliente) => {
      const existe = await cliente.query<{ email: string }>(
        'select email from app.usuario where id = $1',
        [usuarioId],
      );
      if (!existe.rowCount) {
        await cliente.query('insert into app.usuario (id, nombre, email) values ($1, $2, $3)', [
          usuarioId,
          opciones.nombre ?? `Usuario ${marca}`,
          email,
        ]);
      }
      const rolId = await rolDe(cliente, opciones.clinicaId, opciones);
      const estado = opciones.estado ?? 'activo';
      const { rows } = await cliente.query<{ id: string }>(
        `insert into app.membresia (clinica_id, usuario_id, rol_id, estado, sede_defecto_id, motivo_baja)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [
          opciones.clinicaId,
          usuarioId,
          rolId,
          estado,
          opciones.sedeDefectoId ?? null,
          estado === 'inactivo' ? 'Baja de prueba' : null,
        ],
      );
      const membresiaId = rows[0]?.id;
      if (!membresiaId) throw new Error('No se pudo crear la membresía de prueba.');
      for (const sedeId of opciones.sedeIds ?? []) {
        await cliente.query(
          'insert into app.usuario_sede (clinica_id, membresia_id, sede_id) values ($1, $2, $3)',
          [opciones.clinicaId, membresiaId, sedeId],
        );
      }
      return { usuarioId, membresiaId, email: existe.rows[0]?.email ?? email };
    },
    SIN_VERIFICAR,
  );
}

/** Crea una sede (abierta, o con `estado`) con un sillón. */
export async function crearSedeDePrueba(
  admin: pg.Pool,
  clinicaId: string,
  opciones: { nombre?: string; estado?: EstadoSede } = {},
): Promise<{ sedeId: string; sillonId: string }> {
  return conContextoCliente(
    admin,
    { clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      // Sin usuario existente en el contexto: created_by queda NULL (el FK a usuario no se viola).
      await cliente.query("select set_config('app.usuario_id', '', true)");
      const sede = await cliente.query<{ id: string }>(
        `insert into app.sede (clinica_id, nombre, estado) values ($1, $2, $3) returning id`,
        [clinicaId, opciones.nombre ?? `Sede ${sufijo()}`, opciones.estado ?? 'abierta'],
      );
      const sedeId = sede.rows[0]?.id;
      if (!sedeId) throw new Error('No se pudo crear la sede de prueba.');
      const sillon = await cliente.query<{ id: string }>(
        `insert into app.sillon (clinica_id, sede_id, nombre) values ($1, $2, 'Sillón 1') returning id`,
        [clinicaId, sedeId],
      );
      const sillonId = sillon.rows[0]?.id;
      if (!sillonId) throw new Error('No se pudo crear el sillón de prueba.');
      return { sedeId, sillonId };
    },
    SIN_VERIFICAR,
  );
}

/** Id de un rol de sistema de la clínica (o el `rolId` dado). */
async function rolDe(
  cliente: pg.PoolClient,
  clinicaId: string,
  opciones: { rol?: RolSistema | undefined; rolId?: string | undefined },
): Promise<string> {
  if (opciones.rolId) return opciones.rolId;
  const { rows } = await cliente.query<{ id: string }>(
    'select id from app.rol where clinica_id = $1 and codigo = $2',
    [clinicaId, opciones.rol ?? 'recepcion'],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error(`No existe el rol ${opciones.rol ?? 'recepcion'} en la clínica.`);
  return id;
}

export interface InvitacionDePrueba {
  /** Membresía pendiente, sin usuario. */
  membresiaId: string;
  invitacionId: string;
  /** Token en claro (lo que iría en el enlace). */
  token: string;
  /** `hashTokenInvitacion(token)`: lo que guarda la base. */
  tokenHash: string;
  email: string;
  nombre: string;
  venceEn: Date;
}

/**
 * Crea una membresía pendiente sin usuario y su invitación, como administración (sin las reglas de
 * `app.proteger_invitacion`: sirve para armar invitaciones vencidas con `venceEn` en el pasado).
 * Por defecto: rol recepcion, sin sedes, vence en 72 horas, invitada por el sistema.
 */
export async function crearInvitacionDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    rol?: RolSistema;
    rolId?: string;
    email?: string;
    nombre?: string;
    sedeIds?: string[];
    sedeDefectoId?: string;
    venceEn?: Date;
    invitadaPor?: string;
  },
): Promise<InvitacionDePrueba> {
  const marca = sufijo();
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashTokenInvitacion(token);
  const email = (opciones.email ?? `invitada-${marca}@prueba.test`).trim().toLowerCase();
  const nombre = opciones.nombre ?? `Invitada ${marca}`;
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', $1, true)", [
        opciones.invitadaPor ?? '',
      ]);
      const rolId = await rolDe(cliente, opciones.clinicaId, opciones);
      const membresia = await cliente.query<{ id: string }>(
        `insert into app.membresia (clinica_id, rol_id, sede_defecto_id, estado)
         values ($1, $2, $3, 'pendiente') returning id`,
        [opciones.clinicaId, rolId, opciones.sedeDefectoId ?? null],
      );
      const membresiaId = membresia.rows[0]?.id;
      if (!membresiaId) throw new Error('No se pudo crear la membresía pendiente.');
      for (const sedeId of opciones.sedeIds ?? []) {
        await cliente.query(
          'insert into app.usuario_sede (clinica_id, membresia_id, sede_id) values ($1, $2, $3)',
          [opciones.clinicaId, membresiaId, sedeId],
        );
      }
      const invitacion = await cliente.query<{ id: string; vence_en: Date }>(
        `insert into app.invitacion (clinica_id, membresia_id, email, nombre, token_hash, vence_en)
         values ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now() + interval '72 hours'))
         returning id, vence_en`,
        [
          opciones.clinicaId,
          membresiaId,
          email,
          nombre,
          tokenHash,
          opciones.venceEn?.toISOString() ?? null,
        ],
      );
      const fila = invitacion.rows[0];
      if (!fila) throw new Error('No se pudo crear la invitación.');
      return {
        membresiaId,
        invitacionId: fila.id,
        token,
        tokenHash,
        email,
        nombre,
        venceEn: fila.vence_en,
      };
    },
    SIN_VERIFICAR,
  );
}

/**
 * Crea un rol de la clínica (no de sistema) con su matriz, como administración (sin las reglas de
 * `app.proteger_acceso`). `permisos`: 'modulo:accion'. Por defecto sin todas las sedes, sin doble
 * factor y 30 minutos de inactividad.
 */
export async function crearRolDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    nombre?: string;
    permisos?: string[];
    todasLasSedes?: boolean;
    exigeMfa?: boolean;
  },
): Promise<{ rolId: string }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', '', true)");
      const { rows } = await cliente.query<{ id: string }>(
        `insert into app.rol (clinica_id, nombre, todas_las_sedes, exige_mfa)
         values ($1, $2, $3, $4) returning id`,
        [
          opciones.clinicaId,
          opciones.nombre ?? `Rol de prueba ${sufijo()}`,
          opciones.todasLasSedes ?? false,
          opciones.exigeMfa ?? false,
        ],
      );
      const rolId = rows[0]?.id;
      if (!rolId) throw new Error('No se pudo crear el rol de prueba.');
      for (const permiso of opciones.permisos ?? []) {
        const [modulo, accion] = permiso.split(':');
        await cliente.query(
          'insert into app.rol_permiso (clinica_id, rol_id, modulo, accion) values ($1, $2, $3, $4)',
          [opciones.clinicaId, rolId, modulo, accion],
        );
      }
      return { rolId };
    },
    SIN_VERIFICAR,
  );
}

/** Crea un profesional (activo), opcionalmente asociado a una membresía. */
export async function crearProfesionalDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    membresiaId?: string;
    nombre?: string;
    especialidad?: string;
    color?: string;
  },
): Promise<{ profesionalId: string }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', '', true)");
      const { rows } = await cliente.query<{ id: string }>(
        `insert into app.profesional (clinica_id, membresia_id, nombre, especialidad, color)
         values ($1, $2, $3, $4, $5) returning id`,
        [
          opciones.clinicaId,
          opciones.membresiaId ?? null,
          opciones.nombre ?? `Dra. Prueba ${sufijo()}`,
          opciones.especialidad ?? null,
          opciones.color ?? '#18BFB0',
        ],
      );
      const profesionalId = rows[0]?.id;
      if (!profesionalId) throw new Error('No se pudo crear el profesional de prueba.');
      return { profesionalId };
    },
    SIN_VERIFICAR,
  );
}

/** Crea un tratamiento activo del catálogo. Por defecto Gs. 150.000, IVA 10, 30 minutos. */
export async function crearTratamientoDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    nombre?: string;
    categoria?: string;
    precio?: number;
    iva?: TasaIva;
    duracionMin?: number;
  },
): Promise<{ tratamientoId: string }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', '', true)");
      const { rows } = await cliente.query<{ id: string }>(
        `insert into app.tratamiento (clinica_id, nombre, categoria, precio, iva, duracion_min)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [
          opciones.clinicaId,
          opciones.nombre ?? `Tratamiento ${sufijo()}`,
          opciones.categoria ?? null,
          opciones.precio ?? 150_000,
          opciones.iva ?? 10,
          opciones.duracionMin ?? 30,
        ],
      );
      const tratamientoId = rows[0]?.id;
      if (!tratamientoId) throw new Error('No se pudo crear el tratamiento de prueba.');
      return { tratamientoId };
    },
    SIN_VERIFICAR,
  );
}

/**
 * Registra los metadatos de un archivo (no guarda ningún contenido). Por defecto categoría
 * logo_clinica, almacén local, bucket «pruebas», ruta `<clinica_id>/<categoria>/<uuid>.png`.
 */
export async function crearArchivoDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    categoria?: CategoriaArchivo;
    sedeId?: string;
    /** Paciente del archivo (obligatorio con `firma_paciente`). */
    pacienteId?: string;
    /** Usuario del contexto (subido_por y created_by). Por defecto, el sistema (NULL). */
    usuarioId?: string;
  },
): Promise<{ archivoId: string; ruta: string }> {
  const categoria = opciones.categoria ?? 'logo_clinica';
  const ruta = `${opciones.clinicaId}/${categoria}/${randomUUID()}.png`;
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', $1, true)", [
        opciones.usuarioId ?? '',
      ]);
      const { rows } = await cliente.query<{ id: string }>(
        `insert into app.archivo (clinica_id, categoria, sede_id, paciente_id, almacen, bucket, ruta,
                                  nombre_original, tipo, bytes, ancho, alto, sha256)
         values ($1, $2, $3, $4, 'local', 'pruebas', $5, 'logo.png', 'image/png', 2048, 64, 64, $6)
         returning id`,
        [
          opciones.clinicaId,
          categoria,
          opciones.sedeId ?? null,
          opciones.pacienteId ?? null,
          ruta,
          randomBytes(32).toString('hex'),
        ],
      );
      const archivoId = rows[0]?.id;
      if (!archivoId) throw new Error('No se pudo crear el archivo de prueba.');
      return { archivoId, ruta };
    },
    SIN_VERIFICAR,
  );
}

/**
 * Crea un paciente activo (como alta del sistema: created_by NULL, sin las defensas de permisos).
 * Por defecto «Paciente <marca>» sin apellidos ni documentos. La base normaliza CI y teléfono. Con
 * `activo: false` queda dado de baja con motivo.
 */
export async function crearPacienteDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    nombres?: string;
    apellidos?: string | null;
    ci?: string | null;
    telefono?: string | null;
    /** `YYYY-MM-DD`. */
    fechaNac?: string | null;
    sexo?: 'F' | 'M' | null;
    activo?: boolean;
  },
): Promise<{ pacienteId: string }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', '', true)");
      const { rows } = await cliente.query<{ id: string }>(
        `insert into app.paciente (clinica_id, nombres, apellidos, ci, telefono, fecha_nac, sexo)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [
          opciones.clinicaId,
          opciones.nombres ?? `Paciente ${sufijo()}`,
          opciones.apellidos ?? null,
          opciones.ci ?? null,
          opciones.telefono ?? null,
          opciones.fechaNac ?? null,
          opciones.sexo ?? null,
        ],
      );
      const pacienteId = rows[0]?.id;
      if (!pacienteId) throw new Error('No se pudo crear el paciente de prueba.');
      if (opciones.activo === false) {
        await cliente.query(
          "update app.paciente set activo = false, motivo_baja = 'Baja de prueba' where id = $1",
          [pacienteId],
        );
      }
      return { pacienteId };
    },
    SIN_VERIFICAR,
  );
}

/**
 * Crea un vínculo «familiar es `tipo` de paciente» (la base crea el espejo). `familiarEs*` son las
 * marcas del otro lado (se guardan en el espejo).
 */
export async function crearRelacionDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    pacienteId: string;
    familiarId: string;
    tipo: TipoRelacion;
    esTutorLegal?: boolean;
    esResponsablePago?: boolean;
    familiarEsTutorLegal?: boolean;
    familiarEsResponsablePago?: boolean;
  },
): Promise<{ relacionId: string }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', '', true)");
      const { rows } = await cliente.query<{ id: string }>(
        `insert into app.paciente_relacion
           (clinica_id, paciente_id, familiar_id, tipo, es_tutor_legal, es_responsable_pago)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [
          opciones.clinicaId,
          opciones.pacienteId,
          opciones.familiarId,
          opciones.tipo,
          opciones.esTutorLegal ?? false,
          opciones.esResponsablePago ?? false,
        ],
      );
      const relacionId = rows[0]?.id;
      if (!relacionId) throw new Error('No se pudo crear el vínculo de prueba.');
      if (opciones.familiarEsTutorLegal || opciones.familiarEsResponsablePago) {
        await cliente.query(
          `update app.paciente_relacion set es_tutor_legal = $3, es_responsable_pago = $4
           where paciente_id = $1 and familiar_id = $2 and deleted_at is null`,
          [
            opciones.familiarId,
            opciones.pacienteId,
            opciones.familiarEsTutorLegal ?? false,
            opciones.familiarEsResponsablePago ?? false,
          ],
        );
      }
      return { relacionId };
    },
    SIN_VERIFICAR,
  );
}

/**
 * Crea una alerta manual (activa y de tipo alergia por defecto), como alta del sistema.
 */
export async function crearAlertaDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    pacienteId: string;
    tipo?: TipoAlerta;
    texto?: string;
    activa?: boolean;
  },
): Promise<{ alertaId: string }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', '', true)");
      const alertaId = randomUUID();
      await cliente.query(
        `insert into app.paciente_alerta (id, clinica_id, paciente_id, tipo, texto, activa)
         values ($1, $2, $3, $4, $5, $6)`,
        [
          alertaId,
          opciones.clinicaId,
          opciones.pacienteId,
          opciones.tipo ?? 'alergia',
          opciones.texto ?? 'Alergia a la penicilina',
          opciones.activa ?? true,
        ],
      );
      return { alertaId };
    },
    SIN_VERIFICAR,
  );
}

/** Archivo `firma_paciente` de un paciente (solo metadatos), para firmar una anamnesis. */
export async function crearFirmaDePrueba(
  admin: pg.Pool,
  opciones: { clinicaId: string; pacienteId: string },
): Promise<{ archivoId: string }> {
  const { archivoId } = await crearArchivoDePrueba(admin, {
    clinicaId: opciones.clinicaId,
    categoria: 'firma_paciente',
    pacienteId: opciones.pacienteId,
  });
  return { archivoId };
}

/** Respuesta a una pregunta de la anamnesis (forma de `respuestaSchema`). */
export interface RespuestaDePrueba {
  codigo: string;
  si?: boolean;
  opciones?: string[];
  texto?: string;
  numero?: number;
  detalle?: string;
}

/**
 * Guarda una versión de la anamnesis con `app.guardar_anamnesis` desde una sesión del dueño de las
 * tablas (sin las defensas de permisos, como alta del sistema: registrada_por NULL; o como
 * `usuarioId` si se pasa). Pasa por TODAS las validaciones del catálogo y del tutor. Crea la firma.
 * Por defecto: la versión siguiente a la vigente, sin respuestas, firmada por «Paciente de prueba»
 * (o, con `tutor`, por ese tutor con su CI).
 */
export async function crearAnamnesisDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    pacienteId: string;
    respuestas?: RespuestaDePrueba[];
    firmante?: string;
    tutor?: { nombre: string; ci: string };
    /** Por defecto, la vigente (la base la compara igual). */
    versionBase?: number | null;
    /** Por defecto, la del cuestionario de ahora. */
    huellaCatalogo?: string;
    signosVitales?: {
      presionSistolica?: number;
      presionDiastolica?: number;
      pulso?: number;
      pesoKg?: number;
    };
    usuarioId?: string;
  },
): Promise<{ anamnesisId: string; version: number; firmaArchivoId: string }> {
  const { archivoId } = await crearFirmaDePrueba(admin, opciones);
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', $1, true)", [
        opciones.usuarioId ?? '',
      ]);
      const vigente = await cliente.query<{ version: number | null }>(
        'select max(version) as version from app.anamnesis where clinica_id = $1 and paciente_id = $2',
        [opciones.clinicaId, opciones.pacienteId],
      );
      const base =
        opciones.versionBase !== undefined
          ? opciones.versionBase
          : (vigente.rows[0]?.version ?? null);
      const signos = opciones.signosVitales ?? {};
      const { rows } = await cliente.query<{ id: string; version: number }>(
        `select id, version from app.guardar_anamnesis($1, $2, coalesce($12, app.huella_catalogo()),
                                                        $3::jsonb, $4, $5, $6, $7, true,
                                                        $8, $9, $10, $11)`,
        [
          opciones.pacienteId,
          base,
          JSON.stringify(opciones.respuestas ?? []),
          opciones.tutor?.nombre ?? opciones.firmante ?? 'Paciente de prueba',
          opciones.tutor?.ci ?? null,
          opciones.tutor !== undefined,
          archivoId,
          signos.presionSistolica ?? null,
          signos.presionDiastolica ?? null,
          signos.pulso ?? null,
          signos.pesoKg ?? null,
          opciones.huellaCatalogo ?? null,
        ],
      );
      const fila = rows[0];
      if (!fila) throw new Error('No se pudo guardar la anamnesis de prueba.');
      return { anamnesisId: fila.id, version: fila.version, firmaArchivoId: archivoId };
    },
    SIN_VERIFICAR,
  );
}

// ---------------------------------------------------------------------------------------------
// Agenda (Sprint 5)
// ---------------------------------------------------------------------------------------------

const TODOS_LOS_DIAS = [0, 1, 2, 3, 4, 5, 6] as const;

/**
 * Horario de una sede: una fila por día de `dias` (0 = domingo … 6 = sábado; por defecto todos) de
 * `desde` a `hasta` (por defecto 06:00 a 22:00). Para un horario partido, llamala dos veces.
 */
export async function crearHorarioSedeDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    sedeId: string;
    dias?: readonly number[];
    desde?: string;
    hasta?: string;
    intervaloMin?: number;
  },
): Promise<{ horarioIds: string[] }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', '', true)");
      const horarioIds: string[] = [];
      for (const dia of opciones.dias ?? TODOS_LOS_DIAS) {
        const { rows } = await cliente.query<{ id: string }>(
          `insert into app.sede_horario (clinica_id, sede_id, dia_semana, hora_inicio, hora_fin, intervalo_min)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [
            opciones.clinicaId,
            opciones.sedeId,
            dia,
            opciones.desde ?? '06:00',
            opciones.hasta ?? '22:00',
            opciones.intervaloMin ?? 30,
          ],
        );
        horarioIds.push(rows[0]!.id);
      }
      return { horarioIds };
    },
    SIN_VERIFICAR,
  );
}

/**
 * Tramos de disponibilidad de un profesional en una sede: uno por día de `dias` (por defecto todos)
 * de `desde` a `hasta` (por defecto 06:00 a 22:00), con sillón fijo opcional.
 */
export async function crearTramoDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    profesionalId: string;
    sedeId: string;
    dias?: readonly number[];
    desde?: string;
    hasta?: string;
    sillonId?: string | null;
  },
): Promise<{ tramoIds: string[] }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', '', true)");
      const tramoIds: string[] = [];
      for (const dia of opciones.dias ?? TODOS_LOS_DIAS) {
        const { rows } = await cliente.query<{ id: string }>(
          `insert into app.profesional_disponibilidad
             (clinica_id, profesional_id, sede_id, dia_semana, hora_inicio, hora_fin, sillon_id)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [
            opciones.clinicaId,
            opciones.profesionalId,
            opciones.sedeId,
            dia,
            opciones.desde ?? '06:00',
            opciones.hasta ?? '22:00',
            opciones.sillonId ?? null,
          ],
        );
        tramoIds.push(rows[0]!.id);
      }
      return { tramoIds };
    },
    SIN_VERIFICAR,
  );
}

/** Bloqueo de agenda de un profesional [desde, hasta). Por defecto motivo «Congreso». */
export async function crearBloqueoDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    profesionalId: string;
    desde: Date | string;
    hasta: Date | string;
    motivo?: string;
  },
): Promise<{ bloqueoId: string }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', '', true)");
      const { rows } = await cliente.query<{ id: string }>(
        `insert into app.profesional_bloqueo (clinica_id, profesional_id, desde, hasta, motivo)
         values ($1, $2, $3, $4, $5) returning id`,
        [
          opciones.clinicaId,
          opciones.profesionalId,
          instante(opciones.desde),
          instante(opciones.hasta),
          opciones.motivo ?? 'Congreso',
        ],
      );
      return { bloqueoId: rows[0]!.id };
    },
    SIN_VERIFICAR,
  );
}

function instante(valor: Date | string): string {
  return valor instanceof Date ? valor.toISOString() : valor;
}

/** Camino de estados con el que la fábrica llega a cada estado (cada paso queda en el registro). */
const CAMINO_ESTADO: Record<EstadoTurno, EstadoTurno[]> = {
  agendada: [],
  confirmada: ['confirmada'],
  'en sala': ['confirmada', 'en sala'],
  atendida: ['confirmada', 'en sala', 'atendida'],
  ausente: ['ausente'],
  cancelada: ['cancelada'],
};

/**
 * Inserta un turno DIRECTO en la tabla, como sesión del dueño de las tablas: NO pasa por las reglas
 * de horario, permisos ni pasado (sirve para armar turnos en el pasado, en cualquier estado o en
 * sedes sin horario). Sí pasan las restricciones de la tabla (exclusión, FK, CHECK). Por defecto 30
 * minutos, `agendada`, sin sillón ni tratamiento. Para llegar a `estado` recorre el camino normal
 * (agendada → confirmada → en sala → atendida; ausente; cancelada con `motivoCancelacion`), así el
 * registro de estados queda como en la realidad. `usuarioId` (que exista) es el autor; por defecto,
 * el sistema (NULL). Para probar las reglas usá `crearTurno` de `@conecta/db`.
 */
export async function crearTurnoDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    sedeId: string;
    pacienteId: string;
    profesionalId: string;
    inicio: Date | string;
    duracionMin?: number;
    sillonId?: string | null;
    tratamientoId?: string | null;
    estado?: EstadoTurno;
    origen?: OrigenTurno;
    nota?: string | null;
    motivoCancelacion?: string;
    usuarioId?: string;
  },
): Promise<{ turnoId: string }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', $1, true)", [
        opciones.usuarioId ?? '',
      ]);
      const { rows } = await cliente.query<{ id: string }>(
        `insert into app.turno (clinica_id, sede_id, paciente_id, profesional_id, sillon_id,
                                tratamiento_id, inicio, duracion_min, origen, nota)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
        [
          opciones.clinicaId,
          opciones.sedeId,
          opciones.pacienteId,
          opciones.profesionalId,
          opciones.sillonId ?? null,
          opciones.tratamientoId ?? null,
          instante(opciones.inicio),
          opciones.duracionMin ?? 30,
          opciones.origen ?? 'recepcion',
          opciones.nota ?? null,
        ],
      );
      const turnoId = rows[0]?.id;
      if (!turnoId) throw new Error('No se pudo crear el turno de prueba.');
      for (const estado of CAMINO_ESTADO[opciones.estado ?? 'agendada']) {
        if (estado === 'cancelada') {
          const motivo = opciones.motivoCancelacion ?? 'Cancelado en la prueba';
          await cliente.query("select set_config('app.motivo_estado', $1, true)", [motivo]);
          await cliente.query(
            `update app.turno set estado = 'cancelada', cancelado_en = now(),
                    cancelado_por = app.usuario_actual(), motivo_cancelacion = $2
             where id = $1`,
            [turnoId, motivo],
          );
          await cliente.query("select set_config('app.motivo_estado', '', true)");
        } else {
          await cliente.query('update app.turno set estado = $2 where id = $1', [turnoId, estado]);
        }
      }
      return { turnoId };
    },
    SIN_VERIFICAR,
  );
}

export interface AgendaDePrueba {
  clinica: ClinicaDePrueba;
  sedeId: string;
  sillonId: string;
  profesionalId: string;
  pacienteId: string;
  /** Recepción con la sede asignada (y como sede por defecto). */
  recepcion: UsuarioDePrueba;
  horarioIds: string[];
  tramoIds: string[];
}

/**
 * Una clínica lista para agendar: sede abierta con un sillón y horario todos los días de `desde` a
 * `hasta` (por defecto 06:00 a 22:00), un profesional con un tramo igual en esa sede (sin sillón
 * fijo salvo `sillonFijo`), un paciente activo y una recepcionista con esa sede. Con `clinica`, la
 * arma dentro de esa clínica (otra sede, otro profesional).
 */
export async function crearAgendaDePrueba(
  admin: pg.Pool,
  opciones: {
    clinica?: ClinicaDePrueba;
    desde?: string;
    hasta?: string;
    sillonFijo?: boolean;
    nombreProfesional?: string;
  } = {},
): Promise<AgendaDePrueba> {
  const clinica = opciones.clinica ?? (await crearClinicaDePrueba(admin));
  const { clinicaId } = clinica;
  const { sedeId, sillonId } = await crearSedeDePrueba(admin, clinicaId);
  const horario = { desde: opciones.desde ?? '06:00', hasta: opciones.hasta ?? '22:00' };
  const { horarioIds } = await crearHorarioSedeDePrueba(admin, { clinicaId, sedeId, ...horario });
  const { profesionalId } = await crearProfesionalDePrueba(admin, {
    clinicaId,
    ...(opciones.nombreProfesional ? { nombre: opciones.nombreProfesional } : {}),
  });
  const { tramoIds } = await crearTramoDePrueba(admin, {
    clinicaId,
    profesionalId,
    sedeId,
    ...horario,
    sillonId: opciones.sillonFijo ? sillonId : null,
  });
  const { pacienteId } = await crearPacienteDePrueba(admin, { clinicaId });
  const recepcion = await crearUsuarioDePrueba(admin, {
    clinicaId,
    rol: 'recepcion',
    sedeIds: [sedeId],
    sedeDefectoId: sedeId,
  });
  return {
    clinica,
    sedeId,
    sillonId,
    profesionalId,
    pacienteId,
    recepcion,
    horarioIds,
    tramoIds,
  };
}

/**
 * Inserta un hallazgo del odontograma DIRECTO en la tabla, como sesión del dueño de las tablas: NO
 * pasa por `aplicarCambioOdontograma` (ni su bloqueo, ni el permiso), pero sí por las restricciones
 * de la tabla (CHECK, clase de Black, únicos de vigentes, «ausente» excluyente, FK). Sirve para
 * armar historia: `vigenteDesde`/`detectadoEn` en el pasado y filas ya cerradas (`vigenteHasta`).
 * Por defecto: `por_realizar` (null para «ausente»), vigente desde ahora, detectado por el sistema
 * (o por `usuarioId`, que tiene que existir). Para probar las reglas usá `aplicarCambioOdontograma`.
 */
export async function crearHallazgoDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    pacienteId: string;
    fdi: number;
    tipo: TipoHallazgo;
    cara?: Cara | null;
    claseBlack?: ClaseBlack | null;
    gradoMovilidad?: number | null;
    estado?: EstadoHallazgo | null;
    nota?: string | null;
    turnoId?: string | null;
    vigenteDesde?: Date | string;
    vigenteHasta?: Date | string | null;
    usuarioId?: string;
  },
): Promise<{ hallazgoId: string }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', $1, true)", [
        opciones.usuarioId ?? '',
      ]);
      const desde = opciones.vigenteDesde
        ? instante(opciones.vigenteDesde)
        : new Date().toISOString();
      const hasta = opciones.vigenteHasta ? instante(opciones.vigenteHasta) : null;
      const estado =
        opciones.estado !== undefined
          ? opciones.estado
          : opciones.tipo === 'ausente'
            ? null
            : 'por_realizar';
      const { rows } = await cliente.query<{ id: string }>(
        `insert into app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, cara, clase_black,
                                          grado_movilidad, estado, nota, turno_id, detectado_en,
                                          detectado_por, vigente_desde, vigente_hasta,
                                          realizado_en, realizado_por)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, app.usuario_actual(), $11, $12,
                 case when $8 = 'realizado' then $11::timestamptz end,
                 case when $8 = 'realizado' then app.usuario_actual() end)
         returning id`,
        [
          opciones.clinicaId,
          opciones.pacienteId,
          opciones.fdi,
          opciones.tipo,
          opciones.cara ?? null,
          opciones.claseBlack ?? null,
          opciones.gradoMovilidad ?? null,
          estado,
          opciones.nota ?? null,
          opciones.turnoId ?? null,
          desde,
          hasta,
        ],
      );
      const hallazgoId = rows[0]?.id;
      if (!hallazgoId) throw new Error('No se pudo crear el hallazgo de prueba.');
      return { hallazgoId };
    },
    SIN_VERIFICAR,
  );
}

/**
 * Inserta una entrada del historial de un diente DIRECTO en la tabla, como sesión del dueño (sin el
 * permiso; sí con la fecha no futura y los CHECK). Por defecto: hoy en la zona de la clínica,
 * diagnóstico «Caries», sin profesional, registrada por el sistema (o por `usuarioId`).
 */
export async function crearEntradaHistorialDePrueba(
  admin: pg.Pool,
  opciones: {
    clinicaId: string;
    pacienteId: string;
    fdi: number;
    /** `YYYY-MM-DD`. */
    fecha?: string;
    diagnostico?: string | null;
    tratamiento?: string | null;
    nota?: string | null;
    profesionalId?: string | null;
    usuarioId?: string;
  },
): Promise<{ entradaId: string }> {
  return conContextoCliente(
    admin,
    { clinicaId: opciones.clinicaId, usuarioId: randomUUID() },
    async (cliente) => {
      await cliente.query("select set_config('app.usuario_id', $1, true)", [
        opciones.usuarioId ?? '',
      ]);
      const { rows } = await cliente.query<{ id: string }>(
        `insert into app.historial_diente (clinica_id, paciente_id, fdi, fecha, diagnostico,
                                           tratamiento, nota, profesional_id)
         values ($1, $2, $3, coalesce($4::date, app.hoy_clinica()), $5, $6, $7, $8) returning id`,
        [
          opciones.clinicaId,
          opciones.pacienteId,
          opciones.fdi,
          opciones.fecha ?? null,
          opciones.diagnostico === undefined ? 'Caries' : opciones.diagnostico,
          opciones.tratamiento ?? null,
          opciones.nota ?? null,
          opciones.profesionalId ?? null,
        ],
      );
      const entradaId = rows[0]?.id;
      if (!entradaId) throw new Error('No se pudo crear la entrada de historial de prueba.');
      return { entradaId };
    },
    SIN_VERIFICAR,
  );
}
