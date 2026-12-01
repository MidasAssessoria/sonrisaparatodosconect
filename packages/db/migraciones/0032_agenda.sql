-- 0032_agenda: las reglas de la agenda en la base (Sprint 5). Contrato:
-- packages/shared/src/contrato/agenda.ts. Tablas en 0031.
--
-- Escritura: app_api no tiene INSERT ni UPDATE en turno (0031): los turnos se crean, se mueven, cambian
-- de estado y se cancelan SOLO con estas cuatro funciones, que aplican todas las reglas. Son SECURITY
-- DEFINER (search_path = pg_catalog, pg_temp) justamente por eso: si fueran INVOKER, app_api
-- necesitaría INSERT/UPDATE sobre turno y la API podría escribir sin pasar por las reglas. Corren
-- igual con RLS (FORCE: el dueño de las tablas también está sujeto) y con el contexto de la
-- transacción (clínica y usuario), y chequean el permiso y la sede del actor como primera cosa. Solo
-- una SESIÓN del dueño de las tablas (semilla, fábricas, correcciones de datos) saltea el permiso y
-- la sede (app.sesion_del_dueno(): nunca app_api, tampoco dentro de estas funciones).
--
--   * app.crear_turno(paciente, profesional, inicio, duracion_min, sede = NULL, sillon = NULL,
--     tratamiento = NULL, nota = NULL, confirmar_paciente_ocupado = false, origen = 'recepcion')
--     -> id. agenda:crear y sede permitida.
--   * app.editar_turno(turno, cambios jsonb, confirmar_paciente_ocupado = false) -> boolean (false
--     si no cambió nada). agenda:editar, sede permitida (la actual y la nueva). `cambios` tiene las
--     claves de editarTurnoSchema que vinieron (sedeId, profesionalId, tratamientoId, sillonId,
--     inicio, duracionMin, nota); null borra sillón, tratamiento o nota. Solo agendada o confirmada.
--     Sin sillonId: si la sede no cambia, queda el sillón que tenía; si cambia, el fijo del tramo.
--     «No en el pasado» se aplica solo si cambia el inicio (alargar un turno que ya empezó, sí).
--   * app.cambiar_estado_turno(turno, estado, motivo = NULL) -> boolean (false si ya estaba en ese
--     estado: no registra nada). agenda:editar, sede permitida.
--   * app.cancelar_turno(turno, motivo) -> boolean. agenda:anular, sede permitida.
--
-- Lectura (SECURITY INVOKER, con RLS; también chequean agenda:ver y la sede):
--   * app.agenda(desde, hasta, sede = NULL, incluir_cancelados = false) -> jsonb con la forma de
--     agendaSchema. Sin sede: todas las sedes permitidas.
--   * app.disponibilidad(fecha, duracion_min, sede = NULL, profesional = NULL, excluir_turno = NULL,
--     ahora = now()) -> huecos cada 15 minutos (profesional_id, sede_id, sillon_id, inicio, fin).
--   * app.turno_detalle(turno) -> jsonb con la forma de turnoDetalleSchema (alertas solo con
--     pacientes:ver; su detalle libre, solo con ficha_clinica:ver, por RLS).
--   * app.sedes_permitidas() -> uuid[] y app.sede_permitida(sede) -> boolean: las sedes donde el
--     usuario del contexto puede operar. Mismo criterio que la API (resolvedor-contexto) y que
--     app.alcance_sedes (0015): sedes no dadas de baja; todas si su rol tiene todas_las_sedes; si no,
--     las de usuario_sede activo más su sede por defecto. Membresía activa en una clínica activa.
--   * app.ventanas_turno(...) y app.turnos_detallados(): las piezas comunes (abajo). app_api las puede
--     ejecutar (las usan las de lectura, que son INVOKER); no muestran nada que app_api no pueda leer
--     ya de las tablas.
--
-- UNA SOLA REGLA DE HORARIO: app.ventanas_turno(fecha, sede, profesional, considerar_turnos,
-- excluir_turno, ahora) devuelve, por cada tramo activo del profesional ese día de la semana en una
-- sede ABIERTA (profesional activo), el tramo y lo que queda libre de él como tstzmultirange:
--   tramo ∩ horario de la sede ese día − bloqueos − el pasado (antes del comienzo del tramo de 15
--   minutos en curso) − [si considerar_turnos] turnos activos del profesional y del sillón fijo del
--   tramo (sin excluir_turno).
-- Fechas y horas en la zona de la clínica (clinica.zona_horaria): fecha + hora AT TIME ZONE zona.
-- Crear y mover usan app.validar_horario_turno, que pregunta «¿cabe?» exactamente así:
--   existe una ventana del profesional en esa sede con libre @> [inicio, fin)
-- (con considerar_turnos = false: la superposición la decide la restricción de exclusión). La
-- disponibilidad son los inicios cada 15 minutos que cumplen lo mismo con considerar_turnos = true.
-- No pueden divergir: es la misma función. Un turno cabe dentro de UN tramo (dos tramos pegados no se
-- unen: cada uno puede tener su sillón). Solo si no cabe se diagnostica por qué (para el mensaje).
--
-- Errores: nombre en `constraint`, campo del contrato en `column` (como en el Sprint 4; leelos con
-- campoDeError o choqueDeTurno de @conecta/db). Ver RESTRICCIONES_AGENDA en src/esquema.ts.
--   42501 agenda_sin_permiso, sede_no_permitida (column sedeId)
--   P0002 turno_no_encontrado, paciente_no_encontrado (pacienteId), profesional_no_encontrado
--         (profesionalId)
--   22023 turno_duracion (duracionMin), turno_inicio_paso (inicio), turno_en_el_pasado (inicio),
--         turno_fuera_de_horario_sede (inicio), turno_fuera_de_tramo (inicio), turno_en_bloqueo
--         (inicio), turno_fuera_de_horario (inicio), turno_sin_tramo (sedeId),
--         turno_sede_no_abierta (sedeId), turno_sillon_invalido (sillonId),
--         turno_tratamiento_invalido (tratamientoId), turno_paciente_inactivo (pacienteId),
--         turno_profesional_inactivo (profesionalId), turno_nota (nota), turno_origen (origen),
--         turno_cambios_invalidos (la clave), turno_estado_invalido (estado), turno_motivo (motivo),
--         turno_retroceso_sin_motivo (motivo), turno_cancelacion_sin_motivo (motivo),
--         agenda_rango (hasta o fecha)
--   55000 turno_no_editable, turno_estado_final, turno_transicion_invalida (estado),
--         turno_ausente_antes_de_hora (estado)
--   23P01 turno_profesional_superpuesto (inicio), turno_sillon_superpuesto (sillonId): SUPERPOSICIÓN.
--         El mensaje ya dice quién atiende y de qué hora a qué hora («Ese horario ya está ocupado:
--         Dra. Acosta atiende de 10:00 a 10:30.») y el `detail` es un JSON con el turno que choca:
--         {restriccion, turnoId, sedeId, sedePermitida, profesional {id, nombre},
--          sillon {id, nombre} | null, inicio, fin (ISO UTC), horaInicio, horaFin (HH:MM en la zona
--          de la clínica)}. La API arma el mensaje con eso, sin leer texto libre.
--   23505 turno_paciente_ocupado (confirmarPacienteOcupado): el paciente ya tiene otro turno activo
--         que se pisa. Es un aviso: con confirmar_paciente_ocupado = true se guarda igual. `detail`:
--         el mismo JSON más `existente` = el otro turno con la forma de turnoSchema. Si quien pide no
--         puede ver la sede de ese turno, solo {restriccion, turnoId, sedeId, sedePermitida: false,
--         existente: null} y el mensaje no nombra a nadie.
-- CONCURRENCIA: la restricción de exclusión es la última palabra. Antes de escribir, las funciones
-- toman bloqueos consultivos de transacción por profesional y por sillón (en orden, así no hay
-- bloqueos cruzados): dos pedidos que pueden chocar se ordenan, el segundo ve el turno del primero
-- ya confirmado y recibe 23P01 al instante, sin deadlocks entre inserciones (dos inserciones que
-- chocan en una exclusión se esperarían una a la otra). Si aun así la exclusión salta (una escritura
-- que no pasó por estas funciones), se captura y se devuelve igual, con el turno que choca. Usá READ
-- COMMITTED (el nivel por defecto): con REPEATABLE READ el turno que choca puede no verse y el detail
-- llega sin turno (`detail` NULL, la restricción y el código igual).
--
-- ESTADOS (contrato): agendada → confirmada → en sala → atendida, de a uno o más pasos sin motivo;
-- volver atrás exige motivo (3 a 300); ausente solo desde agendada o confirmada y con la hora de
-- inicio ya pasada (now() >= inicio); cancelada solo desde agendada o confirmada, con motivo y
-- agenda:anular; cancelada y ausente son finales (reactivar no existe: 0031 lo impide también
-- para escrituras directas). El estado del log y su motivo los escribe el trigger de 0031; estas
-- funciones pasan el motivo en el ajuste local app.motivo_estado.

