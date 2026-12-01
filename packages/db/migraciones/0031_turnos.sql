-- 0031_turnos: turno y turno_estado_log (módulo agenda, Sprint 5).
--
-- Contrato: packages/shared/src/contrato/agenda.ts (la cabecera tiene todas las reglas). Las
-- funciones que escriben y leen la agenda están en 0032; acá van las tablas y lo que vale para
-- cualquier escritura, venga de donde venga.
--
--   * turno: sede, paciente, profesional, sillón (opcional, de ESA sede: FK (clinica_id, sede_id,
--     sillon_id) -> sillon), tratamiento (opcional), inicio y duracion_min (15 a 480, múltiplo de
--     15; inicio en pasos de 15 minutos: turno_duracion_check, turno_inicio_check), rango
--     [inicio, inicio + duración) GENERADO (app.rango_turno), estado (agendada / confirmada /
--     en sala / atendida / cancelada / ausente; «en sala» con espacio, ESTADOS_TURNO del contrato),
--     origen (recepcion / online / whatsapp), nota (hasta 500), cancelación (quién, cuándo,
--     motivo de 3 a 300; turno_cancelacion_check: los tres existen si y solo si está cancelada,
--     salvo cancelado_por, que es NULL si canceló el sistema). FK compuestas a sede, paciente,
--     profesional, sillón y tratamiento. Nada se borra: cancelar es un estado.
--     paciente_id y origen no cambian nunca (app.fijar_auditoria_fila).
--   * SIN SUPERPOSICIÓN, para todos y también con pedidos simultáneos: dos restricciones de
--     exclusión (btree_gist, instalada en 0011) sobre los turnos ACTIVOS (los que ocupan lugar:
--     agendada, confirmada, en sala, atendida; ESTADOS_TURNO_ACTIVOS del contrato):
--       turno_profesional_superpuesto  (clinica_id =, profesional_id =, rango &&)
--       turno_sillon_superpuesto       (clinica_id =, sillon_id =, rango &&), con sillón
--     Rangos [inicio, fin): los turnos pegados no chocan. Cancelada y ausente no ocupan lugar.
--     Errores 23P01 con ese nombre en `constraint` (las funciones de 0032 los devuelven con el
--     turno que choca en `detail`, ver allí).
--   * app.proteger_turno (BEFORE UPDATE, para todos salvo una SESIÓN del dueño de las tablas:
--     migraciones, semilla, fábricas, correcciones de datos): un turno cancelado o ausente no
--     cambia más (turno_estado_final, 55000: no se reactiva); uno en sala o atendido no se mueve
--     (turno_no_editable, 55000). Es una defensa además de las funciones de 0032.
--   * turno_estado_log: un registro por cambio de estado (también el alta: estado_anterior NULL),
--     con quién (cambiado_por, del contexto), cuándo (clock_timestamp) y el motivo (obligatorio al
--     volver atrás o cancelar; lo valida 0032). Lo escribe SOLO el trigger turno_registrar_estado
--     (AFTER INSERT OR UPDATE de turno): cualquier camino que cambie el estado queda registrado. El
--     motivo llega por el ajuste local app.motivo_estado, que fijan las funciones de 0032 justo
--     antes del UPDATE. INMUTABLE: rechaza UPDATE (app.rechazar_modificacion), DELETE y TRUNCATE
--     para todos, dueño incluido. Es un registro derivado del cambio del turno (que sí se audita):
--     no lleva app.auditar.
--   * Auditoría: turno con app.auditar('agenda'). app.auditar() se reemplaza (igual que en 0021)
--     para que pasar un turno a «cancelada» quede como «anular» (se cancela con agenda:anular).
--   * app_api: solo SELECT en las dos tablas. Toda escritura pasa por las funciones de 0032, que
--     aplican las reglas (horario, permisos, sede, estados): la API no las puede saltear.
--   * SEDE EN LA BASE: app_api solo ve los turnos de sus sedes. Políticas RESTRICTIVAS para app_api
--     (turno_sede_permitida, turno_estado_log_sede_permitida): sede_id en app.sedes_permitidas(); el
--     registro de estados, si su turno se ve. No alcanzan a las funciones SECURITY DEFINER de 0032
--     (corren como el dueño de las tablas): esas ven toda la clínica, que hace falta para los choques
--     con otras sedes, y filtran por sede ellas mismas.
--   * app.sedes_permitidas() / app.sede_permitida(sede): las sedes donde opera el usuario del
--     contexto. Mismo criterio que la API (resolvedor-contexto) y que app.alcance_sedes (0015): sedes
--     no dadas de baja; todas si su rol tiene todas_las_sedes; si no, las de usuario_sede activo más
--     su sede por defecto. Membresía activa en una clínica activa.
--   * Índices: (clinica_id, sede_id, inicio) para la agenda de una sede, (clinica_id, paciente_id,
--     inicio) para «paciente ocupado» y la ficha, (clinica_id, profesional_id, inicio) y
--     (clinica_id, sillon_id, inicio) para los turnos de un profesional o de un sillón en un día
--     (disponibilidad: se acotan por inicio, que un turno dura como mucho 8 horas); los gist de las
--     exclusiones sirven para buscar los turnos activos que pisan un rango. turno_estado_log por (clinica_id, turno_id,
--     cambiado_en).

