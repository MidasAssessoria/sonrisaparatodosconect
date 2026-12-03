/**
 * Llamadas tipadas a las funciones SQL que app_api puede ejecutar. Casi todas corren dentro de una
 * transacción con contexto (`conContexto` o `conUsuario`) y actúan sobre el usuario y la clínica
 * del contexto: no reciben el usuario ni la clínica como parámetro. Las dos excepciones son las
 * públicas de invitación (`consultarInvitacion`, `aceptarInvitacion`), que corren sin contexto
 * (`sinContexto`) y resuelven la clínica por el token.
 */
import { createHash } from 'node:crypto';
import type {
  Accion,
  Agenda,
  AlertaManual,
  AlertaMedica,
  Anamnesis,
  CambiarEstadoTurno,
  CrearAnamnesis,
  CrearEntradaHistorial,
  Diagnosticos,
  CrearPaciente,
  Disponibilidad,
  EditarPaciente,
  EditarRelacion,
  EntradaHistorialDiente,
  EstadoHallazgo,
  EstadoMembresia,
  FILTROS_PACIENTES,
  Hallazgo,
  HallazgosDiente,
  HistorialDiente,
  Modulo,
  NuevoHallazgo,
  Odontograma,
  OpcionesAgenda,
  ResultadoCambioOdontograma,
  OrigenTurno,
  Paciente,
  PacienteResumen,
  Persona,
  Pregunta,
  Relacion,
  TIPOS_EVENTO_HISTORIAL,
  TipoAlerta,
  TipoPregunta,
  TipoRelacion,
  TurnoDetalle,
} from '@conecta/shared';
import { sql } from 'drizzle-orm';
import type { TransaccionConecta } from './contexto.js';
import {
  paciente,
  RESULTADOS_TOCAR_SESION,
  type AccionEvento,
  type GravedadAlerta,
  type IdiomaPaciente,
  type OrigenPaciente,
  type ResultadoTocarSesion,
  type SexoPaciente,
} from './esquema.js';

/** Filtro de la lista de pacientes (FILTROS_PACIENTES del contrato). */
export type FiltroPacientes = (typeof FILTROS_PACIENTES)[number];

function primera<T>(filas: T[], funcion: string): T {
  const fila = filas[0];
  if (fila === undefined) throw new Error(`${funcion} no devolvió ninguna fila.`);
  return fila;
}

/**
 * `app.tocar_sesion(sesion_id, inactividad_min)`: crea, renueva o vence la sesión del usuario del
 * contexto. No hace falta clínica en el contexto. Con `vencida`, el cierre queda escrito en esta
 * transacción: confirmala antes de responder `no_autenticado` (si se revierte, la sesión sigue
 * abierta). Lanza 42501 (`sesion_ajena`) si el id es de otra persona.
 */
export async function tocarSesion(
  tx: TransaccionConecta,
  sesionId: string,
  inactividadMin: number,
): Promise<ResultadoTocarSesion> {
  const { rows } = await tx.execute<{ resultado: string }>(
    sql`select app.tocar_sesion(${sesionId}::uuid, ${inactividadMin}::integer) as resultado`,
  );
  const resultado = primera(rows, 'app.tocar_sesion').resultado;
  if (!(RESULTADOS_TOCAR_SESION as readonly string[]).includes(resultado)) {
    throw new Error(`app.tocar_sesion devolvió un valor desconocido: ${resultado}.`);
  }
  return resultado as ResultadoTocarSesion;
}

/**
 * `app.cerrar_sesion(sesion_id)`: cierre por salida. `true` si la cerró ahora, `false` si ya
 * estaba cerrada. Si nunca se había tocado, la deja creada y cerrada. Lanza 42501 (`sesion_ajena`)
 * si el id es de otra persona.
 */
export async function cerrarSesion(tx: TransaccionConecta, sesionId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ cerrada: boolean }>(
    sql`select app.cerrar_sesion(${sesionId}::uuid) as cerrada`,
  );
  return primera(rows, 'app.cerrar_sesion').cerrada;
}

/**
 * `app.activar_mfa(token_emitido_en)`: marca el doble factor del usuario del contexto como activo.
 * `tokenEmitidoEn` es el `iat` del token aal2. Devuelve `false` (y no cambia nada) si ese token es
 * anterior o igual a la última baja del doble factor: la API tiene que tratarlo como aal1.
 */
export async function activarMfa(tx: TransaccionConecta, tokenEmitidoEn: Date): Promise<boolean> {
  const { rows } = await tx.execute<{ activo: boolean }>(
    sql`select app.activar_mfa(${tokenEmitidoEn.toISOString()}::timestamptz) as activo`,
  );
  return primera(rows, 'app.activar_mfa').activo;
}

/**
 * `app.desactivar_mfa()`: baja del doble factor del usuario del contexto. Devuelve
 * `mfa_desactivado_en`: tokens aal2 con `iat` hasta ese momento ya no cuentan.
 */
export async function desactivarMfa(tx: TransaccionConecta): Promise<Date> {
  const { rows } = await tx.execute<{ baja: Date | string }>(
    sql`select app.desactivar_mfa() as baja`,
  );
  const baja = primera(rows, 'app.desactivar_mfa').baja;
  return baja instanceof Date ? baja : new Date(baja);
}

export interface EventoAuditable {
  accion: AccionEvento;
  /** Nombre de una tabla auditada de app (p. ej. `sede`), o `sesion` con `ingresar`. */
  entidad: string;
  /** Registro afectado; tiene que existir en la clínica del contexto. */
  entidadId?: string | null | undefined;
  /** Objeto JSON de hasta 4096 bytes. Va a `despues`. */
  detalle?: Record<string, unknown> | null | undefined;
  /** Solo para eventos sobre un conjunto (sin `entidadId`) o igual a la sede del registro. */
  sedeId?: string | null | undefined;
}

/**
 * `app.registrar_evento(...)`: ver/exportar/enviar/ingresar. Devuelve el id de la fila de
 * auditoría (con `ingresar`, el de la ya existente si esa sesión ya ingresó en esta clínica).
 * Errores: 22023 si los datos no sirven; 42501 sin contexto, sin membresía activa o con la clínica
 * dada de baja.
 */
export async function registrarEvento(
  tx: TransaccionConecta,
  evento: EventoAuditable,
): Promise<string> {
  const detalle =
    evento.detalle === undefined || evento.detalle === null ? null : JSON.stringify(evento.detalle);
  const { rows } = await tx.execute<{ id: string }>(
    sql`select app.registrar_evento(${evento.accion}, ${evento.entidad},
          ${evento.entidadId ?? null}::uuid, ${detalle}::jsonb, ${evento.sedeId ?? null}::uuid) as id`,
  );
  return primera(rows, 'app.registrar_evento').id;
}

// ---------------------------------------------------------------------------------------------
// Invitaciones
// ---------------------------------------------------------------------------------------------

function fecha(valor: Date | string): Date {
  return valor instanceof Date ? valor : new Date(valor);
}

function isoONulo(valor: Date | string | null): string | null {
  return valor === null ? null : fecha(valor).toISOString();
}

/**
 * Hash con el que la base guarda y busca un token de invitación: SHA-256 del token (UTF-8) en hex
 * (64 caracteres en minúsculas). La base nunca ve el token; la API lo genera (p. ej. 32 bytes
 * aleatorios en base64url), lo devuelve una sola vez en el enlace y pasa acá solo el hash.
 */