-- ---------------------------------------------------------------------------------------------
-- Ayudas
-- ---------------------------------------------------------------------------------------------

-- Instante en UTC con milisegundos, como Date.toISOString(): «2026-12-01T13:00:00.000Z».
CREATE OR REPLACE FUNCTION app.iso_utc(p_instante timestamptz) RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  RETURN pg_catalog.to_char(p_instante AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
COMMENT ON FUNCTION app.iso_utc(timestamptz) IS
  'Instante en ISO 8601 UTC con milisegundos (como Date.toISOString()).';

CREATE OR REPLACE FUNCTION app.sedes_permitidas() RETURNS uuid[]
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(pg_catalog.array_agg(s.id ORDER BY s.id), '{}'::uuid[])
  FROM app.membresia m
  JOIN app.rol r ON r.clinica_id = m.clinica_id AND r.id = m.rol_id
  JOIN app.clinica c ON c.id = m.clinica_id AND c.activo
  JOIN app.sede s ON s.clinica_id = m.clinica_id AND s.deleted_at IS NULL
  WHERE m.clinica_id = app.clinica_actual() AND m.usuario_id = app.usuario_actual()
    AND m.estado = 'activo'
    AND (r.todas_las_sedes OR s.id = m.sede_defecto_id OR EXISTS (
      SELECT 1 FROM app.usuario_sede us
      WHERE us.clinica_id = m.clinica_id AND us.membresia_id = m.id AND us.sede_id = s.id
        AND us.activo))
$$;
COMMENT ON FUNCTION app.sedes_permitidas() IS
  'Sedes (no dadas de baja) donde opera el usuario del contexto: todas si su rol tiene todas_las_sedes; si no, usuario_sede activo + sede por defecto. Vacío sin membresía activa.';

CREATE OR REPLACE FUNCTION app.sede_permitida(p_sede_id uuid) RETURNS boolean
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(p_sede_id = ANY (app.sedes_permitidas()), false)
$$;
COMMENT ON FUNCTION app.sede_permitida(uuid) IS
  '¿El usuario del contexto puede operar en esa sede? (app.sedes_permitidas).';

-- Permiso agenda:<accion> del actor (o sesión del dueño de las tablas). Solo la usan las funciones
-- de escritura (no es ejecutable por app_api).
CREATE OR REPLACE FUNCTION app.exigir_permiso_agenda(p_accion text) RETURNS void
  LANGUAGE plpgsql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.clinica_actual() IS NULL THEN
    RAISE EXCEPTION 'Falta el contexto de clínica: la API tiene que fijarlo antes de tocar la agenda.'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'agenda_sin_permiso';
  END IF;
  IF NOT app.sesion_del_dueno() AND NOT app.tiene_permiso('agenda', p_accion) THEN
    RAISE EXCEPTION 'Tu rol no tiene el permiso que hace falta para esto (agenda:%).', p_accion
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'agenda_sin_permiso';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- La regla de horario (una sola, para crear, mover y la disponibilidad)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.ventanas_turno(
  p_fecha date,
  p_sede_id uuid DEFAULT NULL,
  p_profesional_id uuid DEFAULT NULL,
  p_considerar_turnos boolean DEFAULT true,
  p_excluir_turno_id uuid DEFAULT NULL,
  p_ahora timestamptz DEFAULT pg_catalog.now()
) RETURNS TABLE (
  tramo_id uuid, profesional_id uuid, sede_id uuid, sillon_id uuid, tramo tstzrange,
  libre tstzmultirange
)
  LANGUAGE sql
  STABLE
BEGIN ATOMIC
  SELECT d.id, d.profesional_id, d.sede_id,
         CASE WHEN x.activo THEN d.sillon_id END,
         r.tramo,
         pg_catalog.tstzmultirange(r.tramo)
           * COALESCE((SELECT pg_catalog.range_agg(pg_catalog.tstzrange(
                                (p_fecha + h.hora_inicio) AT TIME ZONE k.zona,
                                (p_fecha + h.hora_fin) AT TIME ZONE k.zona))
                       FROM app.sede_horario h
                       WHERE h.clinica_id = d.clinica_id AND h.sede_id = d.sede_id AND h.activo
                         AND h.dia_semana = d.dia_semana), '{}'::tstzmultirange)
           - pg_catalog.tstzmultirange(pg_catalog.tstzrange(NULL, k.piso))
           - COALESCE((SELECT pg_catalog.range_agg(pg_catalog.tstzrange(b.desde, b.hasta))
                       FROM app.profesional_bloqueo b
                       WHERE b.clinica_id = d.clinica_id AND b.profesional_id = d.profesional_id
                         AND b.deleted_at IS NULL
                         AND b.desde < pg_catalog.upper(r.tramo)
                         AND b.hasta > pg_catalog.lower(r.tramo)), '{}'::tstzmultirange)
           - COALESCE((SELECT pg_catalog.range_agg(o.rango)
                       FROM app.turno o
                       WHERE p_considerar_turnos
                         AND o.clinica_id = d.clinica_id AND o.profesional_id = d.profesional_id
                         AND o.inicio < pg_catalog.upper(r.tramo)
                         AND o.inicio > pg_catalog.lower(r.tramo) - interval '480 minutes'
                         AND o.estado IN ('agendada', 'confirmada', 'en sala', 'atendida')
                         AND o.rango && r.tramo
                         AND o.id IS DISTINCT FROM p_excluir_turno_id), '{}'::tstzmultirange)
           - COALESCE((SELECT pg_catalog.range_agg(o.rango)
                       FROM app.turno o
                       WHERE p_considerar_turnos AND x.activo
                         AND o.clinica_id = d.clinica_id AND o.sillon_id = d.sillon_id
                         AND o.inicio < pg_catalog.upper(r.tramo)
                         AND o.inicio > pg_catalog.lower(r.tramo) - interval '480 minutes'
                         AND o.estado IN ('agendada', 'confirmada', 'en sala', 'atendida')
                         AND o.rango && r.tramo
                         AND o.id IS DISTINCT FROM p_excluir_turno_id), '{}'::tstzmultirange)
  FROM (SELECT c.id AS clinica_id, c.zona_horaria AS zona,
               pg_catalog.date_bin('15 minutes', p_ahora, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS piso
        FROM app.clinica c
        WHERE c.id = app.clinica_actual()) k
  JOIN app.profesional_disponibilidad d
    ON d.clinica_id = k.clinica_id AND d.activo
   AND d.dia_semana = pg_catalog.date_part('dow', p_fecha::timestamp without time zone)
  JOIN app.profesional pr ON pr.clinica_id = d.clinica_id AND pr.id = d.profesional_id AND pr.activo
  JOIN app.sede s
    ON s.clinica_id = d.clinica_id AND s.id = d.sede_id AND s.estado = 'abierta' AND s.deleted_at IS NULL
  LEFT JOIN app.sillon x ON x.clinica_id = d.clinica_id AND x.id = d.sillon_id
  CROSS JOIN LATERAL (
    SELECT pg_catalog.tstzrange((p_fecha + d.hora_inicio) AT TIME ZONE k.zona,
                                (p_fecha + d.hora_fin) AT TIME ZONE k.zona) AS tramo) r
  WHERE (p_sede_id IS NULL OR d.sede_id = p_sede_id)
    AND (p_profesional_id IS NULL OR d.profesional_id = p_profesional_id);
END;
COMMENT ON FUNCTION app.ventanas_turno(date, uuid, uuid, boolean, uuid, timestamptz) IS
  'Por tramo del profesional ese día (sede abierta, profesional activo): el tramo y lo libre (∩ horario de la sede − bloqueos − pasado − turnos activos del profesional y del sillón fijo, si p_considerar_turnos). La única regla de horario de la agenda.';

-- Turnos de la clínica del contexto con todo lo que muestra la agenda: `datos` tiene la forma de
-- turnoSchema. Se expande dentro de la consulta que la usa (los filtros llegan a los índices).
-- conAlerta sale de app.resumen_pacientes (el único lugar de con_alerta, Sprint 4).
CREATE OR REPLACE FUNCTION app.turnos_detallados()
  RETURNS TABLE (
    id uuid, clinica_id uuid, sede_id uuid, paciente_id uuid, profesional_id uuid, sillon_id uuid,
    inicio timestamptz, rango tstzrange, estado text, datos jsonb
  )
  LANGUAGE sql
  STABLE
BEGIN ATOMIC
  SELECT t.id, t.clinica_id, t.sede_id, t.paciente_id, t.profesional_id, t.sillon_id, t.inicio,
         t.rango, t.estado,
         pg_catalog.jsonb_build_object(
           'id', t.id,
           'sedeId', t.sede_id,
           'paciente', pg_catalog.jsonb_build_object(
             'id', p.id,
             'nombre', p.nombres || COALESCE(' ' || p.apellidos, ''),
             'telefono', p.telefono,
             'conAlerta', p.con_alerta),
           'profesional', pg_catalog.jsonb_build_object(
             'id', pr.id, 'nombre', pr.nombre, 'color', pr.color),
           'sillon', CASE WHEN x.id IS NOT NULL
                          THEN pg_catalog.jsonb_build_object('id', x.id, 'nombre', x.nombre) END,
           'tratamiento', CASE WHEN tr.id IS NOT NULL
                               THEN pg_catalog.jsonb_build_object('id', tr.id, 'nombre', tr.nombre) END,
           'inicio', app.iso_utc(t.inicio),
           'fin', app.iso_utc(pg_catalog.upper(t.rango)),
           'duracionMin', t.duracion_min,
           'estado', t.estado,
           'origen', t.origen,
           'nota', t.nota,
           'cancelacion', CASE WHEN t.estado = 'cancelada' THEN pg_catalog.jsonb_build_object(
                            'motivo', t.motivo_cancelacion,
                            'por', uc.nombre,
                            'en', app.iso_utc(t.cancelado_en)) END,
           'creadoPor', ua.nombre,
           'creadoEn', app.iso_utc(t.created_at))
  FROM app.turno t
  JOIN app.resumen_pacientes() p ON p.clinica_id = t.clinica_id AND p.id = t.paciente_id
  JOIN app.profesional pr ON pr.clinica_id = t.clinica_id AND pr.id = t.profesional_id
  LEFT JOIN app.sillon x ON x.clinica_id = t.clinica_id AND x.id = t.sillon_id
  LEFT JOIN app.tratamiento tr ON tr.clinica_id = t.clinica_id AND tr.id = t.tratamiento_id
  LEFT JOIN app.usuario ua ON ua.id = t.created_by
  LEFT JOIN app.usuario uc ON uc.id = t.cancelado_por
  WHERE t.clinica_id = app.clinica_actual();
END;
COMMENT ON FUNCTION app.turnos_detallados() IS
  'Turnos de la clínica del contexto con paciente (nombre, teléfono, conAlerta), profesional, sillón, tratamiento y cancelación; datos = turnoSchema del contrato.';

-- ---------------------------------------------------------------------------------------------
-- Validaciones de escritura (solo las usan las funciones SECURITY DEFINER: no son de app_api)
-- ---------------------------------------------------------------------------------------------

-- Duración, paso de 15, profesional, sede (dada o deducida del tramo), sede permitida y abierta, y
-- «¿cabe?» con app.ventanas_turno. Devuelve la sede y el sillón fijo del tramo donde cabe (NULL si
-- no tiene o está inactivo). p_ahora: el «ahora» del corte del pasado (editar pasa el inicio cuando
-- no cambia, así un turno ya empezado se puede alargar o cambiar de sillón).
CREATE OR REPLACE FUNCTION app.validar_horario_turno(
  p_sede_id uuid,
  p_profesional_id uuid,
  p_inicio timestamptz,
  p_duracion_min integer,
  p_ahora timestamptz DEFAULT pg_catalog.now(),
  OUT sede_id uuid,
  OUT sillon_tramo_id uuid
)
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_origen CONSTANT timestamptz := TIMESTAMPTZ '2000-01-01 00:00:00+00';
  v_zona text;
  v_rango tstzrange;
  v_local timestamp;
  v_fecha date;
  v_dow integer;
  v_piso timestamptz;
  v_prof record;
  v_sede record;
  v_libre record;
  v_horario tstzmultirange;
  v_texto text;
  v_bloqueo record;
BEGIN
  IF p_duracion_min IS NULL OR p_duracion_min NOT BETWEEN 15 AND 480 OR p_duracion_min % 15 <> 0 THEN
    RAISE EXCEPTION 'La duración va de 15 minutos a 8 horas, en pasos de 15 minutos.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_duracion', COLUMN = 'duracionMin';
  END IF;
  IF p_inicio IS NULL OR NOT pg_catalog.isfinite(p_inicio) THEN
    RAISE EXCEPTION 'Elegí la fecha y la hora del turno.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_inicio_paso', COLUMN = 'inicio';
  END IF;
  IF p_inicio <> pg_catalog.date_bin('15 minutes', p_inicio, v_origen) THEN
    RAISE EXCEPTION 'La hora del turno va en pasos de 15 minutos (08:00, 08:15, 08:30…).'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_inicio_paso', COLUMN = 'inicio';
  END IF;

  SELECT c.zona_horaria INTO STRICT v_zona FROM app.clinica c WHERE c.id = v_clinica;
  v_rango := app.rango_turno(p_inicio, p_duracion_min);
  v_local := p_inicio AT TIME ZONE v_zona;
  v_fecha := v_local::date;
  v_dow := pg_catalog.date_part('dow', v_local)::integer;
  v_piso := pg_catalog.date_bin('15 minutes', COALESCE(p_ahora, pg_catalog.now()), v_origen);

  SELECT p.nombre, p.activo INTO v_prof
  FROM app.profesional p WHERE p.clinica_id = v_clinica AND p.id = p_profesional_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay ningún profesional con ese id en esta clínica.'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'profesional_no_encontrado',
            COLUMN = 'profesionalId';
  END IF;
  IF NOT v_prof.activo THEN
    RAISE EXCEPTION '% está desactivado/a: elegí otro profesional.', v_prof.nombre
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_profesional_inactivo',
            COLUMN = 'profesionalId';
  END IF;

  -- Sede: la dada o («Todas») la del tramo del profesional que contiene el horario (o, si ninguno
  -- lo contiene entero, el que contiene el inicio: el error dirá que no entra en ese tramo).
  sede_id := p_sede_id;
  IF sede_id IS NULL THEN
    SELECT d.sede_id INTO sede_id
    FROM app.profesional_disponibilidad d
    WHERE d.clinica_id = v_clinica AND d.profesional_id = p_profesional_id AND d.activo
      AND d.dia_semana = v_dow
      AND pg_catalog.tstzrange((v_fecha + d.hora_inicio) AT TIME ZONE v_zona,
                               (v_fecha + d.hora_fin) AT TIME ZONE v_zona) @> p_inicio
    ORDER BY pg_catalog.tstzrange((v_fecha + d.hora_inicio) AT TIME ZONE v_zona,
                                  (v_fecha + d.hora_fin) AT TIME ZONE v_zona) @> v_rango DESC,
             d.hora_inicio
    LIMIT 1;
    IF sede_id IS NULL THEN
      RAISE EXCEPTION '% no atiende en ninguna sede a esa hora: elegí la sede o cambiá la hora.',
        v_prof.nombre
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_sin_tramo', COLUMN = 'sedeId';
    END IF;
  END IF;

  SELECT s.nombre, s.estado, s.deleted_at INTO v_sede
  FROM app.sede s WHERE s.clinica_id = v_clinica AND s.id = sede_id;
  IF NOT FOUND OR (NOT app.sesion_del_dueno() AND NOT app.sede_permitida(sede_id)) THEN
    RAISE EXCEPTION 'No podés agendar en esa sede: no es una de tus sedes.'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'sede_no_permitida', COLUMN = 'sedeId';
  END IF;
  IF v_sede.deleted_at IS NOT NULL OR v_sede.estado <> 'abierta' THEN
    RAISE EXCEPTION '% %: no recibe turnos.', v_sede.nombre,
      CASE WHEN v_sede.estado = 'proxima' AND v_sede.deleted_at IS NULL THEN 'todavía no abrió'
           ELSE 'está cerrada' END
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_sede_no_abierta',
            COLUMN = 'sedeId';
  END IF;

  -- ¿Cabe? La misma regla que la disponibilidad (sin contar turnos: eso lo decide la exclusión).
  SELECT v.sillon_id INTO v_libre
  FROM app.ventanas_turno(v_fecha, sede_id, p_profesional_id, false, NULL, COALESCE(p_ahora, pg_catalog.now())) v
  WHERE v.libre @> v_rango
  ORDER BY v.tramo
  LIMIT 1;
  IF FOUND THEN
    sillon_tramo_id := v_libre.sillon_id;
    RETURN;
  END IF;

  -- No cabe: por qué (solo para el mensaje; la decisión ya la tomó la regla de arriba).
  IF p_inicio < v_piso THEN
    RAISE EXCEPTION 'Ese horario ya pasó: elegí una hora desde las %.',
      pg_catalog.to_char(v_piso AT TIME ZONE v_zona, 'HH24:MI')
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_en_el_pasado', COLUMN = 'inicio';
  END IF;
  SELECT pg_catalog.range_agg(pg_catalog.tstzrange((v_fecha + h.hora_inicio) AT TIME ZONE v_zona,
                                                   (v_fecha + h.hora_fin) AT TIME ZONE v_zona)),
         pg_catalog.string_agg(pg_catalog.to_char(h.hora_inicio, 'HH24:MI') || ' a '
                               || pg_catalog.to_char(h.hora_fin, 'HH24:MI'), ' y ' ORDER BY h.hora_inicio)
    INTO v_horario, v_texto
  FROM app.sede_horario h
  WHERE h.clinica_id = v_clinica AND h.sede_id = sede_id AND h.activo AND h.dia_semana = v_dow;
  IF v_horario IS NULL THEN
    RAISE EXCEPTION '% no atiende ese día.', v_sede.nombre
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_fuera_de_horario_sede',
            COLUMN = 'inicio';
  END IF;
  IF NOT v_horario @> v_rango THEN
    RAISE EXCEPTION 'Ese horario está fuera del horario de % (ese día atiende de %).', v_sede.nombre, v_texto
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_fuera_de_horario_sede',
            COLUMN = 'inicio';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM app.profesional_disponibilidad d
    WHERE d.clinica_id = v_clinica AND d.profesional_id = p_profesional_id AND d.sede_id = sede_id
      AND d.activo AND d.dia_semana = v_dow
      AND pg_catalog.tstzrange((v_fecha + d.hora_inicio) AT TIME ZONE v_zona,
                               (v_fecha + d.hora_fin) AT TIME ZONE v_zona) @> v_rango
  ) THEN
    SELECT pg_catalog.string_agg(pg_catalog.to_char(d.hora_inicio, 'HH24:MI') || ' a '
                                 || pg_catalog.to_char(d.hora_fin, 'HH24:MI'), ' y ' ORDER BY d.hora_inicio)
      INTO v_texto
    FROM app.profesional_disponibilidad d
    WHERE d.clinica_id = v_clinica AND d.profesional_id = p_profesional_id AND d.sede_id = sede_id
      AND d.activo AND d.dia_semana = v_dow;
    RAISE EXCEPTION '% no atiende en % a esa hora%.', v_prof.nombre, v_sede.nombre,
      CASE WHEN v_texto IS NULL THEN ' (ese día no atiende ahí)'
           ELSE ' (ese día atiende de ' || v_texto || ')' END
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_fuera_de_tramo', COLUMN = 'inicio';
  END IF;
  SELECT b.desde, b.hasta, b.motivo INTO v_bloqueo
  FROM app.profesional_bloqueo b
  WHERE b.clinica_id = v_clinica AND b.profesional_id = p_profesional_id AND b.deleted_at IS NULL
    AND pg_catalog.tstzrange(b.desde, b.hasta) && v_rango
  ORDER BY b.desde
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '% tiene la agenda bloqueada de % a % (%).', v_prof.nombre,
      pg_catalog.to_char(v_bloqueo.desde AT TIME ZONE v_zona, 'DD/MM HH24:MI'),
      pg_catalog.to_char(v_bloqueo.hasta AT TIME ZONE v_zona, 'DD/MM HH24:MI'), v_bloqueo.motivo
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_en_bloqueo', COLUMN = 'inicio';
  END IF;
  RAISE EXCEPTION 'Ese horario no está disponible: elegí otro.'
    USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_fuera_de_horario', COLUMN = 'inicio';
END
$$;

CREATE OR REPLACE FUNCTION app.validar_sillon_turno(p_sede_id uuid, p_sillon_id uuid) RETURNS void
  LANGUAGE plpgsql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_sillon_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.sillon x
    WHERE x.clinica_id = app.clinica_actual() AND x.id = p_sillon_id AND x.sede_id = p_sede_id
      AND x.activo
  ) THEN
    RAISE EXCEPTION 'Ese sillón no está disponible en esa sede: elegí otro.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_sillon_invalido',
            COLUMN = 'sillonId';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION app.validar_tratamiento_turno(p_tratamiento_id uuid) RETURNS void
  LANGUAGE plpgsql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_tratamiento_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.tratamiento t
    WHERE t.clinica_id = app.clinica_actual() AND t.id = p_tratamiento_id AND t.activo
  ) THEN
    RAISE EXCEPTION 'Ese tratamiento no está en el catálogo activo: elegí otro.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_tratamiento_invalido',
            COLUMN = 'tratamientoId';
  END IF;