-- ---------------------------------------------------------------------------------------------
-- Rango del turno
-- ---------------------------------------------------------------------------------------------
-- [inicio, inicio + duración). IMMUTABLE a propósito: sumar MINUTOS a un timestamptz no depende de
-- la zona horaria (timestamptz + interval es STABLE solo porque los días y meses sí dependen).
CREATE OR REPLACE FUNCTION app.rango_turno(p_inicio timestamptz, p_duracion_min integer)
  RETURNS tstzrange
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN pg_catalog.tstzrange(p_inicio, p_inicio + pg_catalog.make_interval(mins => p_duracion_min), '[)');
COMMENT ON FUNCTION app.rango_turno(timestamptz, integer) IS
  'Rango [inicio, inicio + duración) de un turno (columna generada turno.rango y reglas de la agenda).';

-- ---------------------------------------------------------------------------------------------
-- Sedes del usuario del contexto
-- ---------------------------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------------------------
-- turno
-- ---------------------------------------------------------------------------------------------
CREATE TABLE app.turno (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES app.clinica (id),
  sede_id uuid NOT NULL,
  paciente_id uuid NOT NULL,
  profesional_id uuid NOT NULL,
  sillon_id uuid,
  tratamiento_id uuid,
  inicio timestamptz NOT NULL,
  duracion_min smallint NOT NULL,
  rango tstzrange NOT NULL GENERATED ALWAYS AS (app.rango_turno(inicio, duracion_min)) STORED,
  estado text NOT NULL DEFAULT 'agendada'
    CONSTRAINT turno_estado_check
    CHECK (estado IN ('agendada', 'confirmada', 'en sala', 'atendida', 'cancelada', 'ausente')),
  origen text NOT NULL DEFAULT 'recepcion'
    CONSTRAINT turno_origen_check CHECK (origen IN ('recepcion', 'online', 'whatsapp')),
  nota text CONSTRAINT turno_nota_check CHECK (btrim(nota) <> '' AND char_length(nota) <= 500),
  cancelado_por uuid REFERENCES app.usuario (id),
  cancelado_en timestamptz,
  motivo_cancelacion text CONSTRAINT turno_motivo_cancelacion_check
    CHECK (char_length(btrim(motivo_cancelacion)) BETWEEN 3 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.usuario (id),
  updated_at timestamptz,
  updated_by uuid REFERENCES app.usuario (id),
  CONSTRAINT turno_clinica_id_id_key UNIQUE (clinica_id, id),
  CONSTRAINT turno_duracion_check CHECK (duracion_min BETWEEN 15 AND 480 AND duracion_min % 15 = 0),
  CONSTRAINT turno_inicio_check
    CHECK (inicio = date_bin('15 minutes', inicio, TIMESTAMPTZ '2000-01-01 00:00:00+00')),
  CONSTRAINT turno_cancelacion_check CHECK (
    CASE WHEN estado = 'cancelada'
         THEN cancelado_en IS NOT NULL AND motivo_cancelacion IS NOT NULL
         ELSE cancelado_en IS NULL AND cancelado_por IS NULL AND motivo_cancelacion IS NULL
    END),
  CONSTRAINT turno_sede_fkey FOREIGN KEY (clinica_id, sede_id) REFERENCES app.sede (clinica_id, id),
  CONSTRAINT turno_paciente_fkey FOREIGN KEY (clinica_id, paciente_id)
    REFERENCES app.paciente (clinica_id, id),
  CONSTRAINT turno_profesional_fkey FOREIGN KEY (clinica_id, profesional_id)
    REFERENCES app.profesional (clinica_id, id),
  -- Sillón de esa misma sede (si sillon_id es NULL, no se controla).
  CONSTRAINT turno_sillon_fkey FOREIGN KEY (clinica_id, sede_id, sillon_id)
    REFERENCES app.sillon (clinica_id, sede_id, id),
  CONSTRAINT turno_tratamiento_fkey FOREIGN KEY (clinica_id, tratamiento_id)
    REFERENCES app.tratamiento (clinica_id, id),
  CONSTRAINT turno_profesional_superpuesto EXCLUDE USING gist (
    clinica_id WITH =,
    profesional_id WITH =,
    rango WITH &&
  ) WHERE (estado IN ('agendada', 'confirmada', 'en sala', 'atendida')),
  CONSTRAINT turno_sillon_superpuesto EXCLUDE USING gist (
    clinica_id WITH =,
    sillon_id WITH =,
    rango WITH &&
  ) WHERE (sillon_id IS NOT NULL AND estado IN ('agendada', 'confirmada', 'en sala', 'atendida'))
);
COMMENT ON TABLE app.turno IS
  'Turno de la agenda (módulo agenda). Sin superposición por profesional ni por sillón entre los activos (restricciones de exclusión). Nada se borra: se cancela. Se escribe solo con las funciones de 0032.';
COMMENT ON COLUMN app.turno.rango IS 'Generada: [inicio, inicio + duracion_min).';
COMMENT ON COLUMN app.turno.estado IS
  'agendada → confirmada → en sala → atendida; cancelada y ausente son finales y no ocupan lugar.';
COMMENT ON COLUMN app.turno.cancelado_por IS 'Quien canceló (NULL si fue el sistema).';

CREATE INDEX turno_sede_inicio_idx ON app.turno (clinica_id, sede_id, inicio);
CREATE INDEX turno_paciente_inicio_idx ON app.turno (clinica_id, paciente_id, inicio);
CREATE INDEX turno_profesional_inicio_idx ON app.turno (clinica_id, profesional_id, inicio);
CREATE INDEX turno_sillon_inicio_idx ON app.turno (clinica_id, sillon_id, inicio)
  WHERE sillon_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- turno_estado_log
-- ---------------------------------------------------------------------------------------------
CREATE TABLE app.turno_estado_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES app.clinica (id),
  turno_id uuid NOT NULL,
  estado_anterior text CONSTRAINT turno_estado_log_estado_anterior_check
    CHECK (estado_anterior IN ('agendada', 'confirmada', 'en sala', 'atendida', 'cancelada', 'ausente')),
  estado_nuevo text NOT NULL CONSTRAINT turno_estado_log_estado_nuevo_check
    CHECK (estado_nuevo IN ('agendada', 'confirmada', 'en sala', 'atendida', 'cancelada', 'ausente')),
  cambiado_por uuid REFERENCES app.usuario (id),
  cambiado_en timestamptz NOT NULL DEFAULT clock_timestamp(),
  motivo text CONSTRAINT turno_estado_log_motivo_check
    CHECK (btrim(motivo) <> '' AND char_length(motivo) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.usuario (id),
  updated_at timestamptz,
  updated_by uuid REFERENCES app.usuario (id),
  CONSTRAINT turno_estado_log_clinica_id_id_key UNIQUE (clinica_id, id),
  CONSTRAINT turno_estado_log_cambio_check CHECK (estado_anterior IS DISTINCT FROM estado_nuevo),
  CONSTRAINT turno_estado_log_turno_fkey FOREIGN KEY (clinica_id, turno_id)
    REFERENCES app.turno (clinica_id, id)
);
COMMENT ON TABLE app.turno_estado_log IS
  'Cambios de estado de cada turno (el alta con estado_anterior NULL): quién, cuándo y motivo. Lo escribe el trigger turno_registrar_estado. Inmutable.';
CREATE INDEX turno_estado_log_turno_idx ON app.turno_estado_log (clinica_id, turno_id, cambiado_en);

-- ---------------------------------------------------------------------------------------------
-- Defensas y registro de estados
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.proteger_turno() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.sesion_del_dueno() THEN
    RETURN NEW;
  END IF;
  IF OLD.estado IN ('cancelada', 'ausente') THEN
    RAISE EXCEPTION 'Un turno % ya no cambia: si hace falta, agendá uno nuevo.', OLD.estado
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'turno_estado_final';
  END IF;
  IF OLD.estado NOT IN ('agendada', 'confirmada')
     AND (NEW.inicio, NEW.duracion_min, NEW.sede_id, NEW.profesional_id, NEW.sillon_id)
         IS DISTINCT FROM (OLD.inicio, OLD.duracion_min, OLD.sede_id, OLD.profesional_id, OLD.sillon_id) THEN
    RAISE EXCEPTION 'Un turno en sala o atendido no se mueve.'
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'turno_no_editable';
  END IF;
  RETURN NEW;
END
$$;
COMMENT ON FUNCTION app.proteger_turno() IS
  'BEFORE UPDATE de turno: cancelado y ausente son finales (turno_estado_final); en sala y atendido no se mueven (turno_no_editable). Salvo una sesión del dueño de las tablas.';

-- AFTER INSERT OR UPDATE de turno: una fila de turno_estado_log por cada estado nuevo. El motivo
-- sale del ajuste local app.motivo_estado (lo fijan las funciones de 0032 antes del UPDATE).
CREATE OR REPLACE FUNCTION app.registrar_estado_turno() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_anterior text;
  v_motivo text := NULLIF(pg_catalog.btrim(
    COALESCE(pg_catalog.current_setting('app.motivo_estado', true), '')), '');
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.estado = NEW.estado THEN
      RETURN NULL;
    END IF;
    v_anterior := OLD.estado;
  END IF;
  INSERT INTO app.turno_estado_log (clinica_id, turno_id, estado_anterior, estado_nuevo,
                                    cambiado_por, cambiado_en, motivo)
  VALUES (NEW.clinica_id, NEW.id, v_anterior, NEW.estado, app.usuario_actual(),
          pg_catalog.clock_timestamp(), v_motivo);
  RETURN NULL;
END
$$;
COMMENT ON FUNCTION app.registrar_estado_turno() IS
  'AFTER INSERT OR UPDATE de turno: registra el estado nuevo en turno_estado_log (motivo desde app.motivo_estado).';

CREATE TRIGGER turno_auditoria_fila BEFORE INSERT OR UPDATE ON app.turno
  FOR EACH ROW EXECUTE FUNCTION app.fijar_auditoria_fila('paciente_id', 'origen');
CREATE TRIGGER turno_proteger BEFORE UPDATE ON app.turno
  FOR EACH ROW EXECUTE FUNCTION app.proteger_turno();
CREATE TRIGGER turno_auditar AFTER INSERT OR UPDATE OR DELETE ON app.turno
  FOR EACH ROW EXECUTE FUNCTION app.auditar('agenda');
CREATE TRIGGER turno_registrar_estado AFTER INSERT OR UPDATE ON app.turno
  FOR EACH ROW EXECUTE FUNCTION app.registrar_estado_turno();
CREATE TRIGGER turno_sin_borrado BEFORE DELETE OR TRUNCATE ON app.turno
  FOR EACH STATEMENT EXECUTE FUNCTION app.rechazar_borrado();

CREATE TRIGGER turno_estado_log_auditoria_fila BEFORE INSERT OR UPDATE ON app.turno_estado_log
  FOR EACH ROW EXECUTE FUNCTION app.fijar_auditoria_fila();
CREATE TRIGGER turno_estado_log_inmutable BEFORE UPDATE ON app.turno_estado_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.rechazar_modificacion();
CREATE TRIGGER turno_estado_log_sin_borrado BEFORE DELETE OR TRUNCATE ON app.turno_estado_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.rechazar_borrado();

-- ---------------------------------------------------------------------------------------------
-- RLS y permisos
-- ---------------------------------------------------------------------------------------------
ALTER TABLE app.turno ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.turno FORCE ROW LEVEL SECURITY;
ALTER TABLE app.turno_estado_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.turno_estado_log FORCE ROW LEVEL SECURITY;

CREATE POLICY turno_aislamiento ON app.turno
  USING (clinica_id = app.clinica_actual())
  WITH CHECK (clinica_id = app.clinica_actual());
CREATE POLICY turno_estado_log_aislamiento ON app.turno_estado_log
  USING (clinica_id = app.clinica_actual())
  WITH CHECK (clinica_id = app.clinica_actual());

-- La sede, también en la base: app_api solo ve los turnos de sus sedes (y su registro de estados).
-- Las funciones SECURITY DEFINER de 0032 no pasan por acá (corren como el dueño de las tablas).
CREATE POLICY turno_sede_permitida ON app.turno
  AS RESTRICTIVE
  FOR SELECT
  TO app_api
  USING (sede_id = ANY ((SELECT app.sedes_permitidas())::uuid[]));
CREATE POLICY turno_estado_log_sede_permitida ON app.turno_estado_log
  AS RESTRICTIVE
  FOR SELECT
  TO app_api
  USING (EXISTS (SELECT 1 FROM app.turno t
                 WHERE t.clinica_id = turno_estado_log.clinica_id AND t.id = turno_estado_log.turno_id));

GRANT SELECT ON app.turno TO app_api;
GRANT SELECT ON app.turno_estado_log TO app_api;
GRANT EXECUTE ON FUNCTION app.sedes_permitidas() TO app_api;
GRANT EXECUTE ON FUNCTION app.sede_permitida(uuid) TO app_api;

-- ---------------------------------------------------------------------------------------------
-- app.auditar(): igual que en 0021, más turno pasa a «cancelada» = anular
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.auditar() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_modulo text;
  v_ignorar text[] := ARRAY['updated_at', 'updated_by'];
  v_ocultar text[] := '{}'::text[];
  v_antes jsonb;
  v_despues jsonb;
  v_fila jsonb;
  v_accion text;
  v_usuario uuid := app.usuario_actual();
  v_nombre text;
  v_sede uuid;
  v_persona uuid;
  v_clinicas uuid[];
  v_clinica uuid;
  v_ctx_clinica text := pg_catalog.current_setting('app.clinica_id', true);
  v_ctx_usuario text := pg_catalog.current_setting('app.usuario_id', true);
  i integer;
BEGIN
  IF TG_NARGS < 1 OR TG_ARGV[0] IS NULL OR TG_ARGV[0] = '' THEN
    RAISE EXCEPTION 'El trigger de auditoría de %.% tiene que declarar su módulo: app.auditar(''<modulo>'', ...).',
      TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;
  v_modulo := TG_ARGV[0];
  FOR i IN 1 .. TG_NARGS - 1 LOOP
    IF pg_catalog.left(TG_ARGV[i], 1) = '-' THEN
      v_ocultar := v_ocultar || pg_catalog.substr(TG_ARGV[i], 2);
    ELSE
      v_ignorar := v_ignorar || TG_ARGV[i];
    END IF;
  END LOOP;

  IF TG_OP = 'INSERT' THEN
    v_accion := 'crear';
    v_despues := pg_catalog.to_jsonb(NEW);
    v_fila := v_despues;
  ELSIF TG_OP = 'UPDATE' THEN
    v_antes := pg_catalog.to_jsonb(OLD);
    v_despues := pg_catalog.to_jsonb(NEW);
    v_fila := v_despues;
    IF (v_antes - v_ignorar) = (v_despues - v_ignorar) THEN
      RETURN NULL;
    END IF;
    IF (v_antes ? 'deleted_at' AND v_antes ->> 'deleted_at' IS NULL
          AND v_despues ->> 'deleted_at' IS NOT NULL)
       OR (v_antes ? 'activo' AND (v_antes ->> 'activo')::boolean IS TRUE
          AND (v_despues ->> 'activo')::boolean IS FALSE)
       OR (v_antes ? 'activa' AND (v_antes ->> 'activa')::boolean IS TRUE
          AND (v_despues ->> 'activa')::boolean IS FALSE)
       OR (TG_TABLE_NAME = 'membresia' AND v_antes ->> 'estado' <> 'inactivo'
          AND v_despues ->> 'estado' = 'inactivo')
       OR (TG_TABLE_NAME = 'turno' AND v_antes ->> 'estado' <> 'cancelada'
          AND v_despues ->> 'estado' = 'cancelada') THEN
      v_accion := 'anular';
    ELSE
      v_accion := 'editar';
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    v_accion := 'anular';
    v_antes := pg_catalog.to_jsonb(OLD);
    v_fila := v_antes;
  ELSE
    RAISE EXCEPTION 'app.auditar() solo va en AFTER INSERT OR UPDATE OR DELETE FOR EACH ROW.';
  END IF;

  -- Módulo por fila: solo de una columna «modulo» generada (no la escribe el cliente).
  IF v_fila ? 'modulo' AND app.tiene_modulo_generado(TG_RELID) THEN
    v_modulo := v_fila ->> 'modulo';
  END IF;

  -- Sede del evento.
  IF TG_TABLE_NAME = 'sede' THEN
    v_sede := (v_fila ->> 'id')::uuid;
  ELSIF v_fila ? 'sede_id' THEN
    v_sede := (v_fila ->> 'sede_id')::uuid;
  END IF;

  -- Nombre del autor en este momento (la política de usuario deja ver la fila propia).
  IF v_usuario IS NOT NULL THEN
    SELECT u.nombre INTO v_nombre FROM app.usuario u WHERE u.id = v_usuario;
  END IF;

  -- Clínicas donde queda el evento.
  IF v_fila ? 'clinica_id' THEN
    v_clinicas := ARRAY[(v_fila ->> 'clinica_id')::uuid];
  ELSIF TG_TABLE_NAME = 'clinica' THEN
    v_clinicas := ARRAY[(v_fila ->> 'id')::uuid];
  ELSIF TG_TABLE_NAME = 'usuario' THEN
    -- Con la persona como usuario del contexto, RLS deja ver todas sus membresías.
    v_persona := (v_fila ->> 'id')::uuid;
    PERFORM pg_catalog.set_config('app.usuario_id', v_persona::text, true);
    SELECT pg_catalog.array_agg(DISTINCT m.clinica_id) INTO v_clinicas
    FROM app.membresia m
    WHERE m.usuario_id = v_persona AND m.estado = 'activo';
    PERFORM pg_catalog.set_config('app.usuario_id', COALESCE(v_ctx_usuario, ''), true);
    IF app.clinica_actual() IS NOT NULL
       AND NOT (app.clinica_actual() = ANY (COALESCE(v_clinicas, '{}'::uuid[]))) THEN
      v_clinicas := COALESCE(v_clinicas, '{}'::uuid[]) || app.clinica_actual();
    END IF;
  ELSE
    RAISE EXCEPTION 'app.auditar() no sabe en qué clínica registrar los cambios de %.%: no tiene clinica_id.',
      TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;

  IF v_clinicas IS NULL OR pg_catalog.cardinality(v_clinicas) = 0 THEN
    RAISE EXCEPTION 'Este cambio de % no quedaría registrado en ninguna clínica. Hacelo con la clínica en el contexto.',
      TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'auditoria_sin_clinica';
  END IF;

  -- Columnas que no se guardan (p. ej. el hash del token de una invitación).
  IF pg_catalog.cardinality(v_ocultar) > 0 THEN
    v_antes := v_antes - v_ocultar;
    v_despues := v_despues - v_ocultar;
  END IF;

  FOREACH v_clinica IN ARRAY v_clinicas LOOP
    IF v_clinica IS DISTINCT FROM app.clinica_actual() THEN
      PERFORM pg_catalog.set_config('app.clinica_id', v_clinica::text, true);
    END IF;
    INSERT INTO app.audit_log (clinica_id, usuario_id, usuario_nombre, entidad, entidad_id, accion,
                               modulo, sede_id, antes, despues, ip)
    VALUES (v_clinica, v_usuario, v_nombre, TG_TABLE_NAME, (v_fila ->> 'id')::uuid, v_accion,
            v_modulo, v_sede, v_antes, v_despues, app.ip_actual());
  END LOOP;
  IF pg_catalog.current_setting('app.clinica_id', true) IS DISTINCT FROM v_ctx_clinica THEN
    PERFORM pg_catalog.set_config('app.clinica_id', COALESCE(v_ctx_clinica, ''), true);
  END IF;
  RETURN NULL;
END
$$;
COMMENT ON FUNCTION app.auditar() IS
  'Trigger de auditoría: app.auditar(modulo, columnas a ignorar, -columnas a no guardar). activa true -> false (0021) y turno a cancelada (0031) también son anular.';

CALL app.asegurar_permisos();