export function hashTokenInvitacion(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export interface DatosInvitacion {
  nombre: string;
  /** Se guarda en minúsculas y sin espacios alrededor. */
  email: string;
  rolId: string;
  sedeIds: readonly string[];
  /** Tiene que estar entre `sedeIds`. */
  sedeDefectoId?: string | null | undefined;
  /** `hashTokenInvitacion(token)`. */
  tokenHash: string;
  /** Por defecto, dentro de 72 horas. Entre ahora y 30 días. */
  venceEn?: Date | null | undefined;
}

export interface ResultadoCrearInvitacion {
  membresiaId: string;
  invitacionId: string;
  venceEn: Date;
}

/**
 * `app.crear_invitacion(...)` (permiso `personal:crear`, con contexto): crea la membresía pendiente
 * sin usuario (rol, sedes, sede por defecto) y su invitación, que vence a las 72 horas si no se
 * indica `venceEn`. Corre como app_api: la base aplica `app.proteger_acceso` y
 * `app.proteger_invitacion`.
 * Errores (campo `constraint`): `acceso_*` (42501), `asignacion_rol_superior` /
 * `asignacion_todas_las_sedes` (42501, el rol da más que el del actor), `acceso_fuera_de_sedes`
 * (42501, una sede que el actor no ve), `rol_inactivo` (23514), `invitacion_ya_es_miembro` (23505),
 * `invitacion_abierta_email` (23505, ya hay una invitación abierta para ese correo),
 * `invitacion_vencimiento` / `invitacion_sede_defecto` / `sede_dada_de_baja` (22023),
 * `invitacion_email_check` / `invitacion_nombre_check` / `invitacion_token_hash_check` (23514), FK
 * `membresia_rol_fkey` / `usuario_sede_sede_fkey` (23503).
 */
export async function crearInvitacion(
  tx: TransaccionConecta,
  datos: DatosInvitacion,
): Promise<ResultadoCrearInvitacion> {
  const { rows } = await tx.execute<{
    membresia_id: string;
    invitacion_id: string;
    vence_en: Date | string;
  }>(
    sql`select membresia_id, invitacion_id, vence_en from app.crear_invitacion(
          ${datos.nombre}, ${datos.email}, ${datos.rolId}::uuid,
          ${`{${datos.sedeIds.join(',')}}`}::uuid[], ${datos.sedeDefectoId ?? null}::uuid,
          ${datos.tokenHash}, ${datos.venceEn ? datos.venceEn.toISOString() : null}::timestamptz)`,
  );
  const fila = primera(rows, 'app.crear_invitacion');
  return {
    membresiaId: fila.membresia_id,
    invitacionId: fila.invitacion_id,
    venceEn: fecha(fila.vence_en),
  };
}

/**
 * `app.reenviar_invitacion(membresia, token_hash, vence_en)` (permiso `personal:crear`, con
 * contexto): anula la invitación abierta de esa membresía pendiente y crea otra con el mismo correo y
 * nombre (vence a las 72 horas si no se indica). El token viejo deja de servir. Errores:
 * `invitacion_no_encontrada` (P0002), `invitacion_membresia` (42501, la membresía ya no está
 * pendiente), `acceso_fuera_de_sedes` y `asignacion_rol_superior` / `asignacion_todas_las_sedes`
 * (42501: reenviar es volver a dar ese rol), los de `crearInvitacion`.
 */
export async function reenviarInvitacion(
  tx: TransaccionConecta,
  membresiaId: string,
  tokenHash: string,
  venceEn?: Date | null,
): Promise<{ invitacionId: string; venceEn: Date }> {
  const { rows } = await tx.execute<{ invitacion_id: string; vence_en: Date | string }>(
    sql`select invitacion_id, vence_en from app.reenviar_invitacion(
          ${membresiaId}::uuid, ${tokenHash}, ${venceEn ? venceEn.toISOString() : null}::timestamptz)`,
  );
  const fila = primera(rows, 'app.reenviar_invitacion');
  return { invitacionId: fila.invitacion_id, venceEn: fecha(fila.vence_en) };
}

/**
 * `app.anular_invitacion(membresia, motivo)` (permiso `personal:anular` o `personal:editar`, con
 * contexto): anula la invitación abierta y deja la membresía pendiente sin usuario en `inactivo`,
 * con el motivo también como `motivo_baja` de la membresía.
 * Errores: `invitacion_no_encontrada` (P0002, no hay membresía pendiente sin usuario con ese id),
 * `invitacion_anulacion_check` (22023, motivo vacío), `acceso_*` (42501, también
 * `acceso_fuera_de_sedes`).
 */
export async function anularInvitacion(
  tx: TransaccionConecta,
  membresiaId: string,
  motivo: string,
): Promise<void> {
  await tx.execute(sql`select app.anular_invitacion(${membresiaId}::uuid, ${motivo})`);
}

/** Lo que `app.consultar_invitacion` deja ver de una invitación vigente. */
export interface InvitacionConsultada {
  /** Nombre de la clínica. */
  clinica: string;
  /** Nombre del rol. */
  rol: string;
  /** Nombre de la persona invitada. */
  nombre: string;
  /** Correo invitado, completo (la API lo enmascara para la respuesta pública). */
  email: string;
  venceEn: Date;
  /**
   * Ya hay una identidad en `app.usuario` con ese correo (la persona es o fue miembro de alguna
   * clínica). NO dice si hay cuenta en Supabase Auth: una cuenta invitada que nunca aceptó nada no
   * tiene fila acá. Para elegir el siguiente paso, la API tiene que mirar Auth.
   */
  usuarioExiste: boolean;
}

/**
 * `app.consultar_invitacion(token_hash)`: público, sin contexto (usá `sinContexto`). `null` si el
 * token no existe, venció, se usó, se anuló o la membresía ya no está pendiente: no distingue el
 * caso (la API responde `no_encontrado`).
 */
export async function consultarInvitacion(
  tx: TransaccionConecta,
  tokenHash: string,
): Promise<InvitacionConsultada | null> {
  const { rows } = await tx.execute<{
    clinica: string;
    rol: string;
    nombre: string;
    email: string;
    vence_en: Date | string;
    usuario_existe: boolean;
  }>(
    sql`select clinica, rol, nombre, email, vence_en, usuario_existe
        from app.consultar_invitacion(${tokenHash})`,
  );
  const fila = rows[0];
  if (!fila) return null;
  return {
    clinica: fila.clinica,
    rol: fila.rol,
    nombre: fila.nombre,
    email: fila.email,
    venceEn: fecha(fila.vence_en),
    usuarioExiste: fila.usuario_existe,
  };
}

export interface AceptacionInvitacion {
  /** `hashTokenInvitacion(token)`. */
  tokenHash: string;
  /**
   * Id de Supabase Auth VERIFICADO por la API: el `sub` del JWT de quien acepta, cuyo correo la API
   * confirmó con la Admin API (contrato de personal, paso 3). La cuenta puede haber nacido antes (al
   * invitar con `inviteUserByEmail`, o mucho antes): la base no asume nada sobre eso.
   */
  usuarioId: string;
  /** Correo VERIFICADO y confirmado de esa cuenta. */
  email: string;
}

/**
 * `app.aceptar_invitacion(token_hash, usuario_id, email)`: público, sin contexto (usá
 * `sinContexto`). Crea la fila de `app.usuario` si todavía no existe (con el nombre de la
 * invitación), le pone el usuario a la membresía, la activa y marca la invitación usada; todo
 * auditado en esa clínica con la persona como autora. Devuelve la clínica.
 * Una segunda llamada con el mismo token falla; de varias simultáneas gana una.
 * La base confía en `usuarioId` y `email`: la API tiene que haberlos verificado (JWT + correo
 * confirmado en Auth).
 * Errores (campo `constraint`): `invitacion_no_vigente` (P0002, sin distinguir el motivo),
 * `invitacion_otro_correo` y `invitacion_otra_cuenta` (42501), `membresia_usuario_clinica_key`
 * (23505, ya tiene una membresía en esa clínica), `usuario_email_unico` (23505, carrera con otra
 * cuenta del mismo correo).
 */
export async function aceptarInvitacion(
  tx: TransaccionConecta,
  aceptacion: AceptacionInvitacion,
): Promise<string> {
  const { rows } = await tx.execute<{ clinica_id: string }>(
    sql`select app.aceptar_invitacion(${aceptacion.tokenHash}, ${aceptacion.usuarioId}::uuid,
          ${aceptacion.email}) as clinica_id`,
  );
  return primera(rows, 'app.aceptar_invitacion').clinica_id;
}

// ---------------------------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------------------------

export interface PermisoRol {
  modulo: Modulo;
  accion: Accion;
}

/**
 * `app.reemplazar_permisos_rol(rol, permisos)` (con contexto): la matriz del rol pasa a ser
 * exactamente `permisos`; lo que falta queda `activo = false` (no se borra) y lo que vuelve se
 * reactiva (primero revoca, después agrega). Devuelve cuántos permisos activos quedan. Permiso de la
 * base: `configuracion:editar`, o `configuracion:crear` si el rol se creó en esta misma transacción
 * por el mismo usuario. Salvo para un dueño, el rol (si está activo) tiene que quedar con permisos
 * incluidos en los del actor, y los roles de sistema no se tocan.
 * Errores: `rol_no_encontrado` (P0002), `acceso_propio` (su propio rol), `acceso_rol_dueno` (el rol
 * dueño), `rol_sistema_solo_dueno`, `rol_permisos_ajenos`, `acceso_sin_permiso` (42501),
 * `rol_permiso_modulo_check` / `rol_permiso_accion_check` (23514).
 *
 * Al editar un rol, llamala ANTES de cambiar sus atributos (o con
 * `SET CONSTRAINTS app.rol_limite_actor, app.rol_permiso_limite_actor DEFERRED`): el control de
 * `rol_permisos_ajenos` mira el rol al terminar cada sentencia, y un cambio de nombre de un rol que
 * todavía tiene permisos que el actor no tiene falla aunque la matriz nueva los quite.
 */
export async function reemplazarPermisosRol(
  tx: TransaccionConecta,
  rolId: string,
  permisos: readonly PermisoRol[],
): Promise<number> {
  const lista = permisos.map((p) => `${p.modulo}:${p.accion}`);
  const { rows } = await tx.execute<{ cantidad: number }>(
    sql`select app.reemplazar_permisos_rol(${rolId}::uuid, ${`{${lista.join(',')}}`}::text[]) as cantidad`,
  );
  return primera(rows, 'app.reemplazar_permisos_rol').cantidad;
}

/**
 * `app.desactivar_rol(rol, motivo)` (con contexto): desactiva un rol activo y guarda el motivo
 * (obligatorio; la base lo borra si el rol se reactiva). Permiso de la base: `configuracion:anular`
 * o `configuracion:editar`. Errores: `baja_sin_motivo` (23514), `rol_no_encontrado` (P0002, no hay
 * un rol ACTIVO con ese id en la clínica), `rol_en_uso` / `rol_dueno_activo` (23514),
 * `rol_motivo_baja_check` (23514, más de 500 caracteres), `acceso_*` / `rol_sistema_solo_dueno`
 * (42501).
 */
export async function desactivarRol(
  tx: TransaccionConecta,
  rolId: string,
  motivo: string,
): Promise<void> {
  await tx.execute(sql`select app.desactivar_rol(${rolId}::uuid, ${motivo})`);
}

// ---------------------------------------------------------------------------------------------
// Personal
// ---------------------------------------------------------------------------------------------

/**
 * `app.desactivar_membresia(membresia, motivo)` (con contexto): pasa una membresía ACTIVA a
 * `inactivo` y guarda el motivo (obligatorio; la base lo borra al reactivar). Permiso de la base:
 * `personal:anular` o `personal:editar`. Una pendiente se da de baja con `anularInvitacion`.
 * Errores: `baja_sin_motivo` (23514), `membresia_no_activa` (P0002), `membresia_motivo_baja_check`
 * (23514, más de 500 caracteres), `acceso_*` (42501, también `acceso_fuera_de_sedes`),
 * `membresia_ultimo_dueno` (23514).
 */
export async function desactivarMembresia(
  tx: TransaccionConecta,
  membresiaId: string,
  motivo: string,
): Promise<void> {
  await tx.execute(sql`select app.desactivar_membresia(${membresiaId}::uuid, ${motivo})`);
}

/**
 * `app.membresia_en_alcance(membresia)` (con contexto): `true` si el usuario del contexto puede ver
 * y modificar esa membresía por sede: su rol ve todas las sedes, o las sedes vigentes de la
 * membresía están todas entre las suyas (una con todas las sedes, nunca; una sin sedes, siempre).
 * `false` también si la membresía no es de la clínica. Es el mismo criterio que aplica la base al
 * modificar (`acceso_fuera_de_sedes`): sirve para responder 404 antes de intentar.
 */
export async function membresiaEnAlcance(
  tx: TransaccionConecta,
  membresiaId: string,
): Promise<boolean> {
  const { rows } = await tx.execute<{ en_alcance: boolean }>(
    sql`select app.membresia_en_alcance(${membresiaId}::uuid)
               and exists (select 1 from app.membresia m
                           where m.clinica_id = app.clinica_actual() and m.id = ${membresiaId}::uuid)
               as en_alcance`,
  );
  return primera(rows, 'app.membresia_en_alcance').en_alcance;
}

// ---------------------------------------------------------------------------------------------
// Listado de personal (GET /personal, contrato personaSchema)
// ---------------------------------------------------------------------------------------------

type FilaPersona = {
  membresia_id: string;
  usuario_id: string | null;
  nombre: string;
  email: string;
  telefono: string | null;
  rol_id: string;
  rol_codigo: string | null;
  rol_nombre: string;
  estado: EstadoMembresia;
  sede_ids: string[] | null;
  sede_defecto_id: string | null;
  ultimo_acceso: Date | string | null;
  mfa_activo: boolean;
  invitacion_vence_en: Date | string | null;
  profesional_id: string | null;
};

/**
 * Personas (membresías) de la clínica del contexto que el usuario del contexto puede ver, con la
 * forma de `personaSchema`. Corre como app_api con RLS: de una membresía activa o inactiva con
 * usuario salen los datos de su usuario; de una pendiente (o anulada) sin usuario, el nombre y el
 * correo de su última invitación (que son de esta clínica). Nunca muestra el perfil de alguien con
 * una membresía pendiente (usuario_ver).
 * Alcance por sede (`app.membresia_en_alcance`, la base filtra): quien ve todas las sedes ve a
 * todos; si no, solo a las personas cuyas sedes están todas entre las suyas (no a quien ve todas).
 * `invitacionVenceEn`: solo si su última invitación sigue abierta (aunque esté vencida).
 * `rol.codigo`: solo para roles de sistema. `sedeIds`: las sedes activas de usuario_sede que no
 * están dadas de baja. `sedeDefectoId`: null si su sede está dada de baja.
 * Con `membresiaId`, solo esa (lista vacía si no es de la clínica o está fuera del alcance).
 */
export async function listarPersonal(
  tx: TransaccionConecta,
  opciones: { membresiaId?: string | undefined } = {},
): Promise<Persona[]> {
  const filtro = opciones.membresiaId ? sql`and m.id = ${opciones.membresiaId}::uuid` : sql``;
  const { rows } = await tx.execute<FilaPersona>(sql`
    select m.id as membresia_id, m.usuario_id, m.estado,
           (select s.id from app.sede s
            where s.clinica_id = m.clinica_id and s.id = m.sede_defecto_id
              and s.deleted_at is null) as sede_defecto_id,
           coalesce(u.nombre, i.nombre, '') as nombre,
           coalesce(u.email, i.email, '') as email,
           u.telefono, u.ultimo_acceso, coalesce(u.mfa_activo, false) as mfa_activo,
           r.id as rol_id, case when r.es_sistema then r.codigo end as rol_codigo,
           r.nombre as rol_nombre,
           array(select us.sede_id::text from app.usuario_sede us
                 join app.sede s on s.clinica_id = us.clinica_id and s.id = us.sede_id
                 where us.clinica_id = m.clinica_id and us.membresia_id = m.id and us.activo
                   and s.deleted_at is null
                 order by us.sede_id) as sede_ids,
           case when i.usada_en is null and i.anulada_en is null then i.vence_en end
             as invitacion_vence_en,
           p.id as profesional_id
    from app.membresia m
    join app.rol r on r.clinica_id = m.clinica_id and r.id = m.rol_id
    left join app.usuario u on u.id = m.usuario_id
    left join lateral (
      select x.nombre, x.email, x.vence_en, x.usada_en, x.anulada_en
      from app.invitacion x
      where x.clinica_id = m.clinica_id and x.membresia_id = m.id
      order by x.created_at desc, x.id desc
      limit 1
    ) i on true
    left join app.profesional p on p.clinica_id = m.clinica_id and p.membresia_id = m.id
    where m.clinica_id = app.clinica_actual() and app.membresia_en_alcance(m.id) ${filtro}
    order by lower(coalesce(u.nombre, i.nombre, '')), m.id`);
  return rows.map((f) => ({
    membresiaId: f.membresia_id,
    usuarioId: f.usuario_id,
    nombre: f.nombre,
    email: f.email,
    telefono: f.telefono,
    rol: { id: f.rol_id, codigo: f.rol_codigo, nombre: f.rol_nombre },
    estado: f.estado,
    sedeIds: f.sede_ids ?? [],
    sedeDefectoId: f.sede_defecto_id,
    ultimoAcceso: isoONulo(f.ultimo_acceso),
    mfaActivo: f.mfa_activo,
    invitacionVenceEn: isoONulo(f.invitacion_vence_en),
    profesionalId: f.profesional_id,
  }));
}

// ---------------------------------------------------------------------------------------------
// Pacientes (Sprint 3, migraciones 0019–0027)
// ---------------------------------------------------------------------------------------------
//
// Todo corre como app_api con el contexto de la clínica: RLS y `app.proteger_pacientes` deciden.
// Permisos que exige la base (además de los de la API): alta pacientes:crear; edición
// pacientes:editar; desactivar/reactivar pacientes:anular; vínculos pacientes:editar; alertas
// ficha_clinica:editar (y ver para cargar, desactivar o tocar una inactiva); nota interna
// ficha_clinica:editar y ver. La nota interna y las alertas inactivas solo se LEEN con
// ficha_clinica:ver (si no, no existen: estas funciones devuelven null o no las incluyen), y lo
// mismo su historial en audit_log. Edad, pediátrico y con alerta salen de un solo lugar de la base
// (`app.resumen_pacientes`). Nombres de regla de los errores: `RESTRICCIONES_PACIENTES`
// (src/esquema.ts).

/** Fila que devuelven `app.buscar_pacientes`, `app.listar_pacientes` y `app.pacientes_con_ci`. */
type FilaResumen = {
  id: string;
  nombres: string;
  apellidos: string | null;
  ci: string | null;
  sexo: SexoPaciente | null;
  telefono: string | null;
  fecha_nac: string | null;
  edad: number | null;
  pediatrico: boolean;
  con_alerta: boolean;
  activo: boolean;
};

const COLUMNAS_RESUMEN = sql.raw(
  'id, nombres, apellidos, ci, sexo, telefono, fecha_nac::text as fecha_nac, edad, pediatrico, con_alerta, activo',
);

function resumen(f: FilaResumen): PacienteResumen {
  return {
    id: f.id,
    nombres: f.nombres,
    apellidos: f.apellidos,
    ci: f.ci,
    sexo: f.sexo,
    telefono: f.telefono,
    fechaNac: f.fecha_nac,
    edad: f.edad,
    pediatrico: f.pediatrico,
    conAlerta: f.con_alerta,
    activo: f.activo,
  };
}

const ahoraSql = (ahora: Date | undefined) =>
  ahora ? sql`${ahora.toISOString()}::timestamptz` : sql`now()`;

export interface OpcionesBuscarPacientes {
  /** 1..1000; por defecto 6 (el buscador global). */
  limite?: number | undefined;
  /** Por defecto solo activos (el contrato del buscador). */
  incluirInactivos?: boolean | undefined;
  /** Momento con el que se calculan edad y pediátrico. Por defecto, ahora. */
  ahora?: Date | undefined;
}

/**
 * `app.buscar_pacientes(texto, limite, incluir_inactivos, ahora)`: buscador por nombre (sin tildes,
 * mayúsculas ni puntuación, la ñ cuenta: igual que `normalizarBusqueda` de @conecta/shared), CI (con
 * o sin puntos, con o sin ceros a la izquierda) o teléfono (en cualquier formato). Todos los
 * términos tienen que aparecer. Orden: CI o teléfono exacto, después los que empiezan una palabra,
 * después el resto; dentro de cada grupo, activos primero y por apellidos, nombres. Un texto sin
 * letras ni dígitos devuelve `[]` (la regla de «menos de 2 caracteres» la aplica la API).
 * Errores: `pacientes_limite` (22023).
 */
export async function buscarPacientes(
  tx: TransaccionConecta,
  texto: string,
  opciones: OpcionesBuscarPacientes = {},
): Promise<PacienteResumen[]> {
  const { rows } = await tx.execute<FilaResumen>(
    sql`select ${COLUMNAS_RESUMEN} from app.buscar_pacientes(${texto}, ${opciones.limite ?? 6}::integer,
          ${opciones.incluirInactivos ?? false}::boolean, ${ahoraSql(opciones.ahora)})`,
  );
  return rows.map(resumen);
}

export interface ConsultaListarPacientes {
  /** Búsqueda opcional (misma regla que `buscarPacientes`). */
  texto?: string | undefined;
  /** Por defecto `todos`. `todos`, `pediatricos` y `con_alerta` muestran solo activos. */
  filtro?: FiltroPacientes | undefined;
  /** `siguienteCursor` de la página anterior. */
  cursor?: string | null | undefined;
  /** 1..1000; por defecto 50. */
  limite?: number | undefined;
  ahora?: Date | undefined;
}

/**
 * `app.listar_pacientes(...)`: una página de la lista, ordenada por apellidos (o, si no tiene, por
 * nombres), nombres e id (sin tildes ni puntuación; la ñ entre la n y la o). `siguienteCursor` es
 * opaco (null si no hay más): lleva la posición de la última fila de la página tal como se vio, y
 * la página siguiente empieza justo después de esa posición, sin repetidos ni saltos, aunque ese
 * paciente (u otro) se renombre o se agreguen pacientes entre una página y la otra. Se pasa tal
 * cual; no se arma ni se interpreta. Errores: `cursor_invalido`, `pacientes_filtro`,
 * `pacientes_limite` (22023).
 */
export async function listarPacientes(
  tx: TransaccionConecta,
  consulta: ConsultaListarPacientes = {},
): Promise<{ items: PacienteResumen[]; siguienteCursor: string | null }> {
  const limite = consulta.limite ?? 50;
  const { rows } = await tx.execute<FilaResumen & { cursor: string }>(
    sql`select ${COLUMNAS_RESUMEN}, cursor from app.listar_pacientes(${consulta.texto ?? null}::text,
          ${consulta.filtro ?? 'todos'}::text, ${consulta.cursor ?? null}::text,
          ${limite + 1}::integer, ${ahoraSql(consulta.ahora)})`,
  );
  const pagina = rows.slice(0, limite);
  const ultima = pagina[pagina.length - 1];
  return {
    items: pagina.map(resumen),
    siguienteCursor: rows.length > limite && ultima ? ultima.cursor : null,
  };
}

/**
 * `app.pacientes_con_ci(ci, excluir)`: pacientes de la clínica (activos primero, también inactivos)
 * con esa CI, normalizada como la guarda la base. Para el 409 de CI repetida (`existente`). Con
 * `excluirId`, sin ese paciente (al editar).
 */
export async function pacientesConCi(
  tx: TransaccionConecta,
  ci: string,
  excluirId?: string | null,
): Promise<PacienteResumen[]> {
  const { rows } = await tx.execute<FilaResumen>(
    sql`select ${COLUMNAS_RESUMEN} from app.pacientes_con_ci(${ci}, ${excluirId ?? null}::uuid)`,
  );
  return rows.map(resumen);
}

/** Datos de alta de un paciente: los de `CrearPaciente` sin `confirmarCiDuplicada`. */
export type DatosPaciente = Omit<CrearPaciente, 'confirmarCiDuplicada'>;
/** Cambios de un paciente: los de `EditarPaciente` sin `confirmarCiDuplicada` (null borra). */
export type CambiosPaciente = Omit<EditarPaciente, 'confirmarCiDuplicada'>;

/**
 * Alta de un paciente (INSERT como app_api; `pacientes:crear`). No mira la CI repetida: eso lo hace
 * la API antes con `pacientesConCi`. Devuelve el id. `origen` por defecto `recepcion`.
 * Errores: `pacientes_sin_permiso` (42501), los CHECK de `RESTRICCIONES_PACIENTES` (23514),
 * `paciente_fecha_nac_futura` (23514).
 */
export async function crearPaciente(
  tx: TransaccionConecta,
  datos: DatosPaciente,
  opciones: { origen?: OrigenPaciente } = {},
): Promise<string> {
  const filas = await tx
    .insert(paciente)
    .values({
      clinicaId: sql`app.clinica_actual()`,
      nombres: datos.nombres,
      apellidos: datos.apellidos ?? null,
      ci: datos.ci ?? null,
      ruc: datos.ruc ?? null,
      fechaNac: datos.fechaNac ?? null,
      sexo: datos.sexo ?? null,
      telefono: datos.telefono ?? null,
      email: datos.email ?? null,
      ciudad: datos.ciudad ?? null,
      direccion: datos.direccion ?? null,
      idioma: datos.idioma ?? 'es',
      aceptaWhatsapp: datos.aceptaWhatsapp ?? false,
      origen: opciones.origen ?? 'recepcion',
    })
    .returning({ id: paciente.id });
  return primera(filas, 'insert paciente').id;
}

/**
 * Edición de un paciente (UPDATE como app_api; `pacientes:editar`). Solo cambia lo que viene
 * (`undefined` no toca, `null` borra). `notaInterna`, si viene, se guarda con
 * `guardarNotaInterna` (`ficha_clinica:editar`). Devuelve false si el paciente no es de la clínica.
 */
export async function editarPaciente(
  tx: TransaccionConecta,
  pacienteId: string,
  cambios: CambiosPaciente,
): Promise<boolean> {
  const { notaInterna, ...datos } = cambios;
  const valores: Partial<typeof paciente.$inferInsert> = {};
  const campos = [
    'nombres',
    'apellidos',
    'ci',
    'ruc',
    'fechaNac',
    'sexo',
    'telefono',
    'email',
    'ciudad',
    'direccion',
    'idioma',
    'aceptaWhatsapp',
  ] as const;
  for (const campo of campos) {
    if (datos[campo] !== undefined) Object.assign(valores, { [campo]: datos[campo] });
  }
  const existe = await tx
    .select({ id: paciente.id })
    .from(paciente)
    .where(sql`${paciente.id} = ${pacienteId}::uuid`);
  if (existe.length === 0) return false;
  if (Object.keys(valores).length > 0) {
    await tx
      .update(paciente)
      .set(valores)
      .where(sql`${paciente.id} = ${pacienteId}::uuid`);
  }
  if (notaInterna !== undefined) await guardarNotaInterna(tx, pacienteId, notaInterna);
  return true;
}

/**
 * La ficha completa con la forma de `Paciente` del contrato, o null si no es de la clínica.
 * `notaInterna` es null si el usuario del contexto no tiene `ficha_clinica:ver` (la base no la
 * deja ver) o si no hay nota. `alertas`: las activas. `alertasMedicas`: las derivadas de la
 * anamnesis vigente (las ve cualquiera de la clínica, ver `alertasMedicas`). `relaciones`: los vínculos activos vistos
 * desde este paciente. NO registra la lectura: la API llama a
 * `registrarEvento(tx, { accion: 'ver', entidad: 'paciente', entidadId })`.
 */
export async function obtenerPaciente(
  tx: TransaccionConecta,
  pacienteId: string,
  opciones: { ahora?: Date | undefined } = {},
): Promise<Paciente | null> {
  const { rows } = await tx.execute<
    FilaResumen & {
      ruc: string | null;
      email: string | null;
      ciudad: string | null;
      direccion: string | null;
      idioma: IdiomaPaciente;
      acepta_whatsapp: boolean;
      origen: OrigenPaciente;
      motivo_baja: string | null;
      created_at: Date | string;
      nota_interna: string | null;
    }
  >(sql`
    select r.id, r.nombres, r.apellidos, r.ci, r.telefono, r.fecha_nac::text as fecha_nac, r.edad,
           r.pediatrico, r.con_alerta, r.activo, r.sexo,
           p.ruc, p.email, p.ciudad, p.direccion, p.idioma, p.acepta_whatsapp,
           p.origen, p.motivo_baja, p.created_at,
           (select n.texto from app.paciente_nota n
            where n.clinica_id = p.clinica_id and n.paciente_id = p.id) as nota_interna
    from app.resumen_pacientes(${ahoraSql(opciones.ahora)}) r
    join app.paciente p on p.clinica_id = r.clinica_id and p.id = r.id
    where r.id = ${pacienteId}::uuid`);
  const fila = rows[0];
  if (!fila) return null;
  const alertas = await listarAlertas(tx, pacienteId);
  const medicas = await alertasMedicas(tx, pacienteId);
  const relaciones = await listarRelaciones(tx, pacienteId, opciones);
  return {
    ...resumen(fila),
    ruc: fila.ruc,
    email: fila.email,
    ciudad: fila.ciudad,
    direccion: fila.direccion,
    idioma: fila.idioma,
    aceptaWhatsapp: fila.acepta_whatsapp,
    origen: fila.origen,
    notaInterna: fila.nota_interna,
    alertas,
    alertasMedicas: medicas,
    relaciones,
    motivoBaja: fila.motivo_baja,
    creadoEn: fecha(fila.created_at).toISOString(),
  };
}

/**
 * `app.desactivar_paciente(paciente, motivo)`: `pacientes:anular` y motivo obligatorio. `false` si
 * ya estaba inactivo. Errores: `baja_sin_motivo` (23514), `paciente_no_encontrado` (P0002),
 * `paciente_motivo_baja_check` (23514, más de 500 caracteres), `pacientes_sin_permiso` (42501).
 */
export async function desactivarPaciente(
  tx: TransaccionConecta,
  pacienteId: string,
  motivo: string,
): Promise<boolean> {
  const { rows } = await tx.execute<{ cambio: boolean }>(
    sql`select app.desactivar_paciente(${pacienteId}::uuid, ${motivo}) as cambio`,
  );
  return primera(rows, 'app.desactivar_paciente').cambio;
}

/**
 * `app.reactivar_paciente(paciente)`: `pacientes:anular`; borra el motivo de baja. `false` si ya
 * estaba activo. Errores: `paciente_no_encontrado` (P0002), `pacientes_sin_permiso` (42501).
 */
export async function reactivarPaciente(
  tx: TransaccionConecta,
  pacienteId: string,
): Promise<boolean> {
  const { rows } = await tx.execute<{ cambio: boolean }>(
    sql`select app.reactivar_paciente(${pacienteId}::uuid) as cambio`,
  );
  return primera(rows, 'app.reactivar_paciente').cambio;
}

// Grupo familiar ------------------------------------------------------------------------------

export interface DatosRelacion {
  /** Paciente de la ficha (el de la ruta). */
  pacienteId: string;
  familiarId: string;
  /** Qué es el familiar para el paciente («hijo»: el familiar es hijo del paciente). */
  tipo: TipoRelacion;
  /** El paciente es tutor legal del familiar. */
  esTutorLegal?: boolean | undefined;
  /** El paciente paga por el familiar. */
  esResponsablePago?: boolean | undefined;
  /** El familiar es tutor legal del paciente (se guarda en el otro sentido). */
  familiarEsTutorLegal?: boolean | undefined;
  /** El familiar paga por el paciente (se guarda en el otro sentido). */
  familiarEsResponsablePago?: boolean | undefined;
}

type FilaRelacion = {
  id: string;
  familiar_id: string;
  nombre: string;
  edad: number | null;
  ci: string | null;
  tipo: TipoRelacion;
  es_tutor_legal: boolean;
  es_responsable_pago: boolean;
  familiar_es_tutor_legal: boolean;
  familiar_es_responsable_pago: boolean;
};

function relacionDe(f: FilaRelacion): Relacion {
  return {
    id: f.id,
    familiar: { id: f.familiar_id, nombre: f.nombre, edad: f.edad, ci: f.ci },
    tipo: f.tipo,
    esTutorLegal: f.es_tutor_legal,
    esResponsablePago: f.es_responsable_pago,
    familiarEsTutorLegal: f.familiar_es_tutor_legal,
    familiarEsResponsablePago: f.familiar_es_responsable_pago,
  };
}

function consultaRelaciones(filtro: ReturnType<typeof sql>, ahora: Date | undefined) {
  return sql`
    select r.id, f.id as familiar_id,
           f.nombres || coalesce(' ' || f.apellidos, '') as nombre, f.edad, f.ci,
           r.tipo, r.es_tutor_legal, r.es_responsable_pago,
           coalesce(e.es_tutor_legal, false) as familiar_es_tutor_legal,
           coalesce(e.es_responsable_pago, false) as familiar_es_responsable_pago
    from app.paciente_relacion r
    join app.resumen_pacientes(${ahoraSql(ahora)}) f on f.clinica_id = r.clinica_id and f.id = r.familiar_id
    left join app.paciente_relacion e
      on e.clinica_id = r.clinica_id and e.paciente_id = r.familiar_id
     and e.familiar_id = r.paciente_id and e.deleted_at is null
    where r.clinica_id = app.clinica_actual() and r.deleted_at is null and ${filtro}
    order by f.orden_apellidos collate "C", f.orden_nombres collate "C", f.id`;
}

/**
 * `app.crear_relacion(...)`: crea el vínculo y su espejo (con el tipo inverso: madre/padre ↔ hijo
 * según el sexo, abuelo ↔ nieto, tutor ↔ tutelado; hermano, pareja y otro iguales) en la misma
 * transacción, con las marcas de los dos lados (`familiarEs*` van en el espejo). El tipo del espejo
 * sigue al sexo: si cambia el sexo del paciente, la base lo recalcula. Devuelve la `Relacion` vista
 * desde `pacienteId`. Permiso de la base: pacientes:editar.
 * Errores: `paciente_relacion_par_activo` (23505, ya están vinculados), `paciente_relacion_consigo_mismo`
 * y `relacion_tipo_sexo` / `relacion_marca_un_sentido` / `relacion_espejo_inconsistente` (23514),
 * `relacion_paciente_inactivo` (22023), `paciente_relacion_paciente_fkey` /
 * `paciente_relacion_familiar_fkey` (23503, paciente de otra clínica o inexistente),
 * `paciente_relacion_tipo_check` (23514), `pacientes_sin_permiso` (42501).
 */
export async function crearRelacion(
  tx: TransaccionConecta,
  datos: DatosRelacion,
): Promise<Relacion> {
  const { rows } = await tx.execute<{ id: string }>(
    sql`select app.crear_relacion(${datos.pacienteId}::uuid, ${datos.familiarId}::uuid, ${datos.tipo},
          ${datos.esTutorLegal ?? false}::boolean, ${datos.esResponsablePago ?? false}::boolean,
          ${datos.familiarEsTutorLegal ?? false}::boolean,
          ${datos.familiarEsResponsablePago ?? false}::boolean) as id`,
  );
  const id = primera(rows, 'app.crear_relacion').id;
  const creada = await tx.execute<FilaRelacion>(
    consultaRelaciones(sql`r.id = ${id}::uuid`, undefined),
  );
  return relacionDe(primera(creada.rows, 'paciente_relacion'));
}

/**
 * `app.editar_relacion(relacion, ...)`: cambia las marcas de un vínculo activo vistas desde el lado
 * `relacionId` (el id de cualquiera de los dos sentidos): `esTutorLegal`/`esResponsablePago` de
 * este lado y `familiarEsTutorLegal`/`familiarEsResponsablePago` del otro; lo que no viene no
 * cambia. Las cuatro se aplican juntas (se puede pasar la tutoría de un lado al otro en un pedido).
 * Devuelve la `Relacion` vista desde `relacionId` (haya cambiado algo o no). Errores:
 * `relacion_no_encontrada` (P0002), `relacion_dada_de_baja` (22023), `relacion_marca_un_sentido`
 * y `relacion_espejo_inconsistente` (23514), `pacientes_sin_permiso` (42501).
 */
export async function editarRelacion(
  tx: TransaccionConecta,
  relacionId: string,
  cambios: EditarRelacion,
): Promise<Relacion> {
  await tx.execute(
    sql`select app.editar_relacion(${relacionId}::uuid, ${cambios.esTutorLegal ?? null}::boolean,
          ${cambios.esResponsablePago ?? null}::boolean, ${cambios.familiarEsTutorLegal ?? null}::boolean,
          ${cambios.familiarEsResponsablePago ?? null}::boolean)`,
  );
  const { rows } = await tx.execute<FilaRelacion>(
    consultaRelaciones(sql`r.id = ${relacionId}::uuid`, undefined),
  );
  return relacionDe(primera(rows, 'paciente_relacion'));
}

/**
 * `app.baja_relacion(relacion, motivo)`: da de baja el vínculo y su espejo (motivo opcional).
 * `false` si ya estaba dado de baja. Errores: `relacion_no_encontrada` (P0002),
 * `pacientes_sin_permiso` (42501).
 */
export async function bajaRelacion(
  tx: TransaccionConecta,
  relacionId: string,
  motivo?: string | null,
): Promise<boolean> {
  const { rows } = await tx.execute<{ cambio: boolean }>(
    sql`select app.baja_relacion(${relacionId}::uuid, ${motivo ?? null}::text) as cambio`,
  );
  return primera(rows, 'app.baja_relacion').cambio;
}

/** Vínculos activos de un paciente, vistos desde su ficha, ordenados por el nombre del familiar. */
export async function listarRelaciones(
  tx: TransaccionConecta,
  pacienteId: string,
  opciones: { ahora?: Date | undefined } = {},
): Promise<Relacion[]> {
  const { rows } = await tx.execute<FilaRelacion>(
    consultaRelaciones(sql`r.paciente_id = ${pacienteId}::uuid`, opciones.ahora),
  );
  return rows.map(relacionDe);
}

// Alertas manuales y nota interna ---------------------------------------------------------------

/** Datos de una alerta manual nueva (`crearAlertaSchema` del contrato). */
export interface DatosAlerta {
  tipo: TipoAlerta;
  texto: string;
}

type FilaAlerta = {
  id: string;
  tipo: TipoAlerta;
  texto: string;
  activa: boolean;
  created_at: Date | string;
  creada_por: string | null;
};

function consultaAlertas(filtro: ReturnType<typeof sql>) {
  return sql`
    select a.id, a.tipo, a.texto, a.activa, a.created_at, u.nombre as creada_por
    from app.paciente_alerta a left join app.usuario u on u.id = a.creada_por
    where a.clinica_id = app.clinica_actual() and ${filtro}
    order by a.created_at, a.id`;
}

function alertaDe(f: FilaAlerta): AlertaManual {
  return {
    id: f.id,
    tipo: f.tipo,
    texto: f.texto,
    activa: f.activa,
    creadaEn: fecha(f.created_at).toISOString(),
    creadaPor: f.creada_por,
  };
}

/**
 * Alertas manuales de un paciente (activas; con `incluirInactivas`, también las inactivas, que la base
 * solo muestra a quien tiene `ficha_clinica:ver`), las más viejas primero. `creadaPor` es el nombre.
 */
export async function listarAlertas(
  tx: TransaccionConecta,
  pacienteId: string,
  opciones: { incluirInactivas?: boolean | undefined } = {},
): Promise<AlertaManual[]> {
  const filtro = opciones.incluirInactivas
    ? sql`a.paciente_id = ${pacienteId}::uuid`
    : sql`a.paciente_id = ${pacienteId}::uuid and a.activa`;
  const { rows } = await tx.execute<FilaAlerta>(consultaAlertas(filtro));
  return rows.map(alertaDe);
}

/** Una alerta por id (o null si no es de la clínica, o si es inactiva y falta `ficha_clinica:ver`). */
export async function obtenerAlerta(
  tx: TransaccionConecta,
  alertaId: string,
): Promise<AlertaManual | null> {
  const { rows } = await tx.execute<FilaAlerta>(consultaAlertas(sql`a.id = ${alertaId}::uuid`));
  return rows[0] ? alertaDe(rows[0]) : null;
}

/**
 * `app.crear_alerta(paciente, tipo, texto)`: alerta manual activa (`ficha_clinica:editar`) de tipo
 * `alergia` o `condicion`. Devuelve la alerta. Errores: `ficha_clinica_sin_permiso` (42501),
 * `paciente_alerta_texto_check` (23514, 3 a 200 caracteres), `paciente_alerta_tipo_check` (23514),
 * `paciente_alerta_paciente_fkey` (23503).
 */
export async function crearAlerta(
  tx: TransaccionConecta,
  pacienteId: string,
  datos: DatosAlerta,
): Promise<AlertaManual> {
  const { rows } = await tx.execute<{ id: string }>(
    sql`select app.crear_alerta(${pacienteId}::uuid, ${datos.tipo}, ${datos.texto}) as id`,
  );
  const alerta = await obtenerAlerta(tx, primera(rows, 'app.crear_alerta').id);
  if (!alerta) throw new Error('app.crear_alerta no dejó ver la alerta creada.');
  return alerta;
}

/**
 * `app.cambiar_alerta(alerta, activa)`: activa o desactiva (`ficha_clinica:editar` y, para
 * desactivar o reactivar, también `ficha_clinica:ver`; desactivar queda en auditoría como «anular»).
 * `false` si ya estaba así. Errores: `alerta_no_encontrada` (P0002; también una inactiva para quien
 * no tiene `ficha_clinica:ver`), `ficha_clinica_sin_permiso` (42501).
 */
export async function cambiarAlerta(
  tx: TransaccionConecta,
  alertaId: string,
  activa: boolean,
): Promise<boolean> {
  const { rows } = await tx.execute<{ cambio: boolean }>(
    sql`select app.cambiar_alerta(${alertaId}::uuid, ${activa}::boolean) as cambio`,
  );
  return primera(rows, 'app.cambiar_alerta').cambio;
}

/**
 * `app.guardar_nota_interna(paciente, texto)`: crea o reemplaza la nota interna; `null` o vacío la
 * borra (`ficha_clinica:editar` y `ficha_clinica:ver`). Errores: `ficha_clinica_sin_permiso` (42501), `paciente_nota_texto_check`
 * (23514, más de 2000 caracteres), `paciente_nota_paciente_fkey` (23503).
 */
export async function guardarNotaInterna(
  tx: TransaccionConecta,
  pacienteId: string,
  texto: string | null,
): Promise<void> {
  await tx.execute(sql`select app.guardar_nota_interna(${pacienteId}::uuid, ${texto}::text)`);
}

/** La nota interna, o null si no hay o si el usuario del contexto no tiene `ficha_clinica:ver`. */
export async function leerNotaInterna(
  tx: TransaccionConecta,
  pacienteId: string,
): Promise<string | null> {
  const { rows } = await tx.execute<{ texto: string | null }>(
    sql`select n.texto from app.paciente_nota n
        where n.clinica_id = app.clinica_actual() and n.paciente_id = ${pacienteId}::uuid`,
  );
  return rows[0]?.texto ?? null;
}

/** `app.tiene_permiso(modulo, accion)`: lo que la base cree del usuario del contexto. */
export async function tienePermisoEnBase(
  tx: TransaccionConecta,
  modulo: Modulo,
  accion: Accion,
): Promise<boolean> {
  const { rows } = await tx.execute<{ tiene: boolean }>(
    sql`select app.tiene_permiso(${modulo}, ${accion}) as tiene`,
  );
  return primera(rows, 'app.tiene_permiso').tiene;
}

// ---------------------------------------------------------------------------------------------
// Anamnesis (Sprint 4, migraciones 0028–0030)
// ---------------------------------------------------------------------------------------------

/**
 * Lo que la API necesita de un error de la base para responder sin leer el mensaje: el nombre de
 * regla o restricción (`constraint`) y el campo del contrato (`column`), p. ej.
 * `respuestas.alergias`, `firmante.ci`, `versionBase`, `preguntas.embarazo`. `codigoPregunta` es
 * el código de la pregunta cuando el campo es `respuestas.<codigo>` o `preguntas.<codigo>`. Recorre
 * la cadena de `cause` (Drizzle envuelve el error de `pg`). null si no es un error de Postgres.
 */
export interface CampoDeError {
  codigoPg: string;
  restriccion: string | null;
  campo: string | null;
  codigoPregunta: string | null;
}

export function campoDeError(error: unknown): CampoDeError | null {
  let actual: unknown = error;
  for (let i = 0; i < 5 && actual; i++) {
    if (typeof actual === 'object' && actual !== null) {
      const e = actual as {
        code?: unknown;
        constraint?: unknown;
        column?: unknown;
        severity?: unknown;
      };
      if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code) && 'severity' in e) {
        const campo = typeof e.column === 'string' && e.column !== '' ? e.column : null;
        const pregunta = campo ? /^(?:respuestas|preguntas)\.([a-z0-9_]{2,40})$/.exec(campo) : null;
        return {
          codigoPg: e.code,
          restriccion: typeof e.constraint === 'string' ? e.constraint : null,
          campo,
          codigoPregunta: pregunta?.[1] ?? null,
        };
      }
      actual = (actual as { cause?: unknown }).cause;
    } else {
      return null;
    }
  }
  return null;
}