END
$$;

-- Nota sin espacios alrededor; vacía = NULL; hasta 500.
CREATE OR REPLACE FUNCTION app.normalizar_nota_turno(p_nota text) RETURNS text
  LANGUAGE plpgsql
  IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_nota text := NULLIF(pg_catalog.btrim(p_nota), '');
BEGIN
  IF pg_catalog.char_length(v_nota) > 500 THEN
    RAISE EXCEPTION 'La nota va hasta 500 letras.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_nota', COLUMN = 'nota';
  END IF;
  RETURN v_nota;
END
$$;

-- Bloqueos consultivos de transacción por profesional y por sillón, en orden: dos escrituras que
-- pueden chocar comparten al menos uno y se ordenan.
CREATE OR REPLACE FUNCTION app.bloquear_agenda_turno(p_profesional_id uuid, p_sillon_id uuid)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica text := app.clinica_actual()::text;
  v_profesional bigint := pg_catalog.hashtextextended(
    'conecta:turno:profesional:' || v_clinica || ':' || p_profesional_id::text, 0);
  v_sillon bigint;
BEGIN
  IF p_sillon_id IS NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(v_profesional);
    RETURN;
  END IF;
  v_sillon := pg_catalog.hashtextextended(
    'conecta:turno:sillon:' || v_clinica || ':' || p_sillon_id::text, 0);
  PERFORM pg_catalog.pg_advisory_xact_lock(LEAST(v_profesional, v_sillon));
  IF v_sillon <> v_profesional THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(GREATEST(v_profesional, v_sillon));
  END IF;