type FilaPregunta = {
  codigo: string;
  seccion: number;
  orden: number;
  texto: string;
  tipo: TipoPregunta;
  opciones: Pregunta['opciones'];
  alerta_si: Pregunta['alertaSiSi'];
  con_detalle: boolean;
  unidad: string | null;
  minimo: string | null;
  maximo: string | null;
  solo_sexo: 'F' | null;
  obligatoria: boolean;
  activa: boolean;
};

const numeroONulo = (v: string | number | null): number | null => (v === null ? null : Number(v));

function preguntaDe(f: FilaPregunta): Pregunta {
  return {
    codigo: f.codigo,
    seccion: f.seccion,
    orden: f.orden,
    texto: f.texto,
    tipo: f.tipo,
    opciones: f.opciones,
    alertaSiSi: f.alerta_si,
    conDetalle: f.con_detalle,
    unidad: f.unidad,
    minimo: numeroONulo(f.minimo),
    maximo: numeroONulo(f.maximo),
    soloSexo: f.solo_sexo,
    obligatoria: f.obligatoria,
    activa: f.activa,
  };
}

/**
 * El cuestionario de la clínica del contexto con la forma de `preguntaSchema`, por sección, orden
 * y código. Por defecto solo las activas (`GET /anamnesis/preguntas`); con `incluirInactivas`,
 * todas, las activas primero (lo que responde el `PUT` y `GET /anamnesis/preguntas/catalogo`). La
 * tabla la lee cualquiera de la clínica sin permisos especiales en la base (no es dato del
 * paciente): alcanza con `configuracion:editar`, sin `ficha_clinica:ver`. El permiso de cada ruta
 * lo pone la API.
 */
export async function catalogoPreguntas(
  tx: TransaccionConecta,
  opciones: { incluirInactivas?: boolean | undefined } = {},
): Promise<CatalogoPreguntas> {
  // Una sola sentencia: las preguntas y la huella salen de la misma instantánea.
  const { rows } = await tx.execute<{ huella: string } & Partial<FilaPregunta>>(sql`
    select h.huella, q.*
    from (select app.huella_catalogo() as huella) h
    left join lateral (
      select q.codigo, q.seccion, q.orden, q.texto, q.tipo, q.opciones, q.alerta_si, q.con_detalle,
             q.unidad, q.minimo::text as minimo, q.maximo::text as maximo, q.solo_sexo,
             q.obligatoria, q.activa
      from app.anamnesis_pregunta q
      where q.clinica_id = app.clinica_actual()
        and (${opciones.incluirInactivas ?? false}::boolean or q.activa)) q on true
    order by q.activa desc, q.seccion, q.orden, q.codigo`);
  const huella = primera(rows, 'app.huella_catalogo').huella;
  return {
    preguntas: rows.filter((f) => f.codigo != null).map((f) => preguntaDe(f as FilaPregunta)),
    huella,
  };
}

/** El cuestionario y su huella (`catalogoPreguntasSchema`). */
export interface CatalogoPreguntas {
  preguntas: Pregunta[];
  /**
   * Huella del cuestionario ACTIVO (`app.huella_catalogo()`): el formulario la manda al guardar
   * (`huellaCatalogo`). No depende de `incluirInactivas`.
   */
  huella: string;
}