END
$$;

-- Lo que la API necesita del turno que choca (sin datos del paciente).
CREATE OR REPLACE FUNCTION app.resumen_choque_turno(p_turno_id uuid) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'turnoId', t.id,
    'sedeId', t.sede_id,
    'sedePermitida', app.sesion_del_dueno() OR app.sede_permitida(t.sede_id),
    'profesional', pg_catalog.jsonb_build_object('id', pr.id, 'nombre', pr.nombre),
    'sillon', CASE WHEN x.id IS NOT NULL
                   THEN pg_catalog.jsonb_build_object('id', x.id, 'nombre', x.nombre) END,
    'inicio', app.iso_utc(t.inicio),
    'fin', app.iso_utc(pg_catalog.upper(t.rango)),
    'horaInicio', pg_catalog.to_char(t.inicio AT TIME ZONE c.zona_horaria, 'HH24:MI'),
    'horaFin', pg_catalog.to_char(pg_catalog.upper(t.rango) AT TIME ZONE c.zona_horaria, 'HH24:MI'))
  FROM app.turno t
  JOIN app.clinica c ON c.id = t.clinica_id
  JOIN app.profesional pr ON pr.clinica_id = t.clinica_id AND pr.id = t.profesional_id
  LEFT JOIN app.sillon x ON x.clinica_id = t.clinica_id AND x.id = t.sillon_id
  WHERE t.clinica_id = app.clinica_actual() AND t.id = p_turno_id
$$;

-- Después de capturar una violación de exclusión: busca el turno que choca y lanza el error con su
-- resumen (ver la cabecera). Siempre lanza.
CREATE OR REPLACE FUNCTION app.lanzar_superposicion(
  p_restriccion text, p_profesional_id uuid, p_sillon_id uuid, p_rango tstzrange,
  p_excluir_turno_id uuid
) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_sillon boolean := p_restriccion = 'turno_sillon_superpuesto';
  v_restriccion text := CASE WHEN p_restriccion = 'turno_sillon_superpuesto'
                             THEN 'turno_sillon_superpuesto' ELSE 'turno_profesional_superpuesto' END;
  v_otro uuid;
  v_detalle jsonb;
BEGIN
  SELECT o.id INTO v_otro
  FROM app.turno o
  WHERE o.clinica_id = app.clinica_actual()
    AND o.estado IN ('agendada', 'confirmada', 'en sala', 'atendida')
    AND o.rango && p_rango
    AND o.id IS DISTINCT FROM p_excluir_turno_id
    AND CASE WHEN v_sillon THEN o.sillon_id = p_sillon_id ELSE o.profesional_id = p_profesional_id END
  ORDER BY o.inicio, o.id
  LIMIT 1;
  IF v_otro IS NULL THEN
    RAISE EXCEPTION 'Ese horario ya está ocupado: elegí otro.'
      USING ERRCODE = 'exclusion_violation', CONSTRAINT = v_restriccion,
            COLUMN = CASE WHEN v_sillon THEN 'sillonId' ELSE 'inicio' END;
  END IF;
  v_detalle := app.resumen_choque_turno(v_otro) || pg_catalog.jsonb_build_object('restriccion', v_restriccion);
  IF v_sillon THEN
    RAISE EXCEPTION 'Ese sillón ya está ocupado: % atiende en % de % a %.',
      v_detalle -> 'profesional' ->> 'nombre', v_detalle -> 'sillon' ->> 'nombre',
      v_detalle ->> 'horaInicio', v_detalle ->> 'horaFin'
      USING ERRCODE = 'exclusion_violation', CONSTRAINT = v_restriccion, COLUMN = 'sillonId',
            DETAIL = v_detalle::text;
  END IF;
  RAISE EXCEPTION 'Ese horario ya está ocupado: % atiende de % a %.',
    v_detalle -> 'profesional' ->> 'nombre', v_detalle ->> 'horaInicio', v_detalle ->> 'horaFin'
    USING ERRCODE = 'exclusion_violation', CONSTRAINT = v_restriccion, COLUMN = 'inicio',
          DETAIL = v_detalle::text;
END
$$;

-- Aviso de paciente ocupado: otro turno activo del mismo paciente que se pisa con p_turno_id. Si
-- no se confirmó, lanza (y se revierte la escritura).
CREATE OR REPLACE FUNCTION app.revisar_paciente_ocupado(p_turno_id uuid, p_confirmado boolean)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_turno record;
  v_otro uuid;
  v_detalle jsonb;
  v_visible boolean;
BEGIN
  IF COALESCE(p_confirmado, false) THEN
    RETURN;
  END IF;
  SELECT t.paciente_id, t.inicio, t.rango INTO v_turno
  FROM app.turno t WHERE t.clinica_id = v_clinica AND t.id = p_turno_id;
  SELECT o.id INTO v_otro
  FROM app.turno o
  WHERE o.clinica_id = v_clinica AND o.paciente_id = v_turno.paciente_id AND o.id <> p_turno_id
    AND o.estado IN ('agendada', 'confirmada', 'en sala', 'atendida')
    AND o.inicio < pg_catalog.upper(v_turno.rango)
    AND o.inicio > v_turno.inicio - interval '480 minutes'
    AND o.rango && v_turno.rango
  ORDER BY o.inicio, o.id
  LIMIT 1;
  IF v_otro IS NULL THEN
    RETURN;
  END IF;
  v_detalle := app.resumen_choque_turno(v_otro);
  v_visible := (v_detalle ->> 'sedePermitida')::boolean;
  IF v_visible THEN
    v_detalle := v_detalle || pg_catalog.jsonb_build_object(
      'restriccion', 'turno_paciente_ocupado',
      'existente', (SELECT d.datos FROM app.turnos_detallados() d WHERE d.id = v_otro));
  ELSE
    -- De una sede que quien pide no puede ver: solo el id y la sede (nada del profesional ni la hora).
    v_detalle := pg_catalog.jsonb_build_object(
      'restriccion', 'turno_paciente_ocupado', 'turnoId', v_otro, 'sedeId', v_detalle -> 'sedeId',
      'sedePermitida', false, 'existente', NULL);
  END IF;
  IF v_visible THEN
    RAISE EXCEPTION 'El paciente ya tiene otro turno a esa hora: con % de % a %. Si querés agendarlo igual, confirmalo.',
      v_detalle -> 'profesional' ->> 'nombre', v_detalle ->> 'horaInicio', v_detalle ->> 'horaFin'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'turno_paciente_ocupado',
            COLUMN = 'confirmarPacienteOcupado', DETAIL = v_detalle::text;
  END IF;
  RAISE EXCEPTION 'El paciente ya tiene otro turno a esa hora en otra sede. Si querés agendarlo igual, confirmalo.'
    USING ERRCODE = 'unique_violation', CONSTRAINT = 'turno_paciente_ocupado',
          COLUMN = 'confirmarPacienteOcupado', DETAIL = v_detalle::text;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Escritura
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.crear_turno(
  p_paciente_id uuid,
  p_profesional_id uuid,
  p_inicio timestamptz,
  p_duracion_min integer,
  p_sede_id uuid DEFAULT NULL,
  p_sillon_id uuid DEFAULT NULL,
  p_tratamiento_id uuid DEFAULT NULL,
  p_nota text DEFAULT NULL,
  p_confirmar_paciente_ocupado boolean DEFAULT false,
  p_origen text DEFAULT 'recepcion'
) RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_id uuid := gen_random_uuid();
  v_activo boolean;
  v_sede uuid;
  v_sillon uuid;
  v_sillon_tramo uuid;
  v_nota text;
  v_restriccion text;
BEGIN
  PERFORM app.exigir_permiso_agenda('crear');

  SELECT p.activo INTO v_activo FROM app.paciente p WHERE p.clinica_id = v_clinica AND p.id = p_paciente_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay ningún paciente con ese id en esta clínica.'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'paciente_no_encontrado', COLUMN = 'pacienteId';
  END IF;
  IF NOT v_activo THEN
    RAISE EXCEPTION 'El paciente está dado de baja: reactivalo antes de darle un turno.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_paciente_inactivo',
            COLUMN = 'pacienteId';
  END IF;
  IF p_origen IS NULL OR p_origen NOT IN ('recepcion', 'online', 'whatsapp') THEN
    RAISE EXCEPTION 'El origen del turno es recepcion, online o whatsapp.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_origen', COLUMN = 'origen';
  END IF;
  v_nota := app.normalizar_nota_turno(p_nota);
  PERFORM app.validar_tratamiento_turno(p_tratamiento_id);

  SELECT h.sede_id, h.sillon_tramo_id INTO v_sede, v_sillon_tramo
  FROM app.validar_horario_turno(p_sede_id, p_profesional_id, p_inicio, p_duracion_min) h;
  IF p_sillon_id IS NOT NULL THEN
    PERFORM app.validar_sillon_turno(v_sede, p_sillon_id);
    v_sillon := p_sillon_id;
  ELSE
    v_sillon := v_sillon_tramo;
  END IF;

  PERFORM app.bloquear_agenda_turno(p_profesional_id, v_sillon);
  BEGIN
    INSERT INTO app.turno (id, clinica_id, sede_id, paciente_id, profesional_id, sillon_id,
                           tratamiento_id, inicio, duracion_min, origen, nota)
    VALUES (v_id, v_clinica, v_sede, p_paciente_id, p_profesional_id, v_sillon, p_tratamiento_id,
            p_inicio, p_duracion_min, p_origen, v_nota);
  EXCEPTION WHEN exclusion_violation THEN
    GET STACKED DIAGNOSTICS v_restriccion = CONSTRAINT_NAME;
    PERFORM app.lanzar_superposicion(v_restriccion, p_profesional_id, v_sillon,
                                     app.rango_turno(p_inicio, p_duracion_min), NULL);
  END;
  PERFORM app.revisar_paciente_ocupado(v_id, p_confirmar_paciente_ocupado);
  RETURN v_id;
END
$$;
COMMENT ON FUNCTION app.crear_turno(uuid, uuid, timestamptz, integer, uuid, uuid, uuid, text, boolean, text) IS
  'Crea un turno agendado (agenda:crear, sede permitida) con todas las reglas de la agenda. Devuelve su id.';

CREATE OR REPLACE FUNCTION app.editar_turno(
  p_turno_id uuid,
  p_cambios jsonb,
  p_confirmar_paciente_ocupado boolean DEFAULT false
) RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_t app.turno%ROWTYPE;
  v_clave text;
  v_tipo text;
  v_sede uuid;
  v_profesional uuid;
  v_inicio timestamptz;
  v_duracion integer;
  v_sillon uuid;
  v_tratamiento uuid;
  v_nota text;
  v_sillon_tramo uuid;
  v_mueve boolean;
  v_restriccion text;