/**
 * `app.reemplazar_preguntas_anamnesis(preguntas)`: `PUT /anamnesis/preguntas`
 * (`configuracion:editar`). Crea o actualiza cada pregunta por `codigo` (estable) y deja inactivas
 * las que no vienen; una inactiva se reactiva mandándola de nuevo. Completa los valores por defecto
 * del contrato. Devuelve el catálogo completo, incluidas las inactivas (las activas primero), y la
 * huella nueva. Hasta 500 preguntas en el pedido y en total (activas + inactivas).
 * Errores (con `column` = `preguntas.<codigo>`, ver `campoDeError`): `configuracion_sin_permiso`
 * (42501), `anamnesis_catalogo_invalido`, `anamnesis_catalogo_lleno`, `anamnesis_pregunta_invalida`,
 * `anamnesis_pregunta_repetida` (22023), y los CHECK de la tabla con su nombre (23514, p. ej.
 * `anamnesis_pregunta_tipo_campos`, `anamnesis_pregunta_opciones_check`).
 */
export async function reemplazarPreguntas(
  tx: TransaccionConecta,
  preguntas: readonly Pregunta[],
): Promise<CatalogoPreguntas> {
  await tx.execute(
    sql`select app.reemplazar_preguntas_anamnesis(${JSON.stringify(preguntas)}::jsonb)`,
  );
  return catalogoPreguntas(tx, { incluirInactivas: true });
}

/**
 * Datos de una versión nueva: los de `CrearAnamnesis` del contrato sin el PNG (la API lo guarda
 * antes como archivo `firma_paciente` de ESTE paciente, con `archivo.paciente_id`) y con el id de
 * ese archivo.
 */
export type DatosAnamnesis = Omit<
  CrearAnamnesis,
  'firmaPng' | 'declaracionVeracidad' | 'signosVitales'
> & {
  firmaArchivoId: string;
  declaracionVeracidad: boolean;
  signosVitales?: CrearAnamnesis['signosVitales'] | undefined;
};

/**
 * `app.guardar_anamnesis(...)`: guarda la versión siguiente (`ficha_clinica:crear` y
 * `ficha_clinica:ver`) con los textos de las preguntas copiados y la alerta médica calculada con
 * las reglas del catálogo de este momento; esas alertas pasan a ser las vigentes. Devuelve el id y
 * el número de versión. La API registra después la lectura si devuelve la versión completa.
 * Errores (nombre en `constraint`, campo en `column`; ver `RESTRICCIONES_ANAMNESIS` y
 * `campoDeError`): `anamnesis_conflicto_version` (40001, `column = versionBase`: otra versión
 * guardada en el medio), `anamnesis_conflicto_catalogo` (40001, `column = huellaCatalogo`: el
 * cuestionario cambió; se compara con el bloqueo del cuestionario tomado, con READ COMMITTED),
 * `ficha_clinica_sin_permiso` (42501), `paciente_no_encontrado` (P0002),
 * `anamnesis_paciente_inactivo`, `anamnesis_pregunta_desconocida`, `anamnesis_respuesta_repetida`,
 * `anamnesis_respuesta_invalida`, `anamnesis_opcion_desconocida`, `anamnesis_numero_fuera_de_rango`,
 * `anamnesis_obligatoria_sin_responder`, `anamnesis_pregunta_no_aplica` (todas con
 * `column = respuestas.<codigo>`), `anamnesis_firmante_nombre`, `anamnesis_firmante_ci`,
 * `anamnesis_tutor_requerido`, `anamnesis_tutor_sin_ci`, `anamnesis_sin_firma`,
 * `anamnesis_firma_invalida`, `anamnesis_sin_declaracion`, `anamnesis_signos_vitales` (22023).
 */
export async function guardarAnamnesis(
  tx: TransaccionConecta,
  pacienteId: string,
  datos: DatosAnamnesis,
): Promise<{ id: string; version: number }> {
  const signos = datos.signosVitales ?? {};
  const { rows } = await tx.execute<{ id: string; version: number }>(sql`
    select id, version from app.guardar_anamnesis(
      ${pacienteId}::uuid, ${datos.versionBase}::integer, ${datos.huellaCatalogo}::text,
      ${JSON.stringify(datos.respuestas)}::jsonb,
      ${datos.firmante.nombre}::text, ${datos.firmante.ci ?? null}::text,
      ${datos.firmante.esTutor}::boolean, ${datos.firmaArchivoId}::uuid,
      ${datos.declaracionVeracidad}::boolean, ${signos.presionSistolica ?? null}::integer,
      ${signos.presionDiastolica ?? null}::integer, ${signos.pulso ?? null}::integer,
      ${signos.pesoKg ?? null}::numeric)`);
  return primera(rows, 'app.guardar_anamnesis');
}

/** Resumen de una versión (`anamnesisResumenSchema`). */
export type AnamnesisResumen = Pick<
  Anamnesis,
  'version' | 'fecha' | 'registradaPor' | 'alertas'
> & {
  firmante: { nombre: string; esTutor: boolean };
};

/** Una versión completa (`anamnesisSchema`) sin la URL de la firma: la arma la API con el archivo. */
export type AnamnesisGuardada = Omit<Anamnesis, 'firmaUrl'> & { firmaArchivoId: string };

type FilaAnamnesis = {
  id: string;
  paciente_id: string;
  version: number;
  created_at: Date | string;
  registrada_por: string | null;
  firmante_nombre: string;
  firmante_ci: string | null;
  es_tutor: boolean;
  firma_archivo_id: string;
  presion_sistolica: number | null;
  presion_diastolica: number | null;
  pulso: number | null;
  peso_kg: string | null;
  alertas: number;
  es_vigente: boolean;
};

const consultaAnamnesis = (filtro: ReturnType<typeof sql>) => sql`
  select a.id, a.paciente_id, a.version, a.created_at, u.nombre as registrada_por,
         a.firmante_nombre, a.firmante_ci, a.es_tutor, a.firma_archivo_id, a.presion_sistolica,
         a.presion_diastolica, a.pulso, a.peso_kg::text as peso_kg,
         (select count(*)::int from app.anamnesis_alerta d
          where d.clinica_id = a.clinica_id and d.anamnesis_id = a.id) as alertas,
         a.version = (select max(o.version) from app.anamnesis o
                      where o.clinica_id = a.clinica_id and o.paciente_id = a.paciente_id) as es_vigente
  from app.anamnesis a left join app.usuario u on u.id = a.registrada_por
  where a.clinica_id = app.clinica_actual() and ${filtro}`;

/**
 * Versiones de la anamnesis del paciente, de la más nueva a la más vieja (`ficha_clinica:ver`: sin
 * ese permiso la base no muestra ninguna), y `requiereTutor`: el paciente es menor de
 * `clinica.edad_tutor` a la fecha de hoy en la zona de la clínica (false sin fecha de nacimiento o
 * si el paciente no es de la clínica). `ahora` solo cambia esa fecha (para probar bordes).
 */
export async function listarAnamnesis(
  tx: TransaccionConecta,
  pacienteId: string,
  opciones: { ahora?: Date | undefined } = {},
): Promise<{ versiones: AnamnesisResumen[]; requiereTutor: boolean }> {
  const { rows } = await tx.execute<FilaAnamnesis>(
    sql`${consultaAnamnesis(sql`a.paciente_id = ${pacienteId}::uuid`)} order by a.version desc`,
  );
  const tutor = await tx.execute<{ requiere: boolean }>(sql`
    select app.requiere_tutor(p.fecha_nac, ${ahoraSql(opciones.ahora)}) as requiere
    from app.paciente p where p.clinica_id = app.clinica_actual() and p.id = ${pacienteId}::uuid`);
  return {
    versiones: rows.map((f) => ({
      version: f.version,
      fecha: fecha(f.created_at).toISOString(),
      registradaPor: f.registrada_por,
      firmante: { nombre: f.firmante_nombre, esTutor: f.es_tutor },
      alertas: f.alertas,
    })),
    requiereTutor: tutor.rows[0]?.requiere ?? false,
  };
}

type FilaRespuesta = {
  pregunta_codigo: string;
  seccion: number;
  pregunta_texto: string;
  tipo: TipoPregunta;
  unidad: string | null;
  respuesta_si: boolean | null;
  opciones: string[] | null;
  etiquetas: string[] | null;
  texto: string | null;
  numero: string | null;
  detalle: string | null;
};

type FilaAlertaMedica = {
  codigo: string;
  tipo: TipoAlerta;
  texto: string;
  detalle: string | null;
  gravedad: GravedadAlerta;
  grupo_alergia: string | null;
};

function alertaMedicaDe(f: FilaAlertaMedica): AlertaMedica {
  return {
    tipo: f.tipo,
    texto: f.texto,
    detalle: f.detalle,
    gravedad: f.gravedad,
    grupoAlergia: f.grupo_alergia,
    codigo: f.codigo,
  };
}

/**
 * Una versión completa (`version` = número, o `'vigente'` para la última), o null si no existe, si
 * el paciente no es de la clínica o si falta `ficha_clinica:ver` (la base no la muestra). Respuestas
 * por sección y orden de la pregunta al guardar, con las copias del texto y de las etiquetas;
 * `alertasMedicas`: las que dejó ESA versión. NO registra la lectura: la API llama a
 * `registrarEvento(tx, { accion: 'ver', entidad: 'anamnesis', entidadId: id })` y arma `firmaUrl`
 * con `firmaArchivoId`.
 */
export async function obtenerAnamnesis(
  tx: TransaccionConecta,
  pacienteId: string,
  version: number | 'vigente',
): Promise<AnamnesisGuardada | null> {
  const filtroVersion =
    version === 'vigente'
      ? sql`a.version = (select max(o.version) from app.anamnesis o
                         where o.clinica_id = a.clinica_id and o.paciente_id = a.paciente_id)`
      : sql`a.version = ${version}::integer`;
  const { rows } = await tx.execute<FilaAnamnesis>(
    consultaAnamnesis(sql`a.paciente_id = ${pacienteId}::uuid and ${filtroVersion}`),
  );
  const f = rows[0];
  if (!f) return null;
  const respuestas = await tx.execute<FilaRespuesta>(sql`
    select r.pregunta_codigo, r.seccion, r.pregunta_texto, r.tipo, r.unidad, r.respuesta_si, r.opciones,
           r.etiquetas, r.texto, r.numero::text as numero, r.detalle
    from app.anamnesis_respuesta r
    where r.clinica_id = app.clinica_actual() and r.anamnesis_id = ${f.id}::uuid
    order by r.seccion, r.orden, r.pregunta_codigo`);
  const alertas = await tx.execute<FilaAlertaMedica>(sql`
    select codigo, tipo, texto, detalle, gravedad, grupo_alergia
    from app.alertas_medicas(${pacienteId}::uuid, ${f.id}::uuid)`);
  return {
    id: f.id,
    pacienteId: f.paciente_id,
    version: f.version,
    fecha: fecha(f.created_at).toISOString(),
    registradaPor: f.registrada_por,
    firmante: { nombre: f.firmante_nombre, ci: f.firmante_ci, esTutor: f.es_tutor },
    alertas: f.alertas,
    respuestas: respuestas.rows.map((r) => {
      const guardada: AnamnesisGuardada['respuestas'][number] = {
        codigo: r.pregunta_codigo,
        pregunta: r.pregunta_texto,
        seccion: r.seccion,
        tipo: r.tipo,
        etiquetas: r.etiquetas ?? [],
        unidad: r.unidad,
      };
      if (r.respuesta_si !== null) guardada.si = r.respuesta_si;
      if (r.opciones !== null) guardada.opciones = r.opciones;
      if (r.texto !== null) guardada.texto = r.texto;
      if (r.numero !== null) guardada.numero = Number(r.numero);
      if (r.detalle !== null) guardada.detalle = r.detalle;
      return guardada;
    }),
    signosVitales: {
      presionSistolica: f.presion_sistolica,
      presionDiastolica: f.presion_diastolica,
      pulso: f.pulso,
      pesoKg: numeroONulo(f.peso_kg),
    },
    alertasMedicas: alertas.rows.map(alertaMedicaDe),
    firmaArchivoId: f.firma_archivo_id,
    esVigente: f.es_vigente,
  };
}