BEGIN
  PERFORM app.exigir_permiso_agenda('editar');
  IF p_cambios IS NULL OR pg_catalog.jsonb_typeof(p_cambios) <> 'object' THEN
    RAISE EXCEPTION 'Los cambios del turno tienen que ser un objeto.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_cambios_invalidos';
  END IF;
  FOR v_clave, v_tipo IN
    SELECT e.key, pg_catalog.jsonb_typeof(e.value) FROM pg_catalog.jsonb_each(p_cambios) e
  LOOP
    IF v_clave NOT IN ('sedeId', 'profesionalId', 'tratamientoId', 'sillonId', 'inicio',
                       'duracionMin', 'nota')
       OR (v_clave IN ('sedeId', 'profesionalId', 'inicio') AND v_tipo <> 'string')
       OR (v_clave IN ('tratamientoId', 'sillonId', 'nota') AND v_tipo NOT IN ('string', 'null'))
       OR (v_clave = 'duracionMin' AND v_tipo <> 'number') THEN
      RAISE EXCEPTION 'El cambio «%» no es válido.', pg_catalog.left(v_clave, 40)
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_cambios_invalidos',
              COLUMN = pg_catalog.left(v_clave, 40);
    END IF;
  END LOOP;

  SELECT * INTO v_t FROM app.turno t WHERE t.clinica_id = v_clinica AND t.id = p_turno_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay ningún turno con ese id en esta clínica.'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'turno_no_encontrado';
  END IF;
  IF NOT app.sesion_del_dueno() AND NOT app.sede_permitida(v_t.sede_id) THEN
    RAISE EXCEPTION 'Ese turno es de una sede que no es tuya.'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'sede_no_permitida', COLUMN = 'sedeId';
  END IF;
  IF v_t.estado NOT IN ('agendada', 'confirmada') THEN
    RAISE EXCEPTION 'Solo se mueve o corrige un turno agendado o confirmado (este está %).', v_t.estado
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'turno_no_editable';
  END IF;

  v_sede := v_t.sede_id;
  v_profesional := v_t.profesional_id;
  v_inicio := v_t.inicio;
  v_duracion := v_t.duracion_min;
  v_sillon := v_t.sillon_id;
  v_tratamiento := v_t.tratamiento_id;
  v_nota := v_t.nota;
  BEGIN
    v_clave := 'sedeId';
    IF p_cambios ? v_clave THEN v_sede := (p_cambios ->> v_clave)::uuid; END IF;
    v_clave := 'profesionalId';
    IF p_cambios ? v_clave THEN v_profesional := (p_cambios ->> v_clave)::uuid; END IF;
    v_clave := 'inicio';
    IF p_cambios ? v_clave THEN v_inicio := (p_cambios ->> v_clave)::timestamptz; END IF;
    v_clave := 'duracionMin';
    IF p_cambios ? v_clave THEN v_duracion := (p_cambios ->> v_clave)::integer; END IF;
    v_clave := 'tratamientoId';
    IF p_cambios ? v_clave THEN v_tratamiento := (p_cambios ->> v_clave)::uuid; END IF;
    v_clave := 'sillonId';
    IF p_cambios ? v_clave THEN v_sillon := (p_cambios ->> v_clave)::uuid; END IF;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'El cambio «%» no tiene un valor válido.', v_clave
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_cambios_invalidos',
            COLUMN = v_clave;
  END;
  IF p_cambios ? 'nota' THEN
    v_nota := app.normalizar_nota_turno(p_cambios ->> 'nota');
  END IF;
  IF v_tratamiento IS DISTINCT FROM v_t.tratamiento_id THEN
    PERFORM app.validar_tratamiento_turno(v_tratamiento);
  END IF;

  v_mueve := (v_sede, v_profesional, v_inicio, v_duracion)
             IS DISTINCT FROM (v_t.sede_id, v_t.profesional_id, v_t.inicio, v_t.duracion_min::integer);
  IF v_mueve THEN
    -- Si el inicio no cambia, el corte del pasado no lo alcanza (un turno ya empezado se alarga).
    SELECT h.sede_id, h.sillon_tramo_id INTO v_sede, v_sillon_tramo
    FROM app.validar_horario_turno(
      v_sede, v_profesional, v_inicio, v_duracion,
      CASE WHEN v_inicio = v_t.inicio THEN LEAST(pg_catalog.now(), v_t.inicio) ELSE pg_catalog.now() END) h;
  END IF;
  IF p_cambios ? 'sillonId' THEN
    IF v_sillon IS NOT NULL
       AND (v_sillon IS DISTINCT FROM v_t.sillon_id OR v_sede IS DISTINCT FROM v_t.sede_id) THEN
      PERFORM app.validar_sillon_turno(v_sede, v_sillon);
    END IF;
  ELSIF v_sede IS DISTINCT FROM v_t.sede_id THEN
    v_sillon := v_sillon_tramo;
  END IF;

  IF (v_sede, v_profesional, v_inicio, v_duracion, v_sillon, v_tratamiento, v_nota)
     IS NOT DISTINCT FROM (v_t.sede_id, v_t.profesional_id, v_t.inicio, v_t.duracion_min::integer,
                           v_t.sillon_id, v_t.tratamiento_id, v_t.nota) THEN
    RETURN false;
  END IF;

  IF v_mueve OR v_sillon IS DISTINCT FROM v_t.sillon_id THEN
    PERFORM app.bloquear_agenda_turno(v_profesional, v_sillon);
  END IF;
  BEGIN
    UPDATE app.turno t
    SET sede_id = v_sede, profesional_id = v_profesional, inicio = v_inicio,
        duracion_min = v_duracion, sillon_id = v_sillon, tratamiento_id = v_tratamiento,
        nota = v_nota
    WHERE t.clinica_id = v_clinica AND t.id = p_turno_id;
  EXCEPTION WHEN exclusion_violation THEN
    GET STACKED DIAGNOSTICS v_restriccion = CONSTRAINT_NAME;
    PERFORM app.lanzar_superposicion(v_restriccion, v_profesional, v_sillon,
                                     app.rango_turno(v_inicio, v_duracion), p_turno_id);
  END;
  IF v_mueve THEN
    PERFORM app.revisar_paciente_ocupado(p_turno_id, p_confirmar_paciente_ocupado);
  END IF;
  RETURN true;
END
$$;
COMMENT ON FUNCTION app.editar_turno(uuid, jsonb, boolean) IS
  'Mueve o corrige un turno agendado o confirmado (agenda:editar, sede permitida) con las mismas reglas que al crear. false si no cambió nada.';

CREATE OR REPLACE FUNCTION app.cambiar_estado_turno(
  p_turno_id uuid,
  p_estado text,
  p_motivo text DEFAULT NULL
) RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_orden CONSTANT text[] := ARRAY['agendada', 'confirmada', 'en sala', 'atendida'];
  v_t record;
  v_motivo text := NULLIF(pg_catalog.btrim(p_motivo), '');
BEGIN
  PERFORM app.exigir_permiso_agenda('editar');
  IF p_estado = 'cancelada' THEN
    RAISE EXCEPTION 'Para cancelar un turno usá «Cancelar» (pide el motivo).'
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'turno_transicion_invalida',
            COLUMN = 'estado';
  END IF;
  IF p_estado IS NULL OR p_estado NOT IN ('agendada', 'confirmada', 'en sala', 'atendida', 'ausente') THEN
    RAISE EXCEPTION 'Ese estado no existe: agendada, confirmada, en sala, atendida o ausente.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_estado_invalido',
            COLUMN = 'estado';
  END IF;
  IF pg_catalog.char_length(v_motivo) NOT BETWEEN 3 AND 300 THEN
    RAISE EXCEPTION 'El motivo va de 3 a 300 letras.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_motivo', COLUMN = 'motivo';
  END IF;

  SELECT t.estado, t.inicio, t.sede_id INTO v_t
  FROM app.turno t WHERE t.clinica_id = v_clinica AND t.id = p_turno_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay ningún turno con ese id en esta clínica.'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'turno_no_encontrado';
  END IF;
  IF NOT app.sesion_del_dueno() AND NOT app.sede_permitida(v_t.sede_id) THEN
    RAISE EXCEPTION 'Ese turno es de una sede que no es tuya.'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'sede_no_permitida', COLUMN = 'sedeId';
  END IF;
  IF v_t.estado = p_estado THEN
    RETURN false;
  END IF;
  IF v_t.estado IN ('cancelada', 'ausente') THEN
    RAISE EXCEPTION 'Este turno está % y ya no cambia de estado: si hace falta, agendá uno nuevo.', v_t.estado
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'turno_estado_final';
  END IF;
  IF p_estado = 'ausente' THEN
    IF v_t.estado NOT IN ('agendada', 'confirmada') THEN
      RAISE EXCEPTION 'Solo se marca ausente un turno agendado o confirmado (este está %).', v_t.estado
        USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'turno_transicion_invalida',
              COLUMN = 'estado';
    END IF;
    IF pg_catalog.now() < v_t.inicio THEN
      RAISE EXCEPTION 'Todavía no es la hora del turno: se marca ausente una vez pasada la hora de inicio.'
        USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'turno_ausente_antes_de_hora',
              COLUMN = 'estado';
    END IF;
  ELSIF pg_catalog.array_position(v_orden, p_estado) < pg_catalog.array_position(v_orden, v_t.estado)
        AND v_motivo IS NULL THEN
    RAISE EXCEPTION 'Para volver a «%» contanos el motivo.', p_estado
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_retroceso_sin_motivo',
            COLUMN = 'motivo';
  END IF;

  PERFORM pg_catalog.set_config('app.motivo_estado', COALESCE(v_motivo, ''), true);
  UPDATE app.turno t SET estado = p_estado WHERE t.clinica_id = v_clinica AND t.id = p_turno_id;
  PERFORM pg_catalog.set_config('app.motivo_estado', '', true);
  RETURN true;
END
$$;
COMMENT ON FUNCTION app.cambiar_estado_turno(uuid, text, text) IS
  'Avanza, vuelve atrás (con motivo) o marca ausente un turno (agenda:editar, sede permitida). false si ya estaba en ese estado.';

CREATE OR REPLACE FUNCTION app.cancelar_turno(p_turno_id uuid, p_motivo text) RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_t record;
  v_motivo text := NULLIF(pg_catalog.btrim(p_motivo), '');
BEGIN
  PERFORM app.exigir_permiso_agenda('anular');
  IF v_motivo IS NULL OR pg_catalog.char_length(v_motivo) NOT BETWEEN 3 AND 300 THEN
    RAISE EXCEPTION 'Contanos por qué se cancela el turno (3 a 300 letras).'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_cancelacion_sin_motivo',
            COLUMN = 'motivo';
  END IF;
  SELECT t.estado, t.sede_id INTO v_t
  FROM app.turno t WHERE t.clinica_id = v_clinica AND t.id = p_turno_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay ningún turno con ese id en esta clínica.'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'turno_no_encontrado';
  END IF;
  IF NOT app.sesion_del_dueno() AND NOT app.sede_permitida(v_t.sede_id) THEN
    RAISE EXCEPTION 'Ese turno es de una sede que no es tuya.'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'sede_no_permitida', COLUMN = 'sedeId';
  END IF;
  IF v_t.estado IN ('cancelada', 'ausente') THEN
    RAISE EXCEPTION 'Este turno está % y ya no cambia de estado.', v_t.estado
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'turno_estado_final';
  END IF;
  IF v_t.estado NOT IN ('agendada', 'confirmada') THEN
    RAISE EXCEPTION 'Un turno % no se cancela.', v_t.estado
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'turno_transicion_invalida';
  END IF;

  PERFORM pg_catalog.set_config('app.motivo_estado', v_motivo, true);
  UPDATE app.turno t
  SET estado = 'cancelada', cancelado_por = app.usuario_actual(), cancelado_en = pg_catalog.now(),
      motivo_cancelacion = v_motivo
  WHERE t.clinica_id = v_clinica AND t.id = p_turno_id;
  PERFORM pg_catalog.set_config('app.motivo_estado', '', true);
  RETURN true;
END
$$;
COMMENT ON FUNCTION app.cancelar_turno(uuid, text) IS
  'Cancela un turno agendado o confirmado con motivo (agenda:anular, sede permitida). No se borra y libera el hueco.';

-- ---------------------------------------------------------------------------------------------
-- Lectura
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.disponibilidad(
  p_fecha date,
  p_duracion_min integer,
  p_sede_id uuid DEFAULT NULL,
  p_profesional_id uuid DEFAULT NULL,
  p_excluir_turno_id uuid DEFAULT NULL,
  p_ahora timestamptz DEFAULT pg_catalog.now()
) RETURNS TABLE (profesional_id uuid, sede_id uuid, sillon_id uuid, inicio timestamptz, fin timestamptz)
  LANGUAGE plpgsql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_sedes uuid[];
BEGIN
  IF app.clinica_actual() IS NULL
     OR (NOT app.sesion_del_dueno() AND NOT app.tiene_permiso('agenda', 'ver')) THEN
    RAISE EXCEPTION 'Tu rol no tiene el permiso que hace falta para esto (agenda:ver).'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'agenda_sin_permiso';
  END IF;
  IF p_fecha IS NULL OR NOT pg_catalog.isfinite(p_fecha) THEN
    RAISE EXCEPTION 'Elegí el día.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'agenda_rango', COLUMN = 'fecha';
  END IF;
  IF p_duracion_min IS NULL OR p_duracion_min NOT BETWEEN 15 AND 480 OR p_duracion_min % 15 <> 0 THEN
    RAISE EXCEPTION 'La duración va de 15 minutos a 8 horas, en pasos de 15 minutos.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'turno_duracion', COLUMN = 'duracionMin';
  END IF;
  IF p_sede_id IS NOT NULL THEN
    IF NOT app.sede_permitida(p_sede_id) THEN
      RAISE EXCEPTION 'Esa sede no es una de tus sedes.'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'sede_no_permitida', COLUMN = 'sedeId';
    END IF;
    v_sedes := ARRAY[p_sede_id];
  ELSE
    v_sedes := app.sedes_permitidas();
  END IF;

  -- MATERIALIZED: lo libre de cada tramo se calcula una vez, no una por cada inicio candidato.
  RETURN QUERY
    WITH v AS MATERIALIZED (
      SELECT * FROM app.ventanas_turno(p_fecha, p_sede_id, p_profesional_id, true,
                                       p_excluir_turno_id, COALESCE(p_ahora, pg_catalog.now())))
    SELECT v.profesional_id, v.sede_id, v.sillon_id, s.i,
           s.i + pg_catalog.make_interval(mins => p_duracion_min)
    FROM v
    CROSS JOIN LATERAL pg_catalog.generate_series(
      pg_catalog.date_bin('15 minutes', pg_catalog.lower(v.tramo), TIMESTAMPTZ '2000-01-01 00:00:00+00'),
      pg_catalog.upper(v.tramo), interval '15 minutes') AS s(i)
    WHERE v.sede_id = ANY (v_sedes)
      AND v.libre @> app.rango_turno(s.i, p_duracion_min)
    ORDER BY s.i, v.profesional_id, v.sede_id;
END
$$;
COMMENT ON FUNCTION app.disponibilidad(date, integer, uuid, uuid, uuid, timestamptz) IS
  'Huecos libres de ese día cada 15 minutos (agenda:ver, sedes permitidas): la misma regla que crear y mover (app.ventanas_turno), sin el turno p_excluir_turno_id.';

CREATE OR REPLACE FUNCTION app.agenda(
  p_desde date,
  p_hasta date,
  p_sede_id uuid DEFAULT NULL,
  p_incluir_cancelados boolean DEFAULT false
) RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_zona text;
  v_sedes uuid[];
  v_ini timestamptz;
  v_fin timestamptz;
  v_turnos jsonb;
  v_horarios jsonb;
  v_profesionales jsonb;