/**
 * `app.alertas_medicas(paciente)`: la alerta médica del paciente, derivada de su anamnesis vigente
 * (vacía si no tiene): texto de la regla, tipo, gravedad, grupo de alergia y código de la
 * pregunta. La ve cualquiera de la clínica (la API exige `pacientes:ver`). `detalle` (el texto
 * libre de la respuesta, el mismo en todas las alertas de una pregunta) solo con
 * `ficha_clinica:ver`; para los demás la base devuelve null (sale de la respuesta, que sin ese
 * permiso no existe).
 */
export async function alertasMedicas(
  tx: TransaccionConecta,
  pacienteId: string,
): Promise<AlertaMedica[]> {
  const { rows } = await tx.execute<FilaAlertaMedica>(
    sql`select codigo, tipo, texto, detalle, gravedad, grupo_alergia
        from app.alertas_medicas(${pacienteId}::uuid)`,
  );
  return rows.map(alertaMedicaDe);
}

/** Tipo de evento del historial (`TIPOS_EVENTO_HISTORIAL` del contrato). */
export type TipoEventoHistorial = (typeof TIPOS_EVENTO_HISTORIAL)[number];

/** Evento del historial (`eventoHistorialSchema`). */
export interface EventoHistorial {
  tipo: TipoEventoHistorial;
  fecha: string;
  descripcion: string;
  autor: string | null;
  referencia: string | null;
}

/**
 * `app.historial_paciente(paciente, cursor, limite)`: línea de tiempo del paciente, del más nuevo
 * al más viejo (alta, datos editados, baja, reactivación, vínculos agregados y quitados y, solo con
 * `ficha_clinica:ver`, alertas manuales creadas y desactivadas y versiones de la anamnesis).
 * `siguienteCursor` es opaco (null si no hay más) y estable aunque lleguen eventos nuevos. Vacío
 * si el paciente no es de la clínica. `limite` 1..999 (por defecto 30; el contrato admite hasta
 * 100). Errores: `cursor_invalido`, `historial_limite` (22023).
 */
export async function historialPaciente(
  tx: TransaccionConecta,
  pacienteId: string,
  consulta: { cursor?: string | null | undefined; limite?: number | undefined } = {},
): Promise<{ eventos: EventoHistorial[]; siguienteCursor: string | null }> {
  const limite = consulta.limite ?? 30;
  const { rows } = await tx.execute<{
    tipo: TipoEventoHistorial;
    fecha: Date | string;
    descripcion: string;
    autor: string | null;
    referencia: string | null;
    cursor: string;
  }>(sql`
    select tipo, fecha, descripcion, autor, referencia, cursor
    from app.historial_paciente(${pacienteId}::uuid, ${consulta.cursor ?? null}::text,
                                ${limite + 1}::integer)`);
  const pagina = rows.slice(0, limite);
  const ultima = pagina[pagina.length - 1];
  return {
    eventos: pagina.map((f) => ({
      tipo: f.tipo,
      fecha: fecha(f.fecha).toISOString(),
      descripcion: f.descripcion,
      autor: f.autor,
      referencia: f.referencia,
    })),
    siguienteCursor: rows.length > limite && ultima ? ultima.cursor : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Agenda (Sprint 5, migraciones 0031–0032)
// ---------------------------------------------------------------------------------------------
//
// Todo corre dentro de `conContexto` (READ COMMITTED, el nivel por defecto: con REPEATABLE READ el
// turno que choca puede no verse y `choqueDeTurno(e).turnoId` llega null). La base chequea el
// permiso de agenda y la sede del usuario del contexto en cada función, además de la API; app_api,
// además, solo ve en `app.turno` los turnos de sus sedes. Errores: nombre en `constraint`
// (`RESTRICCIONES_AGENDA`) y campo del contrato en `column` (`campoDeError`); los de choque traen los
// ids del turno que choca (`choqueDeTurno`). Ni los mensajes ni los `detail` llevan datos de
// pacientes ni el motivo de un bloqueo (Postgres los escribe en su log).

/** Datos de un turno nuevo: los de `CrearTurno` del contrato (los opcionales, con su default). */
export interface DatosTurno {
  pacienteId: string;
  profesionalId: string;
  /** ISO 8601 (o Date), en pasos de 15 minutos. */
  inicio: string | Date;
  duracionMin: number;
  /** null («Todas»): la del tramo del profesional que contiene el horario. */
  sedeId?: string | null | undefined;
  /** null: el fijo del tramo, si lo tiene (o ninguno). */
  sillonId?: string | null | undefined;
  tratamientoId?: string | null | undefined;
  nota?: string | null | undefined;
  confirmarPacienteOcupado?: boolean | undefined;
  /** Por defecto `recepcion`. */
  origen?: OrigenTurno | undefined;
}

const instanteSql = (valor: string | Date) =>
  sql`${valor instanceof Date ? valor.toISOString() : valor}::timestamptz`;

/**
 * `app.crear_turno(...)` (`agenda:crear` y sede permitida): crea un turno `agendada` y devuelve su
 * id (el `Turno` completo: `obtenerTurno`). Valida en este orden: permiso, paciente (existe y
 * activo), origen, nota, tratamiento, duración y paso de 15, profesional (existe y activo), sede
 * (la dada, o la del tramo que contiene el horario), sede permitida y abierta, sillón (el dado, de
 * esa sede y activo) y «¿cabe?» (horario de la sede ∩ tramos del profesional − bloqueos − pasado; los
 * tramos contiguos con el mismo sillón, o sin sillón, se unen: la misma regla que
 * `consultarDisponibilidad`). Sin sillón, el fijo del tramo. Después escribe (la exclusión
 * decide la superposición, también con pedidos simultáneos) y avisa si el paciente ya tiene otro
 * turno que se pisa (salvo `confirmarPacienteOcupado`).
 * Errores: ver `RESTRICCIONES_AGENDA` (agenda_sin_permiso, sede_no_permitida, paciente_no_encontrado,
 * turno_paciente_inactivo, turno_origen, turno_nota, turno_tratamiento_invalido, turno_duracion,
 * turno_inicio_paso, profesional_no_encontrado, turno_profesional_inactivo, turno_sin_tramo,
 * turno_sede_no_abierta, turno_en_el_pasado, turno_fuera_de_horario_sede, turno_fuera_de_tramo,
 * turno_cruza_tramo, turno_en_bloqueo, turno_fuera_de_horario, turno_sillon_invalido;
 * turno_profesional_superpuesto /
 * turno_sillon_superpuesto / turno_paciente_ocupado con `choqueDeTurno`).
 */
export async function crearTurno(tx: TransaccionConecta, datos: DatosTurno): Promise<string> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    select app.crear_turno(
      ${datos.pacienteId}::uuid, ${datos.profesionalId}::uuid, ${instanteSql(datos.inicio)},
      ${datos.duracionMin}::integer, ${datos.sedeId ?? null}::uuid, ${datos.sillonId ?? null}::uuid,
      ${datos.tratamientoId ?? null}::uuid, ${datos.nota ?? null}::text,
      ${datos.confirmarPacienteOcupado ?? false}::boolean, ${datos.origen ?? 'recepcion'}::text) as id`);
  return primera(rows, 'app.crear_turno').id;
}

/**
 * Cambios de un turno (`EditarTurno` del contrato): solo las claves presentes cambian; `null` borra
 * el tratamiento o la nota. `sillonId: null` = el sillón fijo del tramo nuevo (o ninguno).
 */
export interface CambiosTurno {
  sedeId?: string | undefined;
  profesionalId?: string | undefined;
  tratamientoId?: string | null | undefined;
  sillonId?: string | null | undefined;
  inicio?: string | Date | undefined;
  duracionMin?: number | undefined;
  nota?: string | null | undefined;
  confirmarPacienteOcupado?: boolean | undefined;
}

/**
 * `app.editar_turno(turno, cambios, confirmar)` (`agenda:editar`, sede permitida: la actual y, si
 * cambia, la nueva): mueve o corrige un turno agendado o confirmado con las mismas reglas que al
 * crear, incluido el paciente activo (si cambian sede, profesional, inicio, duración o sillón).
 * Sillón: `null` = el fijo del tramo nuevo (o ninguno); sin la clave, si el turno se mueve y su
 * sillón era el fijo del tramo viejo (o no tenía), pasa al fijo del tramo nuevo; uno elegido a mano
 * se conserva mientras siga en la misma sede. Un turno ya terminado (fin <= ahora) no cambia de
 * sede, profesional, duración ni sillón (turno_terminado, 55000, column = el campo); sí se puede
 * llevar a otro horario. El corte del pasado se corre al inicio solo para un turno en curso que no
 * cambia de inicio (alargarlo, cambiarle el sillón). Mover un turno confirmado lo deja confirmado.
 * Devuelve false si no cambió nada.
 * Errores: los de `crearTurno` más turno_no_encontrado (P0002), turno_no_editable, turno_terminado
 * (55000) y turno_cambios_invalidos (22023, column = la clave).
 */
export async function editarTurno(
  tx: TransaccionConecta,
  turnoId: string,
  cambios: CambiosTurno,
): Promise<boolean> {
  const { confirmarPacienteOcupado, ...resto } = cambios;
  const json: Record<string, unknown> = {};
  for (const [clave, valor] of Object.entries(resto)) {
    if (valor === undefined) continue;
    json[clave] = valor instanceof Date ? valor.toISOString() : valor;
  }
  const { rows } = await tx.execute<{ cambio: boolean }>(sql`
    select app.editar_turno(${turnoId}::uuid, ${JSON.stringify(json)}::jsonb,
                            ${confirmarPacienteOcupado ?? false}::boolean) as cambio`);
  return primera(rows, 'app.editar_turno').cambio;
}

/**
 * `app.cambiar_estado_turno(turno, estado, motivo)` (`agenda:editar`, sede permitida): avanzar
 * (agendada → confirmada → en sala → atendida, uno o más pasos, motivo opcional), volver atrás (con
 * motivo de 3 a 300) o marcar `ausente` (desde agendada o confirmada, con la hora de inicio ya
 * pasada). Devuelve false si ya estaba en ese estado (no registra nada).
 * Errores: agenda_sin_permiso, sede_no_permitida (42501), turno_no_encontrado (P0002),
 * turno_estado_invalido, turno_motivo, turno_retroceso_sin_motivo (22023), turno_estado_final,
 * turno_transicion_invalida, turno_ausente_antes_de_hora (55000).
 */
export async function cambiarEstadoTurno(
  tx: TransaccionConecta,
  turnoId: string,
  cambio: { estado: CambiarEstadoTurno['estado']; motivo?: string | null | undefined },
): Promise<boolean> {
  const { rows } = await tx.execute<{ cambio: boolean }>(sql`
    select app.cambiar_estado_turno(${turnoId}::uuid, ${cambio.estado}::text,
                                    ${cambio.motivo ?? null}::text) as cambio`);
  return primera(rows, 'app.cambiar_estado_turno').cambio;
}

/**
 * `app.cancelar_turno(turno, motivo)` (`agenda:anular`, sede permitida): solo agendada o
 * confirmada; guarda quién, cuándo y el motivo (3 a 300), no borra nada y libera el hueco.
 * Errores: agenda_sin_permiso, sede_no_permitida (42501), turno_no_encontrado (P0002),
 * turno_cancelacion_sin_motivo (22023), turno_estado_final, turno_transicion_invalida (55000).
 */
export async function cancelarTurno(
  tx: TransaccionConecta,
  turnoId: string,
  motivo: string,
): Promise<boolean> {
  const { rows } = await tx.execute<{ cambio: boolean }>(
    sql`select app.cancelar_turno(${turnoId}::uuid, ${motivo}::text) as cambio`,
  );
  return primera(rows, 'app.cancelar_turno').cambio;
}

/**
 * `app.turno_detalle(turno)` (`agenda:ver`, sede permitida): el turno con la forma de
 * `turnoDetalleSchema`: registro de estados (del más viejo al más nuevo, `por` = nombre de quien lo
 * cambió) y alertas del paciente (las derivadas de la anamnesis primero, después las manuales
 * activas; vacías sin `pacientes:ver`; `detalle` solo con `ficha_clinica:ver`). `paciente.telefono`
 * y `paciente.conAlerta` solo con `pacientes:ver` (si no, null y false).
 * Errores: agenda_sin_permiso, sede_no_permitida (42501), turno_no_encontrado (P0002).
 */
export async function obtenerTurno(tx: TransaccionConecta, turnoId: string): Promise<TurnoDetalle> {
  const { rows } = await tx.execute<{ turno: TurnoDetalle }>(
    sql`select app.turno_detalle(${turnoId}::uuid) as turno`,
  );
  return primera(rows, 'app.turno_detalle').turno;
}

/**
 * `app.agenda(desde, hasta, sede, incluir_cancelados)` (`agenda:ver`): la agenda con la forma de
 * `agendaSchema`. Días en la zona de la clínica (`desde` y `hasta` incluidos, hasta 7 días como el
 * contrato). Sin `sedeId`: todas las sedes permitidas. Turnos ordenados por inicio, sin los
 * cancelados salvo `incluirCancelados` (los ausentes sí); teléfono y conAlerta del paciente solo con
 * `pacientes:ver`. Profesionales: los activos con tramos en esas sedes esos días y los que tienen
 * algún turno devuelto, por nombre; tramos y horarios solo de sedes abiertas; el motivo de los
 * bloqueos solo con `personal:ver` (si no, null). Errores: agenda_sin_permiso, sede_no_permitida
 * (42501), agenda_rango (22023).
 */
export async function consultarAgenda(
  tx: TransaccionConecta,
  consulta: {
    desde: string;
    hasta: string;
    sedeId?: string | null | undefined;
    incluirCancelados?: boolean | undefined;
  },
): Promise<Agenda> {
  const { rows } = await tx.execute<{ agenda: Agenda }>(sql`
    select app.agenda(${consulta.desde}::date, ${consulta.hasta}::date,
                      ${consulta.sedeId ?? null}::uuid,
                      ${consulta.incluirCancelados ?? false}::boolean) as agenda`);
  return primera(rows, 'app.agenda').agenda;
}

/**
 * `app.disponibilidad(...)` (`agenda:ver`): huecos libres de ese día cada 15 minutos con la forma
 * de `disponibilidadSchema`, ordenados por inicio. La misma regla que `crearTurno` (horario de la
 * sede ∩ tramos − bloqueos − pasado) menos los turnos activos del profesional y del sillón: el
 * `sillonId` elegido (y entonces solo su sede) o, sin él, el fijo de cada tramo. `excluirTurnoId` no
 * cuenta (al mover un turno; se ignora si no es de una sede permitida). Sin `sedeId`: las sedes
 * permitidas. `ahora` cambia el corte del pasado (pruebas; por defecto, ahora). Errores:
 * agenda_sin_permiso, sede_no_permitida (42501), agenda_rango (column fecha), turno_duracion,
 * turno_sillon_invalido (22023).
 */
export async function consultarDisponibilidad(
  tx: TransaccionConecta,
  consulta: {
    fecha: string;
    duracionMin: number;
    sedeId?: string | null | undefined;
    profesionalId?: string | null | undefined;
    excluirTurnoId?: string | null | undefined;
    sillonId?: string | null | undefined;
  },
  opciones: { ahora?: Date | undefined } = {},
): Promise<Disponibilidad> {
  const { rows } = await tx.execute<{
    profesional_id: string;
    sede_id: string;
    sillon_id: string | null;
    inicio: Date | string;
    fin: Date | string;
  }>(sql`
    select profesional_id, sede_id, sillon_id, inicio, fin
    from app.disponibilidad(${consulta.fecha}::date, ${consulta.duracionMin}::integer,
                            ${consulta.sedeId ?? null}::uuid, ${consulta.profesionalId ?? null}::uuid,
                            ${consulta.excluirTurnoId ?? null}::uuid, ${consulta.sillonId ?? null}::uuid,
                            ${ahoraSql(opciones.ahora)})`);
  return {
    huecos: rows.map((f) => ({
      profesionalId: f.profesional_id,
      sedeId: f.sede_id,
      sillonId: f.sillon_id,
      inicio: fecha(f.inicio).toISOString(),
      fin: fecha(f.fin).toISOString(),
    })),
  };
}

/**
 * Lo que el formulario de turno necesita elegir (`opcionesAgendaSchema`): las sedes permitidas y
 * abiertas (o solo `sedeId`, si es una de ellas) con sus sillones activos, los profesionales activos
 * y los tratamientos activos con su duración redondeada hacia arriba a 15 minutos (mínimo 15), por
 * nombre. No exige personal:ver ni configuracion:ver (la API exige agenda:ver).
 */
export async function opcionesAgenda(
  tx: TransaccionConecta,
  consulta: { sedeId?: string | null | undefined } = {},
): Promise<OpcionesAgenda> {
  const { rows } = await tx.execute<{ opciones: OpcionesAgenda }>(sql`
    select jsonb_build_object(
      'sedes', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', s.id, 'nombre', s.nombre, 'color', s.color,
                 'sillones', coalesce((
                   select jsonb_agg(jsonb_build_object('id', x.id, 'nombre', x.nombre)
                                    order by x.nombre, x.id)
                   from app.sillon x
                   where x.clinica_id = s.clinica_id and x.sede_id = s.id and x.activo), '[]'::jsonb))
               order by s.nombre, s.id)
        from app.sede s
        where s.clinica_id = app.clinica_actual() and s.id = any (app.sedes_permitidas())
          and s.estado = 'abierta' and s.deleted_at is null
          and (${consulta.sedeId ?? null}::uuid is null or s.id = ${consulta.sedeId ?? null}::uuid)),
        '[]'::jsonb),
      'profesionales', coalesce((
        select jsonb_agg(jsonb_build_object('id', p.id, 'nombre', p.nombre, 'color', p.color,
                                            'especialidad', p.especialidad)
                         order by p.nombre, p.id)
        from app.profesional p
        where p.clinica_id = app.clinica_actual() and p.activo), '[]'::jsonb),
      'tratamientos', coalesce((
        select jsonb_agg(jsonb_build_object('id', t.id, 'nombre', t.nombre,
                                            'duracionMin', greatest(15, ((t.duracion_min + 14) / 15) * 15))
                         order by t.nombre, t.id)
        from app.tratamiento t
        where t.clinica_id = app.clinica_actual() and t.activo), '[]'::jsonb)) as opciones`);
  return primera(rows, 'opcionesAgenda').opciones;
}

/**
 * `app.sedes_permitidas()`: ids de las sedes (no dadas de baja) donde el usuario del contexto puede
 * operar, con el mismo criterio que el contexto de la API.
 */
export async function sedesPermitidas(tx: TransaccionConecta): Promise<string[]> {
  const { rows } = await tx.execute<{ sedes: string[] }>(
    sql`select app.sedes_permitidas() as sedes`,
  );
  return primera(rows, 'app.sedes_permitidas').sedes;
}

/** Los tres errores de la agenda que traen los ids del turno que choca en `detail`. */
export const RESTRICCIONES_CHOQUE = [
  'turno_profesional_superpuesto',
  'turno_sillon_superpuesto',
  'turno_paciente_ocupado',
] as const;
export type RestriccionChoque = (typeof RESTRICCIONES_CHOQUE)[number];

/**
 * Superposición o paciente ocupado, leído del error sin parsear texto libre: la restricción de
 * `constraint` y los ids del turno que choca del `detail` (JSON que arma la base, solo ids).
 */
export interface ChoqueDeTurno {
  restriccion: RestriccionChoque;
  /**
   * Mensaje de la base, listo para mostrar y sin datos de pacientes. Superposición: «Ese horario ya
   * está ocupado: Dra. Acosta atiende de 10:00 a 10:30.», «Ese sillón ya está ocupado: Dr. Rojas
   * atiende en Sillón 1 de 10:00 a 10:30.»; si el turno que choca es de una sede que quien pide no
   * puede ver, sin horario ni nombres («Ese profesional ya tiene un turno a esa hora en otra
   * sede.»). Paciente ocupado: «El paciente ya tiene otro turno a esa hora[ en otra sede]. Si querés
   * agendarlo igual, confirmalo.».
   */
  mensaje: string;
  /** Id del turno que choca. null solo si la base no llegó a verlo (transacción REPEATABLE READ). */
  turnoId: string | null;
  /** Su sede. */
  sedeId: string | null;
  /** Quien pide puede operar en esa sede (si no, no se muestra nada de ese turno). */
  sedePermitida: boolean;
  /** Profesional y sillón del turno que choca (solo en las de superposición). */
  profesionalId: string | null;
  sillonId: string | null;
}

/**
 * Lee un error de superposición o de paciente ocupado: la restricción del campo `constraint` y los
 * ids del `detail`. Recorre la cadena de `cause` (Drizzle envuelve el error de `pg`). null si no es
 * uno de esos tres errores.
 *
 * Paciente ocupado: el 409 lleva `existente` (el otro turno) solo si `sedePermitida`. La API lo
 * obtiene así, en la misma transacción:
 *
 *   try {
 *     id = await tx.transaction((sp) => crearTurno(sp, datos)); // SAVEPOINT
 *   } catch (error) {
 *     const choque = choqueDeTurno(error);
 *     if (choque?.restriccion === 'turno_paciente_ocupado' && choque.turnoId) {
 *       // el SAVEPOINT ya se deshizo: la transacción sigue usable
 *       const existente = choque.sedePermitida ? await obtenerTurno(tx, choque.turnoId) : null;
 *       if (!choque.sedePermitida) await registrarAvisoPacienteOcupado(tx, choque.turnoId);
 *       return { ocupado: choque, existente }; // confirmar la transacción y responder 409
 *     }
 *     throw error;
 *   }
 *
 * (`obtenerTurno` devuelve el `TurnoDetalle`; para `existente` alcanza con sus campos de
 * `turnoSchema`). El aviso de otra sede queda en auditoría solo si la transacción se confirma.
 */
export function choqueDeTurno(error: unknown): ChoqueDeTurno | null {
  let actual: unknown = error;
  for (let i = 0; i < 5 && typeof actual === 'object' && actual !== null; i++) {
    const e = actual as {
      constraint?: unknown;
      detail?: unknown;
      message?: unknown;
      code?: unknown;
    };
    if (
      typeof e.code === 'string' &&
      typeof e.constraint === 'string' &&
      (RESTRICCIONES_CHOQUE as readonly string[]).includes(e.constraint)
    ) {
      let detalle: Record<string, unknown> = {};
      if (typeof e.detail === 'string') {
        try {
          const leido: unknown = JSON.parse(e.detail);
          if (typeof leido === 'object' && leido !== null)
            detalle = leido as Record<string, unknown>;
        } catch {
          detalle = {};
        }
      }
      const id = (clave: string): string | null =>
        typeof detalle[clave] === 'string' ? detalle[clave] : null;
      return {
        restriccion: e.constraint as RestriccionChoque,
        mensaje: typeof e.message === 'string' ? e.message : '',
        turnoId: id('turnoId'),
        sedeId: id('sedeId'),
        sedePermitida: detalle['sedePermitida'] === true,
        profesionalId: id('profesionalId'),
        sillonId: id('sillonId'),
      };
    }
    actual = (actual as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * Deja en auditoría (`ver` sobre `turno`, módulo agenda, sede del otro turno) que a quien pide se le
 * avisó que el paciente tiene un turno en una sede que no puede ver (riesgo aceptado en el
 * contrato). El detalle lleva solo `{ aviso: 'paciente_ocupado' }`. Llamala después de deshacer el
 * SAVEPOINT del intento (ver `choqueDeTurno`): queda solo si la transacción se confirma.
 */
export async function registrarAvisoPacienteOcupado(
  tx: TransaccionConecta,
  turnoId: string,
): Promise<string> {
  return registrarEvento(tx, {
    accion: 'ver',
    entidad: 'turno',
    entidadId: turnoId,
    detalle: { aviso: 'paciente_ocupado' },
  });
}

// ---------------------------------------------------------------------------------------------
// Odontograma (Sprint 6, migraciones 0033–0034). Errores: nombre de regla en `constraint`
// (`RESTRICCIONES_ODONTOGRAMA`) y campo del contrato en `column` (`campoDeError`); el conflicto trae
// `{ pacienteId, fdi }` en `detail` (`conflictoOdontograma`). Todas exigen el contexto de clínica.
// ---------------------------------------------------------------------------------------------

/** Un cambio de un toque sobre un diente (`CambioOdontograma` del contrato, ya validado). */
export interface DatosCambioOdontograma {
  fdi: number;
  /** Ids de hallazgos vigentes de ese diente que se cierran (hasta 20). */
  cerrar?: readonly string[] | undefined;
  /**
   * Hallazgos que se abren (hasta 10), con la forma de `NuevoHallazgo` (`reabre`: deshacer, el id
   * de un hallazgo cerrado de este diente igual al que se agrega).
   */
  agregar?: readonly Partial<NuevoHallazgo>[] | undefined;
  turnoId?: string | null | undefined;
}

/**
 * `app.odontograma(paciente, ahora)` (`ficha_clinica:ver`): los hallazgos vigentes del paciente
 * (por fdi, tipo y cara), su edad (años cumplidos hoy en la zona de la clínica; null sin fecha de
 * nacimiento) y la dentición: `sugerida` «temporal» si es menor de `clinica.edad_pediatrica`
 * (si no, o sin fecha, «adulto»); `mixta` si tiene de 6 años a la edad pediátrica (sin incluirla) o
 * hallazgos vigentes en las dos denticiones. Forma de `odontogramaSchema`. La API registra el `ver`.
 * Errores: ficha_clinica_sin_permiso (42501), paciente_no_encontrado (P0002).
 */
export async function obtenerOdontograma(
  tx: TransaccionConecta,
  pacienteId: string,
  opciones: { ahora?: Date | undefined } = {},
): Promise<Odontograma> {
  const { rows } = await tx.execute<{ odontograma: Odontograma }>(
    sql`select app.odontograma(${pacienteId}::uuid, ${ahoraSql(opciones.ahora)}) as odontograma`,
  );
  return primera(rows, 'app.odontograma').odontograma;
}

/**
 * `app.hallazgos_diente(paciente, fdi)` (`ficha_clinica:ver`): los hallazgos vigentes de un diente
 * (`hallazgosDienteSchema`). Es el `actual` del 409 de un cambio que choca.
 * Errores: ficha_clinica_sin_permiso (42501), paciente_no_encontrado (P0002),
 * odontograma_fdi_invalido (22023, column fdi).
 */
export async function hallazgosDiente(
  tx: TransaccionConecta,
  pacienteId: string,
  fdi: number,
): Promise<HallazgosDiente> {
  const { rows } = await tx.execute<{ diente: HallazgosDiente }>(
    sql`select app.hallazgos_diente(${pacienteId}::uuid, ${fdi}::integer) as diente`,
  );
  return primera(rows, 'app.hallazgos_diente').diente;
}

/**
 * `app.aplicar_cambio_odontograma(paciente, fdi, cerrar, agregar, turno)` (`ficha_clinica:editar`
 * y `ficha_clinica:ver`): un toque, todo o nada. Valida el pedido, bloquea el diente del paciente,
 * cierra los de `cerrar` (cada uno tiene que ser un hallazgo vigente de ese paciente y diente) y abre
 * los de `agregar`. Devuelve los vigentes del diente y los ids abiertos en el orden de `agregar`
 * (`resultadoCambioOdontogramaSchema`). Deshacer es otro cambio: cerrar lo que se abrió y volver a
 * abrir lo que se cerró con `reabre` (fila nueva con `reabre_id`, que copia detectado en/por y, si
 * nace realizado y el original lo estaba, realizado en/por; nota y estado son los del pedido).
 * Errores (ver `RESTRICCIONES_ODONTOGRAMA`): ficha_clinica_sin_permiso (42501),
 * paciente_no_encontrado (P0002), odontograma_fdi_invalido, odontograma_paciente_inactivo,
 * odontograma_turno_invalido, odontograma_cambio_vacio, odontograma_cambio_invalido,
 * hallazgo_invalido, hallazgo_tipo, hallazgo_cara, hallazgo_clase_black, hallazgo_grado_movilidad,
 * hallazgo_estado, hallazgo_nota, hallazgo_repetido, hallazgo_ausente_incompatible,
 * hallazgo_extraccion_incompatible, hallazgo_reabre (22023, 400 con
 * `column` = `agregar.<i>.<campo>`, `cerrar.<i>`…) y odontograma_conflicto (40001, 409: usá
 * `intentarCambioOdontograma` para tener `actual`).
 */
export async function aplicarCambioOdontograma(
  tx: TransaccionConecta,
  pacienteId: string,
  cambio: DatosCambioOdontograma,
): Promise<ResultadoCambioOdontograma> {
  const cerrar = `{${(cambio.cerrar ?? []).join(',')}}`;
  const { rows } = await tx.execute<{ diente: ResultadoCambioOdontograma }>(sql`
    select app.aplicar_cambio_odontograma(
      ${pacienteId}::uuid, ${cambio.fdi}::integer, ${cerrar}::uuid[],
      ${JSON.stringify(cambio.agregar ?? [])}::jsonb, ${cambio.turnoId ?? null}::uuid) as diente`);
  return primera(rows, 'app.aplicar_cambio_odontograma').diente;
}

/**
 * El conflicto de un cambio del odontograma (o de un cambio de estado sobre un hallazgo que ya no
 * está vigente), leído del error (sin parsear el mensaje).
 */
export interface ConflictoOdontograma {
  /** Mensaje de la base, listo para mostrar (sin datos clínicos): «Otra persona ya quitó…». */
  mensaje: string;
  /** Campo que chocó: `cerrar.<i>`, `agregar.<i>.cara`, `agregar.<i>.tipo` o `estado`. */
  campo: string | null;
  pacienteId: string | null;
  fdi: number | null;
}

/**
 * Lee el error `odontograma_conflicto` (40001) de `aplicarCambioOdontograma` o de
 * `cambiarEstadoHallazgo`: mensaje, campo y los
 * ids del `detail`. Recorre la cadena de `cause` (Drizzle envuelve el error de `pg`). null si no es
 * ese error.
 */
export function conflictoOdontograma(error: unknown): ConflictoOdontograma | null {
  let actual: unknown = error;
  for (let i = 0; i < 5 && typeof actual === 'object' && actual !== null; i++) {
    const e = actual as {
      code?: unknown;
      constraint?: unknown;
      column?: unknown;
      detail?: unknown;
      message?: unknown;
    };
    if (typeof e.code === 'string' && e.constraint === 'odontograma_conflicto') {
      let detalle: Record<string, unknown> = {};
      if (typeof e.detail === 'string') {
        try {
          const leido: unknown = JSON.parse(e.detail);
          if (typeof leido === 'object' && leido !== null)
            detalle = leido as Record<string, unknown>;
        } catch {
          detalle = {};
        }
      }
      return {
        mensaje: typeof e.message === 'string' ? e.message : '',
        campo: typeof e.column === 'string' && e.column !== '' ? e.column : null,
        pacienteId: typeof detalle['pacienteId'] === 'string' ? detalle['pacienteId'] : null,
        fdi: typeof detalle['fdi'] === 'number' ? detalle['fdi'] : null,
      };
    }
    actual = (actual as { cause?: unknown }).cause;
  }
  return null;
}

/** Resultado de `intentarCambioOdontograma`. */
export type IntentoCambioOdontograma =
  | { ok: true; resultado: ResultadoCambioOdontograma }
  | { ok: false; conflicto: ConflictoOdontograma; actual: HallazgosDiente };

/** Resultado de `intentarCambioEstadoHallazgo`. */
export type IntentoCambioEstado =
  | { ok: true; hallazgo: Hallazgo }
  | { ok: false; conflicto: ConflictoOdontograma; actual: HallazgosDiente };

/**
 * `aplicarCambioOdontograma` dentro de un SAVEPOINT: si choca con lo guardado
 * (`odontograma_conflicto`), deshace el SAVEPOINT, lee los vigentes del diente con `hallazgosDiente`
 * (la transacción sigue usable) y devuelve `{ ok: false, conflicto, actual }`: la API responde 409
 * `errorConflictoOdontogramaSchema` con `actual` (y `detalles: [{ campo: conflicto.campo, … }]`).
 * Cualquier otro error se relanza (400/403/404).
 */
export async function intentarCambioOdontograma(
  tx: TransaccionConecta,
  pacienteId: string,
  cambio: DatosCambioOdontograma,
): Promise<IntentoCambioOdontograma> {
  try {
    const resultado = await tx.transaction((sp) =>
      aplicarCambioOdontograma(sp, pacienteId, cambio),
    );
    return { ok: true, resultado };
  } catch (error) {
    const conflicto = conflictoOdontograma(error);
    if (!conflicto) throw error;
    return { ok: false, conflicto, actual: await hallazgosDiente(tx, pacienteId, cambio.fdi) };
  }
}

/**
 * `app.cambiar_estado_hallazgo(hallazgo, estado)` (`ficha_clinica:editar` y `ver`): estado de
 * tratamiento de un hallazgo vigente. `realizado` guarda quién y cuándo; `por_realizar` los limpia;
 * el mismo estado no cambia nada. Devuelve el `Hallazgo`.
 * Errores: ficha_clinica_sin_permiso (42501), hallazgo_no_encontrado (P0002), hallazgo_estado,
 * hallazgo_sin_estado (22023, column estado: «ausente» no tiene estado), odontograma_conflicto
 * (40001, column estado: ya no está vigente; `detail` con paciente y diente: usá
 * `intentarCambioEstadoHallazgo` para tener `actual`).
 */
export async function cambiarEstadoHallazgo(
  tx: TransaccionConecta,
  hallazgoId: string,
  estado: EstadoHallazgo,
): Promise<Hallazgo> {
  const { rows } = await tx.execute<{ hallazgo: Hallazgo }>(
    sql`select app.cambiar_estado_hallazgo(${hallazgoId}::uuid, ${estado}::text) as hallazgo`,
  );
  return primera(rows, 'app.cambiar_estado_hallazgo').hallazgo;
}

/**
 * `cambiarEstadoHallazgo` dentro de un SAVEPOINT: si el hallazgo ya no está vigente
 * (`odontograma_conflicto`), deshace el SAVEPOINT y lee los vigentes de su diente (paciente y fdi
 * salen del `detail` del error): `{ ok: false, conflicto, actual }` para el 409 con `actual`.
 * Cualquier otro error se relanza.
 */
export async function intentarCambioEstadoHallazgo(
  tx: TransaccionConecta,
  hallazgoId: string,
  estado: EstadoHallazgo,
): Promise<IntentoCambioEstado> {
  try {
    const hallazgo = await tx.transaction((sp) => cambiarEstadoHallazgo(sp, hallazgoId, estado));
    return { ok: true, hallazgo };
  } catch (error) {
    const conflicto = conflictoOdontograma(error);
    if (!conflicto?.pacienteId || conflicto.fdi === null) throw error;
    return {
      ok: false,
      conflicto,
      actual: await hallazgosDiente(tx, conflicto.pacienteId, conflicto.fdi),
    };
  }
}

/**
 * `app.historial_de_diente(paciente, fdi)` (`ficha_clinica:ver`): las entradas del diente, de la más
 * nueva a la más vieja (fecha clínica, después registro), también las anuladas
 * (`historialDienteSchema`). Errores: ficha_clinica_sin_permiso (42501), paciente_no_encontrado
 * (P0002), odontograma_fdi_invalido (22023, column fdi).
 */
export async function historialDiente(
  tx: TransaccionConecta,
  pacienteId: string,
  fdi: number,
): Promise<HistorialDiente> {
  const { rows } = await tx.execute<{ historial: HistorialDiente }>(
    sql`select app.historial_de_diente(${pacienteId}::uuid, ${fdi}::integer) as historial`,
  );
  return primera(rows, 'app.historial_de_diente').historial;
}

/**
 * `app.agregar_entrada_historial(...)` (`ficha_clinica:crear` y `ver`): agrega una entrada al
 * historial del diente. Textos recortados ('' = null), al menos uno; `fecha` null = hoy en la zona de
 * la clínica (nunca futura); sin `profesionalId`, el profesional activo del usuario del contexto (si
 * lo tiene). Devuelve la entrada (`entradaHistorialDienteSchema`).
 * Errores: ficha_clinica_sin_permiso (42501), paciente_no_encontrado (P0002),
 * odontograma_fdi_invalido, odontograma_paciente_inactivo, historial_vacio, historial_diagnostico,
 * historial_tratamiento, historial_nota, historial_fecha_futura, historial_fecha_invalida,
 * historial_profesional_invalido, historial_turno_invalido (22023, con su `column`).
 */
export async function agregarEntradaHistorial(
  tx: TransaccionConecta,
  pacienteId: string,
  fdi: number,
  entrada: Partial<CrearEntradaHistorial>,
): Promise<EntradaHistorialDiente> {
  const { rows } = await tx.execute<{ entrada: EntradaHistorialDiente }>(sql`
    select app.agregar_entrada_historial(
      ${pacienteId}::uuid, ${fdi}::integer, ${entrada.fecha ?? null}::date,
      ${entrada.diagnostico ?? null}::text, ${entrada.tratamiento ?? null}::text,
      ${entrada.nota ?? null}::text, ${entrada.profesionalId ?? null}::uuid,
      ${entrada.turnoId ?? null}::uuid) as entrada`);
  return primera(rows, 'app.agregar_entrada_historial').entrada;
}

/**
 * `app.anular_entrada_historial(entrada, motivo)` (`ficha_clinica:anular` y `ver`): anula una
 * entrada, una sola vez, con motivo de 3 a 300. Devuelve la entrada anulada.
 * Errores: ficha_clinica_sin_permiso (42501), historial_no_encontrado (P0002), historial_motivo
 * (22023, column motivo), historial_ya_anulado (55000).
 */
export async function anularEntradaHistorial(
  tx: TransaccionConecta,
  entradaId: string,
  motivo: string,
): Promise<EntradaHistorialDiente> {
  const { rows } = await tx.execute<{ entrada: EntradaHistorialDiente }>(
    sql`select app.anular_entrada_historial(${entradaId}::uuid, ${motivo}::text) as entrada`,
  );
  return primera(rows, 'app.anular_entrada_historial').entrada;
}

/**
 * `app.diagnosticos_odontograma()` (`ficha_clinica:ver`): los diagnósticos sugeridos activos de la
 * clínica, en orden (`diagnosticosSchema`).
 */
export async function diagnosticos(tx: TransaccionConecta): Promise<Diagnosticos> {
  const { rows } = await tx.execute<{ diagnosticos: Diagnosticos }>(
    sql`select app.diagnosticos_odontograma() as diagnosticos`,
  );
  return primera(rows, 'app.diagnosticos_odontograma').diagnosticos;
}