BEGIN
  IF v_clinica IS NULL OR (NOT app.sesion_del_dueno() AND NOT app.tiene_permiso('agenda', 'ver')) THEN
    RAISE EXCEPTION 'Tu rol no tiene el permiso que hace falta para esto (agenda:ver).'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'agenda_sin_permiso';
  END IF;
  IF p_desde IS NULL OR p_hasta IS NULL OR NOT pg_catalog.isfinite(p_desde)
     OR NOT pg_catalog.isfinite(p_hasta) OR p_hasta < p_desde OR p_hasta - p_desde > 31 THEN
    RAISE EXCEPTION 'Pedí la agenda de un rango de días válido (hasta un mes).'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'agenda_rango', COLUMN = 'hasta';
  END IF;
  IF p_sede_id IS NOT NULL THEN
    IF NOT app.sede_permitida(p_sede_id) THEN
      RAISE EXCEPTION 'Esa sede no es una de tus sedes.'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'sede_no_permitida', COLUMN = 'sedeId';
    END IF;
    v_sedes := ARRAY[p_sede_id];
  ELSE
    v_sedes := app.sedes_permitidas();
  END IF;
  SELECT c.zona_horaria INTO STRICT v_zona FROM app.clinica c WHERE c.id = v_clinica;
  v_ini := p_desde::timestamp without time zone AT TIME ZONE v_zona;
  v_fin := (p_hasta + 1)::timestamp without time zone AT TIME ZONE v_zona;

  SELECT COALESCE(pg_catalog.jsonb_agg(d.datos ORDER BY d.inicio, d.id), '[]'::jsonb) INTO v_turnos
  FROM app.turnos_detallados() d
  WHERE d.sede_id = ANY (v_sedes) AND d.inicio >= v_ini AND d.inicio < v_fin
    AND (COALESCE(p_incluir_cancelados, false) OR d.estado <> 'cancelada');

  WITH dias AS (
    SELECT f::date AS fecha, pg_catalog.date_part('dow', f)::integer AS dow
    FROM pg_catalog.generate_series(p_desde::timestamp without time zone,
                                    p_hasta::timestamp without time zone, interval '1 day') f
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'sedeId', h.sede_id,
           'fecha', pg_catalog.to_char(dias.fecha::timestamp without time zone, 'YYYY-MM-DD'),
           'horaInicio', pg_catalog.to_char(h.hora_inicio, 'HH24:MI'),
           'horaFin', pg_catalog.to_char(h.hora_fin, 'HH24:MI'),
           'intervaloMin', h.intervalo_min)
         ORDER BY dias.fecha, h.sede_id, h.hora_inicio), '[]'::jsonb)
    INTO v_horarios
  FROM dias
  JOIN app.sede_horario h
    ON h.clinica_id = v_clinica AND h.activo AND h.dia_semana = dias.dow AND h.sede_id = ANY (v_sedes)
  JOIN app.sede s
    ON s.clinica_id = h.clinica_id AND s.id = h.sede_id AND s.estado = 'abierta' AND s.deleted_at IS NULL;

  WITH dias AS (
    SELECT f::date AS fecha, pg_catalog.date_part('dow', f)::integer AS dow
    FROM pg_catalog.generate_series(p_desde::timestamp without time zone,
                                    p_hasta::timestamp without time zone, interval '1 day') f
  ),
  tramos AS (
    SELECT d.profesional_id, dias.fecha, d.sede_id, d.hora_inicio, d.hora_fin,
           x.id AS sillon_id, x.nombre AS sillon_nombre
    FROM dias
    JOIN app.profesional_disponibilidad d
      ON d.clinica_id = v_clinica AND d.activo AND d.dia_semana = dias.dow AND d.sede_id = ANY (v_sedes)
    JOIN app.sede s
      ON s.clinica_id = d.clinica_id AND s.id = d.sede_id AND s.estado = 'abierta' AND s.deleted_at IS NULL
    JOIN app.profesional p ON p.clinica_id = d.clinica_id AND p.id = d.profesional_id AND p.activo
    LEFT JOIN app.sillon x ON x.clinica_id = d.clinica_id AND x.id = d.sillon_id AND x.activo
  ),
  ids AS (
    SELECT tr.profesional_id FROM tramos tr
    UNION
    SELECT (e.valor -> 'profesional' ->> 'id')::uuid FROM pg_catalog.jsonb_array_elements(v_turnos) AS e(valor)
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', p.id,
           'nombre', p.nombre,
           'color', p.color,
           'especialidad', p.especialidad,
           'tramos', COALESCE((
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'fecha', pg_catalog.to_char(tr.fecha::timestamp without time zone, 'YYYY-MM-DD'),
                      'sedeId', tr.sede_id,
                      'horaInicio', pg_catalog.to_char(tr.hora_inicio, 'HH24:MI'),
                      'horaFin', pg_catalog.to_char(tr.hora_fin, 'HH24:MI'),
                      'sillon', CASE WHEN tr.sillon_id IS NOT NULL
                                     THEN pg_catalog.jsonb_build_object('id', tr.sillon_id,
                                                                        'nombre', tr.sillon_nombre) END)
                    ORDER BY tr.fecha, tr.hora_inicio, tr.sede_id)
             FROM tramos tr WHERE tr.profesional_id = p.id), '[]'::jsonb),
           'bloqueos', COALESCE((
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'desde', app.iso_utc(b.desde), 'hasta', app.iso_utc(b.hasta), 'motivo', b.motivo)
                    ORDER BY b.desde, b.id)
             FROM app.profesional_bloqueo b
             WHERE b.clinica_id = p.clinica_id AND b.profesional_id = p.id AND b.deleted_at IS NULL
               AND b.desde < v_fin AND b.hasta > v_ini), '[]'::jsonb))
         ORDER BY p.nombre, p.id), '[]'::jsonb)
    INTO v_profesionales
  FROM app.profesional p
  WHERE p.clinica_id = v_clinica AND p.id IN (SELECT ids.profesional_id FROM ids);

  RETURN pg_catalog.jsonb_build_object(
    'desde', pg_catalog.to_char(p_desde::timestamp without time zone, 'YYYY-MM-DD'),
    'hasta', pg_catalog.to_char(p_hasta::timestamp without time zone, 'YYYY-MM-DD'),
    'horarios', v_horarios,
    'profesionales', v_profesionales,
    'turnos', v_turnos);
END
$$;
COMMENT ON FUNCTION app.agenda(date, date, uuid, boolean) IS
  'Agenda de un rango de días en la zona de la clínica (agenda:ver; una sede permitida o todas): turnos, profesionales con tramos por fecha y bloqueos, horario de cada sede por fecha. Forma de agendaSchema.';

CREATE OR REPLACE FUNCTION app.turno_detalle(p_turno_id uuid) RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_datos jsonb;
  v_sede uuid;
  v_paciente uuid;
  v_estados jsonb;
  v_alertas jsonb := '[]'::jsonb;
BEGIN
  IF v_clinica IS NULL OR (NOT app.sesion_del_dueno() AND NOT app.tiene_permiso('agenda', 'ver')) THEN
    RAISE EXCEPTION 'Tu rol no tiene el permiso que hace falta para esto (agenda:ver).'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'agenda_sin_permiso';
  END IF;
  SELECT d.datos, d.sede_id, d.paciente_id INTO v_datos, v_sede, v_paciente
  FROM app.turnos_detallados() d WHERE d.id = p_turno_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay ningún turno con ese id en esta clínica.'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'turno_no_encontrado';
  END IF;
  IF NOT app.sesion_del_dueno() AND NOT app.sede_permitida(v_sede) THEN
    RAISE EXCEPTION 'Ese turno es de una sede que no es tuya.'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'sede_no_permitida', COLUMN = 'sedeId';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'estadoAnterior', l.estado_anterior,
           'estadoNuevo', l.estado_nuevo,
           'por', u.nombre,
           'en', app.iso_utc(l.cambiado_en),
           'motivo', l.motivo)
         ORDER BY l.cambiado_en, l.id), '[]'::jsonb)
    INTO v_estados
  FROM app.turno_estado_log l
  LEFT JOIN app.usuario u ON u.id = l.cambiado_por
  WHERE l.clinica_id = v_clinica AND l.turno_id = p_turno_id;

  -- Alertas del paciente con el mismo criterio que la ficha: con pacientes:ver; el detalle libre de
  -- las derivadas solo con ficha_clinica:ver (lo resuelve app.alertas_medicas por RLS).
  IF app.sesion_del_dueno() OR app.tiene_permiso('pacientes', 'ver') THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(x.alerta ORDER BY x.grupo, x.orden), '[]'::jsonb)
      INTO v_alertas
    FROM (
      SELECT 0 AS grupo, m.orden::bigint AS orden,
             pg_catalog.jsonb_build_object('origen', 'anamnesis', 'texto', m.texto, 'tipo', m.tipo,
                                           'detalle', m.detalle) AS alerta
      FROM app.alertas_medicas(v_paciente) m
      UNION ALL
      SELECT 1, pg_catalog.row_number() OVER (ORDER BY a.created_at, a.id),
             pg_catalog.jsonb_build_object('origen', 'manual', 'texto', a.texto, 'tipo', a.tipo,
                                           'detalle', NULL)
      FROM app.paciente_alerta a
      WHERE a.clinica_id = v_clinica AND a.paciente_id = v_paciente AND a.activa
    ) x;
  END IF;

  RETURN v_datos || pg_catalog.jsonb_build_object('estados', v_estados, 'alertas', v_alertas);
END
$$;
COMMENT ON FUNCTION app.turno_detalle(uuid) IS
  'Un turno con su registro de estados y las alertas del paciente (turnoDetalleSchema). agenda:ver y sede permitida.';

-- ---------------------------------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------------------------------
GRANT EXECUTE ON FUNCTION app.iso_utc(timestamptz) TO app_api;
GRANT EXECUTE ON FUNCTION app.sedes_permitidas() TO app_api;
GRANT EXECUTE ON FUNCTION app.sede_permitida(uuid) TO app_api;
GRANT EXECUTE ON FUNCTION app.ventanas_turno(date, uuid, uuid, boolean, uuid, timestamptz) TO app_api;
GRANT EXECUTE ON FUNCTION app.turnos_detallados() TO app_api;
GRANT EXECUTE ON FUNCTION app.crear_turno(uuid, uuid, timestamptz, integer, uuid, uuid, uuid, text, boolean, text) TO app_api;
GRANT EXECUTE ON FUNCTION app.editar_turno(uuid, jsonb, boolean) TO app_api;
GRANT EXECUTE ON FUNCTION app.cambiar_estado_turno(uuid, text, text) TO app_api;
GRANT EXECUTE ON FUNCTION app.cancelar_turno(uuid, text) TO app_api;
GRANT EXECUTE ON FUNCTION app.disponibilidad(date, integer, uuid, uuid, uuid, timestamptz) TO app_api;
GRANT EXECUTE ON FUNCTION app.agenda(date, date, uuid, boolean) TO app_api;
GRANT EXECUTE ON FUNCTION app.turno_detalle(uuid) TO app_api;

CALL app.asegurar_permisos();
