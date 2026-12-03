-- 0034_odontograma_funciones: lo que la API llama para el odontograma (Sprint 6). Contrato:
-- packages/shared/src/contrato/odontograma.ts. Tablas, invariantes y defensas en 0033.
--
-- Todas SECURITY DEFINER (search_path = pg_catalog, pg_temp): app_api solo LEE las tablas del
-- odontograma. Corren con RLS (FORCE: aislamiento por clínica y la política RESTRICTIVA de
-- ficha_clinica:ver, que mira al usuario del contexto también acá adentro) y lo primero que hacen es
-- exigir el permiso del actor. Solo una SESIÓN del dueño de las tablas (semilla, fábricas) saltea el
-- permiso (app.sesion_del_dueno(): nunca app_api, tampoco dentro de estas funciones). Los triggers
-- de 0033 vuelven a exigirlo en cada fila.
--
--   Escritura:
--   * app.aplicar_cambio_odontograma(paciente, fdi, cerrar uuid[], agregar jsonb, turno = NULL)
--     -> jsonb resultadoCambioOdontogramaSchema {fdi, hallazgos, abiertos}: los vigentes del diente
--     después del cambio y los ids abiertos, en el orden de `agregar`.
--     ficha_clinica:editar Y ficha_clinica:ver. Un toque, todo o nada:
--       1. valida el pedido sin tocar nada: fdi del catálogo, paciente de la clínica y activo,
--          turno de ese paciente, tamaños (cerrar hasta 20, agregar hasta 10, no los dos vacíos),
--          ids de cerrar sin repetir, y cada elemento de agregar (claves conocidas, tipos, cara y
--          clase solo para caries y siempre, clase de Black válida para ESE diente y esa cara con
--          app.motivo_clase_invalida, grado 1–3 solo para movilidad y siempre, estado null solo y
--          siempre para ausente, nota hasta 500, reabre: un hallazgo CERRADO de este paciente y
--          diente con el mismo tipo, cara, clase y grado), y que agregar no se contradiga a sí
--          mismo (dos caries en la misma cara, dos del mismo tipo, ausente con caries/extracción/
--          periodontal, extracción con caries);
--       2. BLOQUEA EL DIENTE del paciente (bloqueo consultivo de transacción por clínica + paciente +
--          fdi): dos cambios sobre el mismo diente se hacen de a uno; el segundo ve lo que dejó el
--          primero;
--       3. cada id de cerrar tiene que ser un hallazgo VIGENTE de ese paciente y ese diente (si no:
--          conflicto, column cerrar.<i>); los cierra (vigente_hasta = now());
--       4. lo que se agrega no puede chocar con los vigentes que quedan (misma caries en la cara,
--          mismo tipo, ausente contra caries/extracción/periodontal y al revés, extracción contra
--          caries y al revés): conflicto, column
--          agregar.<i>.cara o agregar.<i>.tipo. Las restricciones de 0033 son la última palabra: si
--          aun así saltan (p. ej. REPEATABLE READ), se devuelven como el mismo conflicto;
--       5. abre los nuevos (detectado_por = usuario del contexto, realizado_en/por si nacen
--          realizados; con reabre, DESHACER: reabre_id = el original, y se copian detectado_en/por
--          y, si nace realizado y el original lo estaba, realizado_en/por; la nota y el estado son
--          los del pedido) y devuelve los vigentes del diente y los ids abiertos.
--   * app.cambiar_estado_hallazgo(hallazgo, estado) -> jsonb hallazgoSchema. ficha_clinica:editar Y
--     ver. Solo un hallazgo vigente (si no, odontograma_conflicto, 40001, column estado, con
--     {pacienteId, fdi} en el detail: la API responde 409 con los vigentes del diente) y con estado (no «ausente»:
--     hallazgo_sin_estado, 22023, column estado). Pasar a realizado guarda quién y cuándo; volver a
--     por_realizar los limpia; el mismo estado no cambia nada. Toma el mismo bloqueo del diente.
--   * app.agregar_entrada_historial(paciente, fdi, fecha, diagnostico, tratamiento, nota,
--     profesional = NULL, turno = NULL) -> jsonb entradaHistorialDienteSchema.
--     ficha_clinica:crear Y ficha_clinica:ver. Textos sin espacios a los lados ('' = null); al
--     menos uno; fecha null = hoy en la zona de la clínica, nunca futura. Sin profesional: el
--     profesional activo del usuario del contexto, si lo tiene.
--   * app.anular_entrada_historial(entrada, motivo) -> jsonb entradaHistorialDienteSchema.
--     ficha_clinica:anular Y ficha_clinica:ver. Una sola vez, motivo de 3 a 300.
--   Lectura (ficha_clinica:ver):
--   * app.odontograma(paciente, ahora = now()) -> jsonb odontogramaSchema: hallazgos vigentes
--     (ordenados por fdi, tipo, cara), edad (años cumplidos a la fecha de «ahora» en la zona de la
--     clínica; null sin fecha de nacimiento) y dentición: sugerida «temporal» si es pediátrico
--     (menor que clinica.edad_pediatrica; si no, o sin fecha, «adulto»); mixta si es pediátrico y
--     tiene 6 años o más, o si hay hallazgos vigentes en las dos denticiones. Edad y pediátrico
--     salen de app.resumen_pacientes (el único lugar que los calcula).
--   * app.hallazgos_diente(paciente, fdi) -> jsonb hallazgosDienteSchema (el `actual` del 409).
--   * app.historial_de_diente(paciente, fdi) -> jsonb historialDienteSchema: de la más nueva a la
--     más vieja (fecha, registro), las anuladas también, con su anulación.
--   * app.diagnosticos_odontograma() -> jsonb diagnosticosSchema: los activos, por orden y texto.
--   Nombres de personas (detectadoPor, realizadoPor, registradaPor, anulacion.por): usuario.nombre;
--   profesional: profesional.nombre. Instantes en ISO UTC con milisegundos (app.iso_utc).
--
-- Errores: nombre en `constraint`, campo del contrato en `column` (campoDeError de @conecta/db).
-- Mensajes y `detail` sin datos del paciente ni textos clínicos (Postgres los escribe en su log).
--   42501 ficha_clinica_sin_permiso
--   P0002 paciente_no_encontrado (pacienteId); hallazgo_no_encontrado; historial_no_encontrado
--   22023 odontograma_fdi_invalido (fdi); odontograma_paciente_inactivo (pacienteId);
--         odontograma_turno_invalido (turnoId); odontograma_cambio_vacio (agregar);
--         odontograma_cambio_invalido (cerrar, agregar, cerrar.<i>: tamaño, formato, id repetido);
--         hallazgo_invalido (agregar.<i> o agregar.<i>.<clave desconocida>); hallazgo_tipo,
--         hallazgo_cara, hallazgo_clase_black, hallazgo_grado_movilidad, hallazgo_estado,
--         hallazgo_nota (agregar.<i>.<campo>); hallazgo_repetido (agregar.<i>.cara o .tipo: el
--         pedido repite una marca); hallazgo_ausente_incompatible (agregar.<i>.tipo: el pedido
--         marca ausente y caries/extracción/periodontal juntos); hallazgo_extraccion_incompatible
--         (agregar.<i>.tipo: extracción y caries juntas); hallazgo_reabre (agregar.<i>.reabre: no es
--         un hallazgo cerrado de este diente igual al que se agrega); hallazgo_estado (estado, en
--         cambiar_estado); hallazgo_sin_estado (estado); historial_vacio (diagnostico);
--         historial_diagnostico, historial_tratamiento, historial_nota (su campo);
--         historial_fecha_futura, historial_fecha_invalida (fecha); historial_profesional_invalido
--         (profesionalId); historial_turno_invalido (turnoId); historial_motivo (motivo)
--   40001 odontograma_conflicto: el cambio choca con lo guardado (otra persona cambió el diente en
--         el medio). column cerrar.<i> (ese hallazgo ya no está vigente o no es de este diente),
--         agregar.<i>.cara / agregar.<i>.tipo (choca con un vigente) o, en cambiar_estado_hallazgo,
--         estado (el hallazgo ya no está vigente). `detail`: JSON
--         {"restriccion":"odontograma_conflicto","pacienteId":…,"fdi":…}. La API responde 409 con
--         `actual` = app.hallazgos_diente(pacienteId, fdi), leído después de volver a un SAVEPOINT
--         (ver intentarCambioOdontograma en @conecta/db). Usar READ COMMITTED (el de la API): con
--         REPEATABLE READ, cerrar una fila que otra transacción cerró da 40001 sin nombre.
--   55000 historial_ya_anulado (y, desde los triggers, para escrituras directas: hallazgo_cerrado,
--         hallazgo_inmutable e historial_inmutable)

-- ---------------------------------------------------------------------------------------------
-- Ayudas (ninguna es de app_api)
-- ---------------------------------------------------------------------------------------------
-- Contexto y permisos ficha_clinica:<acciones> del actor (o sesión del dueño de las tablas).
CREATE OR REPLACE FUNCTION app.exigir_permiso_ficha(p_acciones text[]) RETURNS void
  LANGUAGE plpgsql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_accion text;
BEGIN
  IF app.clinica_actual() IS NULL THEN
    RAISE EXCEPTION 'Falta el contexto de clínica: la API tiene que fijarlo antes de usar la ficha clínica.'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'ficha_clinica_sin_permiso';
  END IF;
  IF app.sesion_del_dueno() THEN
    RETURN;
  END IF;
  FOREACH v_accion IN ARRAY p_acciones LOOP
    IF NOT app.tiene_permiso('ficha_clinica', v_accion) THEN
      RAISE EXCEPTION 'Tu rol no tiene el permiso que hace falta para esto (ficha_clinica:%).',
        pg_catalog.array_to_string(p_acciones, ' y ficha_clinica:')
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'ficha_clinica_sin_permiso';
    END IF;
  END LOOP;
END
$$;

-- El diente tiene que existir en el catálogo.
CREATE OR REPLACE FUNCTION app.exigir_fdi(p_fdi integer) RETURNS void
  LANGUAGE plpgsql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_fdi IS NULL OR NOT EXISTS (SELECT 1 FROM app.diente_catalogo d WHERE d.fdi = p_fdi) THEN
    RAISE EXCEPTION 'Ese número de diente (FDI) no existe.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'odontograma_fdi_invalido', COLUMN = 'fdi';
  END IF;
END
$$;

-- El paciente de la clínica (P0002 si no) y si está activo.
CREATE OR REPLACE FUNCTION app.paciente_de_ficha(p_paciente_id uuid) RETURNS boolean
  LANGUAGE plpgsql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_activo boolean;
BEGIN
  SELECT p.activo INTO v_activo FROM app.paciente p
  WHERE p.clinica_id = app.clinica_actual() AND p.id = p_paciente_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay ningún paciente con ese id en esta clínica.'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'paciente_no_encontrado', COLUMN = 'pacienteId';
  END IF;
  RETURN v_activo;
END
$$;

-- Bloqueo consultivo de transacción del diente de un paciente.
CREATE OR REPLACE FUNCTION app.bloquear_diente(p_paciente_id uuid, p_fdi integer) RETURNS void
  LANGUAGE sql
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'conecta:odontograma:' || app.clinica_actual()::text || ':' || p_paciente_id::text || ':'
      || p_fdi::text, 0))
$$;

-- Un hallazgo con la forma de hallazgoSchema.
CREATE OR REPLACE FUNCTION app.hallazgo_json(h app.hallazgo_dental) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'id', h.id,
    'fdi', h.fdi,
    'tipo', h.tipo,
    'cara', h.cara,
    'claseBlack', h.clase_black,
    'gradoMovilidad', h.grado_movilidad,
    'estado', h.estado,
    'nota', h.nota,
    'detectadoEn', app.iso_utc(h.detectado_en),
    'detectadoPor', (SELECT u.nombre FROM app.usuario u WHERE u.id = h.detectado_por),
    'realizadoEn', app.iso_utc(h.realizado_en),
    'realizadoPor', (SELECT u.nombre FROM app.usuario u WHERE u.id = h.realizado_por))
$$;

-- Los hallazgos vigentes de un paciente (o de un diente), en orden: fdi, tipo, cara O-M-D-V-L.
CREATE OR REPLACE FUNCTION app.hallazgos_vigentes_json(p_paciente_id uuid, p_fdi integer DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(app.hallazgo_json(h)
           ORDER BY h.fdi, h.tipo,
                    pg_catalog.array_position(ARRAY['O', 'M', 'D', 'V', 'L'], h.cara),
                    h.vigente_desde, h.id), '[]'::jsonb)
  FROM app.hallazgo_dental h
  WHERE h.clinica_id = app.clinica_actual() AND h.paciente_id = p_paciente_id
    AND h.vigente_hasta IS NULL AND (p_fdi IS NULL OR h.fdi = p_fdi)
$$;

-- Entradas del historial con la forma de entradaHistorialDienteSchema (una, o las de un diente).
CREATE OR REPLACE FUNCTION app.entradas_historial_json(
  p_paciente_id uuid, p_fdi integer, p_entrada_id uuid DEFAULT NULL
) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', e.id,
           'fdi', e.fdi,
           'fecha', e.fecha::text,
           'diagnostico', e.diagnostico,
           'tratamiento', e.tratamiento,
           'nota', e.nota,
           'profesional', CASE WHEN p.id IS NULL THEN NULL
                               ELSE pg_catalog.jsonb_build_object('id', p.id, 'nombre', p.nombre) END,
           'turnoId', e.turno_id,
           'registradaPor', (SELECT u.nombre FROM app.usuario u WHERE u.id = e.created_by),
           'registradaEn', app.iso_utc(e.created_at),
           'anulacion', CASE WHEN e.anulado_en IS NULL THEN NULL
                             ELSE pg_catalog.jsonb_build_object(
                                    'motivo', e.motivo_anulacion,
                                    'por', (SELECT u.nombre FROM app.usuario u WHERE u.id = e.anulado_por),
                                    'en', app.iso_utc(e.anulado_en)) END)
           ORDER BY e.fecha DESC, e.created_at DESC, e.id DESC), '[]'::jsonb)
  FROM app.historial_diente e
  LEFT JOIN app.profesional p ON p.clinica_id = e.clinica_id AND p.id = e.profesional_id
  WHERE e.clinica_id = app.clinica_actual()
    AND (p_entrada_id IS NULL OR e.id = p_entrada_id)
    AND (p_paciente_id IS NULL OR e.paciente_id = p_paciente_id)
    AND (p_fdi IS NULL OR e.fdi = p_fdi)
$$;

-- Lanza el conflicto del odontograma (40001) con ids en el detail. Siempre lanza.
CREATE OR REPLACE FUNCTION app.lanzar_conflicto_odontograma(
  p_paciente_id uuid, p_fdi integer, p_campo text, p_mensaje text
) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%', p_mensaje
    USING ERRCODE = 'serialization_failure', CONSTRAINT = 'odontograma_conflicto', COLUMN = p_campo,
          DETAIL = pg_catalog.jsonb_build_object('restriccion', 'odontograma_conflicto',
                                                 'pacienteId', p_paciente_id, 'fdi', p_fdi)::text;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- app.aplicar_cambio_odontograma
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.aplicar_cambio_odontograma(
  p_paciente_id uuid,
  p_fdi integer,
  p_cerrar uuid[],
  p_agregar jsonb,
  p_turno_id uuid DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_usuario uuid := app.usuario_actual();
  v_cerrar uuid[] := COALESCE(p_cerrar, '{}'::uuid[]);
  v_agregar jsonb := COALESCE(p_agregar, '[]'::jsonb);
  v_n integer;
  v_i integer;
  v_j integer;
  v_h jsonb;
  v_clave text;
  v_campo text;
  v_tipo text;
  v_cara text;
  v_clase text;
  v_grado integer;
  v_estado text;
  v_nota text;
  v_motivo text;
  v_tipos text[] := '{}'::text[];
  v_caras text[] := '{}'::text[];
  v_grados integer[] := '{}'::integer[];
  v_estados text[] := '{}'::text[];
  v_notas text[] := '{}'::text[];
  v_reabres uuid[] := '{}'::uuid[];
  v_reabre uuid;
  v_abiertos uuid[] := '{}'::uuid[];
  v_id uuid;
  v_fila app.hallazgo_dental%ROWTYPE;
  v_original app.hallazgo_dental%ROWTYPE;
  v_limpia CONSTANT text[] := ARRAY['caries', 'extraccion_indicada', 'periodontal'];
BEGIN
  PERFORM app.exigir_permiso_ficha(ARRAY['editar', 'ver']);
  PERFORM app.exigir_fdi(p_fdi);
  IF NOT app.paciente_de_ficha(p_paciente_id) THEN
    RAISE EXCEPTION 'El paciente está dado de baja: reactivalo antes de cambiar su odontograma.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'odontograma_paciente_inactivo',
            COLUMN = 'pacienteId';
  END IF;
  IF p_turno_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM app.turno t
       WHERE t.clinica_id = v_clinica AND t.id = p_turno_id AND t.paciente_id = p_paciente_id) THEN
    RAISE EXCEPTION 'Ese turno no es de este paciente.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'odontograma_turno_invalido',
            COLUMN = 'turnoId';
  END IF;

  -- 1. El pedido, sin tocar nada.
  IF pg_catalog.jsonb_typeof(v_agregar) <> 'array' THEN
    RAISE EXCEPTION 'Lo que se agrega tiene que ser una lista de hallazgos.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'odontograma_cambio_invalido',
            COLUMN = 'agregar';
  END IF;
  v_n := pg_catalog.jsonb_array_length(v_agregar);
  IF pg_catalog.cardinality(v_cerrar) = 0 AND v_n = 0 THEN
    RAISE EXCEPTION 'No hay nada para guardar.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'odontograma_cambio_vacio',
            COLUMN = 'agregar';
  END IF;
  IF pg_catalog.cardinality(v_cerrar) > 20 THEN
    RAISE EXCEPTION 'Un cambio quita hasta 20 hallazgos a la vez.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'odontograma_cambio_invalido',
            COLUMN = 'cerrar';
  END IF;
  IF v_n > 10 THEN
    RAISE EXCEPTION 'Un cambio agrega hasta 10 hallazgos a la vez.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'odontograma_cambio_invalido',
            COLUMN = 'agregar';
  END IF;
  FOR v_i IN 1 .. pg_catalog.cardinality(v_cerrar) LOOP
    IF v_cerrar[v_i] IS NULL OR v_cerrar[v_i] = ANY (v_cerrar[1 : v_i - 1]) THEN
      RAISE EXCEPTION 'Cada hallazgo se quita una sola vez.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'odontograma_cambio_invalido',
              COLUMN = 'cerrar.' || (v_i - 1);
    END IF;
  END LOOP;

  FOR v_i IN 0 .. v_n - 1 LOOP
    v_h := v_agregar -> v_i;
    v_campo := 'agregar.' || v_i;
    IF pg_catalog.jsonb_typeof(v_h) <> 'object' THEN
      RAISE EXCEPTION 'Cada hallazgo nuevo tiene que tener tipo y estado.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_invalido', COLUMN = v_campo;
    END IF;
    SELECT k INTO v_clave FROM pg_catalog.jsonb_object_keys(v_h) AS k
    WHERE k NOT IN ('tipo', 'cara', 'claseBlack', 'gradoMovilidad', 'estado', 'nota', 'reabre') LIMIT 1;
    IF v_clave IS NOT NULL THEN
      RAISE EXCEPTION 'Un hallazgo no lleva ese dato.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_invalido',
              COLUMN = v_campo || '.' || v_clave;
    END IF;

    -- Tipos de cada campo.
    IF pg_catalog.jsonb_typeof(v_h -> 'tipo') IS DISTINCT FROM 'string'
       OR NOT (v_h ->> 'tipo') = ANY (ARRAY['caries', 'extraccion_indicada', 'periodontal', 'corona',
               'implante', 'endodoncia', 'ausente', 'protesis', 'sellante', 'lesion_periapical',
               'fractura', 'reabsorcion', 'movilidad', 'fistula']) THEN
      RAISE EXCEPTION 'Elegí qué hallazgo marcar.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_tipo',
              COLUMN = v_campo || '.tipo';
    END IF;
    v_tipo := v_h ->> 'tipo';
    IF COALESCE(pg_catalog.jsonb_typeof(v_h -> 'cara'), 'null') NOT IN ('null', 'string')
       OR NOT COALESCE((v_h ->> 'cara') = ANY (ARRAY['O', 'M', 'D', 'V', 'L']), true) THEN
      RAISE EXCEPTION 'La cara es O, M, D, V o L.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_cara',
              COLUMN = v_campo || '.cara';
    END IF;
    v_cara := v_h ->> 'cara';
    IF COALESCE(pg_catalog.jsonb_typeof(v_h -> 'claseBlack'), 'null') NOT IN ('null', 'string')
       OR NOT COALESCE((v_h ->> 'claseBlack') = ANY (ARRAY['I', 'II', 'III', 'IV', 'V']), true) THEN
      RAISE EXCEPTION 'La clase de Black va de I a V.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_clase_black',
              COLUMN = v_campo || '.claseBlack';
    END IF;
    v_clase := v_h ->> 'claseBlack';
    IF COALESCE(pg_catalog.jsonb_typeof(v_h -> 'gradoMovilidad'), 'null') NOT IN ('null', 'number')
       OR NOT COALESCE((v_h ->> 'gradoMovilidad') IN ('1', '2', '3'), true) THEN
      RAISE EXCEPTION 'El grado de movilidad va de I a III.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_grado_movilidad',
              COLUMN = v_campo || '.gradoMovilidad';
    END IF;
    v_grado := (v_h ->> 'gradoMovilidad')::integer;
    IF COALESCE(pg_catalog.jsonb_typeof(v_h -> 'estado'), 'null') NOT IN ('null', 'string')
       OR NOT COALESCE((v_h ->> 'estado') = ANY (ARRAY['por_realizar', 'realizado']), true) THEN
      RAISE EXCEPTION 'Elegí «por realizar» o «realizado».'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_estado',
              COLUMN = v_campo || '.estado';
    END IF;
    v_estado := v_h ->> 'estado';
    IF COALESCE(pg_catalog.jsonb_typeof(v_h -> 'nota'), 'null') NOT IN ('null', 'string') THEN
      RAISE EXCEPTION 'La nota tiene que ser un texto.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_nota',
              COLUMN = v_campo || '.nota';
    END IF;
    v_nota := NULLIF(pg_catalog.btrim(v_h ->> 'nota'), '');
    IF pg_catalog.char_length(v_nota) > 500 THEN
      RAISE EXCEPTION 'La nota va hasta 500 letras.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_nota',
              COLUMN = v_campo || '.nota';
    END IF;

    IF COALESCE(pg_catalog.jsonb_typeof(v_h -> 'reabre'), 'null') NOT IN ('null', 'string')
       OR NOT COALESCE((v_h ->> 'reabre') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', true) THEN
      RAISE EXCEPTION 'Revisá qué hallazgo se vuelve a abrir.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_reabre',
              COLUMN = v_campo || '.reabre';
    END IF;
    v_reabre := (v_h ->> 'reabre')::uuid;

    -- Reglas por tipo.
    IF v_tipo = 'caries' THEN
      IF v_cara IS NULL THEN
        RAISE EXCEPTION 'La caries se marca en una cara del diente: elegí la cara.'
          USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_cara',
                COLUMN = v_campo || '.cara';
      END IF;
      IF v_clase IS NULL THEN
        RAISE EXCEPTION 'La caries lleva su clase de Black (I a V).'
          USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_clase_black',
                COLUMN = v_campo || '.claseBlack';
      END IF;
      v_motivo := app.motivo_clase_invalida(p_fdi, v_cara, v_clase);
      IF v_motivo IS NOT NULL THEN
        RAISE EXCEPTION '%', v_motivo
          USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_clase_black',
                COLUMN = v_campo || '.claseBlack';
      END IF;
    ELSE
      IF v_cara IS NOT NULL THEN
        RAISE EXCEPTION 'Solo la caries lleva cara: este hallazgo es del diente entero.'
          USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_cara',
                COLUMN = v_campo || '.cara';
      END IF;
      IF v_clase IS NOT NULL THEN
        RAISE EXCEPTION 'Solo la caries lleva clase de Black.'
          USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_clase_black',
                COLUMN = v_campo || '.claseBlack';
      END IF;
    END IF;
    IF (v_tipo = 'movilidad') <> (v_grado IS NOT NULL) THEN
      RAISE EXCEPTION '%', CASE WHEN v_tipo = 'movilidad'
                                THEN 'La movilidad lleva su grado (I a III).'
                                ELSE 'Solo la movilidad lleva grado.' END
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_grado_movilidad',
              COLUMN = v_campo || '.gradoMovilidad';
    END IF;
    IF (v_tipo = 'ausente') <> (v_estado IS NULL) THEN
      RAISE EXCEPTION '%', CASE WHEN v_tipo = 'ausente'
                                THEN 'El diente ausente no lleva estado de tratamiento.'
                                ELSE 'Elegí «por realizar» o «realizado».' END
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_estado',
              COLUMN = v_campo || '.estado';
    END IF;

    -- El pedido no se contradice a sí mismo.
    FOR v_j IN 1 .. pg_catalog.cardinality(v_tipos) LOOP
      IF v_tipos[v_j] = v_tipo AND (v_tipo <> 'caries' OR v_caras[v_j] = v_cara) THEN
        RAISE EXCEPTION 'El cambio marca dos veces lo mismo en el diente.'
          USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_repetido',
                COLUMN = v_campo || CASE WHEN v_tipo = 'caries' THEN '.cara' ELSE '.tipo' END;
      END IF;
      IF (v_tipo = 'ausente' AND v_tipos[v_j] = ANY (v_limpia))
         OR (v_tipos[v_j] = 'ausente' AND v_tipo = ANY (v_limpia)) THEN
        RAISE EXCEPTION 'Un diente ausente no tiene caries, extracción indicada ni problema periodontal.'
          USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_ausente_incompatible',
                COLUMN = v_campo || '.tipo';
      END IF;
      IF (v_tipo = 'extraccion_indicada' AND v_tipos[v_j] = 'caries')
         OR (v_tipos[v_j] = 'extraccion_indicada' AND v_tipo = 'caries') THEN
        RAISE EXCEPTION 'Un diente con extracción indicada no lleva caries: quitá las caries al indicar la extracción.'
          USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_extraccion_incompatible',
                COLUMN = v_campo || '.tipo';
      END IF;
    END LOOP;

    -- Deshacer: un hallazgo cerrado de este diente, igual al que se agrega (los cerrados no cambian).
    IF v_reabre IS NOT NULL THEN
      SELECT * INTO v_original FROM app.hallazgo_dental h
      WHERE h.clinica_id = v_clinica AND h.id = v_reabre;
      IF NOT FOUND OR v_original.vigente_hasta IS NULL
         OR (v_original.paciente_id, v_original.fdi, v_original.tipo, v_original.cara,
             v_original.clase_black, v_original.grado_movilidad::integer)
            IS DISTINCT FROM (p_paciente_id, p_fdi, v_tipo, v_cara, v_clase, v_grado) THEN
        RAISE EXCEPTION 'Solo se vuelve a abrir un hallazgo quitado de este diente, igual al que se quitó.'
          USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_reabre',
                COLUMN = v_campo || '.reabre';
      END IF;
    END IF;
    v_tipos := v_tipos || v_tipo;
    v_caras := v_caras || v_cara;
    v_grados := v_grados || v_grado;
    v_estados := v_estados || v_estado;
    v_notas := v_notas || v_nota;
    v_reabres := v_reabres || v_reabre;
  END LOOP;

  -- 2. El diente, de a un cambio por vez.
  PERFORM app.bloquear_diente(p_paciente_id, p_fdi);

  -- 3. Cerrar: cada uno, vigente y de este diente.
  FOR v_i IN 1 .. pg_catalog.cardinality(v_cerrar) LOOP
    SELECT * INTO v_fila FROM app.hallazgo_dental h
    WHERE h.clinica_id = v_clinica AND h.id = v_cerrar[v_i]
    FOR UPDATE;
    IF NOT FOUND OR v_fila.paciente_id <> p_paciente_id OR v_fila.fdi <> p_fdi THEN
      PERFORM app.lanzar_conflicto_odontograma(p_paciente_id, p_fdi, 'cerrar.' || (v_i - 1),
        pg_catalog.format('Ese hallazgo no está en el diente %s de este paciente: recargá el odontograma y volvé a marcar.', p_fdi));
    END IF;
    IF v_fila.vigente_hasta IS NOT NULL THEN
      PERFORM app.lanzar_conflicto_odontograma(p_paciente_id, p_fdi, 'cerrar.' || (v_i - 1),
        pg_catalog.format('Otra persona ya quitó esa marca del diente %s: revisá cómo quedó y volvé a marcar.', p_fdi));
    END IF;
  END LOOP;
  IF pg_catalog.cardinality(v_cerrar) > 0 THEN
    UPDATE app.hallazgo_dental h
    SET vigente_hasta = pg_catalog.now(), cerrado_por = v_usuario
    WHERE h.clinica_id = v_clinica AND h.id = ANY (v_cerrar);
  END IF;

  -- 4. Lo nuevo contra lo que queda vigente.
  FOR v_i IN 1 .. pg_catalog.cardinality(v_tipos) LOOP
    v_tipo := v_tipos[v_i];
    v_campo := 'agregar.' || (v_i - 1);
    IF EXISTS (SELECT 1 FROM app.hallazgo_dental h
               WHERE h.clinica_id = v_clinica AND h.paciente_id = p_paciente_id AND h.fdi = p_fdi
                 AND h.vigente_hasta IS NULL AND h.tipo = v_tipo
                 AND (v_tipo <> 'caries' OR h.cara = v_caras[v_i])) THEN
      PERFORM app.lanzar_conflicto_odontograma(p_paciente_id, p_fdi,
        v_campo || CASE WHEN v_tipo = 'caries' THEN '.cara' ELSE '.tipo' END,
        pg_catalog.format('El diente %s ya tiene esa marca (otra persona lo marcó en el medio): revisá cómo quedó.', p_fdi));
    END IF;
    IF v_tipo = 'ausente' AND EXISTS (
         SELECT 1 FROM app.hallazgo_dental h
         WHERE h.clinica_id = v_clinica AND h.paciente_id = p_paciente_id AND h.fdi = p_fdi
           AND h.vigente_hasta IS NULL AND h.tipo = ANY (v_limpia)) THEN
      PERFORM app.lanzar_conflicto_odontograma(p_paciente_id, p_fdi, v_campo || '.tipo',
        pg_catalog.format('El diente %s tiene caries, extracción indicada o problema periodontal: quitalos para marcarlo ausente.', p_fdi));
    END IF;
    IF v_tipo = ANY (v_limpia) AND EXISTS (
         SELECT 1 FROM app.hallazgo_dental h
         WHERE h.clinica_id = v_clinica AND h.paciente_id = p_paciente_id AND h.fdi = p_fdi
           AND h.vigente_hasta IS NULL AND h.tipo = 'ausente') THEN
      PERFORM app.lanzar_conflicto_odontograma(p_paciente_id, p_fdi, v_campo || '.tipo',
        pg_catalog.format('El diente %s está marcado como ausente: quitá esa marca primero.', p_fdi));
    END IF;
    IF v_tipo = 'extraccion_indicada' AND EXISTS (
         SELECT 1 FROM app.hallazgo_dental h
         WHERE h.clinica_id = v_clinica AND h.paciente_id = p_paciente_id AND h.fdi = p_fdi
           AND h.vigente_hasta IS NULL AND h.tipo = 'caries') THEN
      PERFORM app.lanzar_conflicto_odontograma(p_paciente_id, p_fdi, v_campo || '.tipo',
        pg_catalog.format('El diente %s tiene caries: quitalas para indicar la extracción.', p_fdi));
    END IF;
    IF v_tipo = 'caries' AND EXISTS (
         SELECT 1 FROM app.hallazgo_dental h
         WHERE h.clinica_id = v_clinica AND h.paciente_id = p_paciente_id AND h.fdi = p_fdi
           AND h.vigente_hasta IS NULL AND h.tipo = 'extraccion_indicada') THEN
      PERFORM app.lanzar_conflicto_odontograma(p_paciente_id, p_fdi, v_campo || '.tipo',
        pg_catalog.format('El diente %s tiene la extracción indicada: quitá esa marca primero.', p_fdi));
    END IF;
  END LOOP;

  -- 5. Abrir. Las restricciones de 0033 deciden si aun así algo choca.
  FOR v_i IN 1 .. pg_catalog.cardinality(v_tipos) LOOP
    v_original := NULL;
    IF v_reabres[v_i] IS NOT NULL THEN
      SELECT * INTO v_original FROM app.hallazgo_dental h
      WHERE h.clinica_id = v_clinica AND h.id = v_reabres[v_i];
    END IF;
    BEGIN
      INSERT INTO app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, cara, clase_black,
                                       grado_movilidad, estado, nota, turno_id, reabre_id,
                                       detectado_en, detectado_por, realizado_en, realizado_por)
      VALUES (v_clinica, p_paciente_id, p_fdi, v_tipos[v_i], v_caras[v_i],
              CASE WHEN v_tipos[v_i] = 'caries' THEN (v_agregar -> (v_i - 1)) ->> 'claseBlack' END,
              v_grados[v_i], v_estados[v_i], v_notas[v_i], p_turno_id, v_reabres[v_i],
              COALESCE(v_original.detectado_en, pg_catalog.now()),
              CASE WHEN v_reabres[v_i] IS NULL THEN v_usuario ELSE v_original.detectado_por END,
              CASE WHEN v_estados[v_i] = 'realizado'
                   THEN COALESCE(v_original.realizado_en, pg_catalog.now()) END,
              CASE WHEN v_estados[v_i] = 'realizado'
                   THEN CASE WHEN v_original.realizado_en IS NOT NULL THEN v_original.realizado_por
                             ELSE v_usuario END END)
      RETURNING id INTO v_id;
      v_abiertos := v_abiertos || v_id;
    EXCEPTION WHEN unique_violation OR exclusion_violation THEN
      PERFORM app.lanzar_conflicto_odontograma(p_paciente_id, p_fdi,
        'agregar.' || (v_i - 1) || CASE WHEN v_tipos[v_i] = 'caries' THEN '.cara' ELSE '.tipo' END,
        pg_catalog.format('Otra persona cambió el diente %s en el medio: revisá cómo quedó y volvé a marcar.', p_fdi));
    END;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object('fdi', p_fdi,
                                       'hallazgos', app.hallazgos_vigentes_json(p_paciente_id, p_fdi),
                                       'abiertos', pg_catalog.to_jsonb(v_abiertos));
END
$$;
COMMENT ON FUNCTION app.aplicar_cambio_odontograma(uuid, integer, uuid[], jsonb, uuid) IS
  'Un toque del odontograma, atómico: cierra los hallazgos vigentes de p_cerrar y abre los de p_agregar (reabre = deshacer) en un diente. ficha_clinica:editar y ver. Devuelve {fdi, hallazgos, abiertos}. Conflicto: 40001 odontograma_conflicto.';

-- ---------------------------------------------------------------------------------------------
-- app.cambiar_estado_hallazgo
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.cambiar_estado_hallazgo(p_hallazgo_id uuid, p_estado text) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_usuario uuid := app.usuario_actual();
  v_fila app.hallazgo_dental%ROWTYPE;
BEGIN
  PERFORM app.exigir_permiso_ficha(ARRAY['editar', 'ver']);
  IF p_estado IS NULL OR p_estado NOT IN ('por_realizar', 'realizado') THEN
    RAISE EXCEPTION 'Elegí «por realizar» o «realizado».'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_estado', COLUMN = 'estado';
  END IF;
  SELECT * INTO v_fila FROM app.hallazgo_dental h WHERE h.clinica_id = v_clinica AND h.id = p_hallazgo_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay ningún hallazgo con ese id en esta clínica.'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'hallazgo_no_encontrado';
  END IF;
  PERFORM app.bloquear_diente(v_fila.paciente_id, v_fila.fdi);
  SELECT * INTO v_fila FROM app.hallazgo_dental h
  WHERE h.clinica_id = v_clinica AND h.id = p_hallazgo_id FOR UPDATE;
  IF v_fila.vigente_hasta IS NOT NULL THEN
    PERFORM app.lanzar_conflicto_odontograma(v_fila.paciente_id, v_fila.fdi, 'estado',
      pg_catalog.format('Otra persona ya quitó esa marca del diente %s: revisá cómo quedó.', v_fila.fdi));
  END IF;
  IF v_fila.tipo = 'ausente' THEN
    RAISE EXCEPTION 'El diente ausente no lleva estado de tratamiento.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_sin_estado', COLUMN = 'estado';
  END IF;
  IF v_fila.estado IS DISTINCT FROM p_estado THEN
    UPDATE app.hallazgo_dental h
    SET estado = p_estado,
        realizado_en = CASE WHEN p_estado = 'realizado' THEN pg_catalog.now() END,
        realizado_por = CASE WHEN p_estado = 'realizado' THEN v_usuario END
    WHERE h.clinica_id = v_clinica AND h.id = p_hallazgo_id
    RETURNING * INTO v_fila;
  END IF;
  RETURN app.hallazgo_json(v_fila);
END
$$;
COMMENT ON FUNCTION app.cambiar_estado_hallazgo(uuid, text) IS
  'Estado de tratamiento de un hallazgo vigente (no ausente): por_realizar o realizado (guarda quién y cuándo). ficha_clinica:editar y ver. Devuelve el hallazgo.';

-- ---------------------------------------------------------------------------------------------
-- Historial del diente
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.agregar_entrada_historial(
  p_paciente_id uuid,
  p_fdi integer,
  p_fecha date,
  p_diagnostico text,
  p_tratamiento text,
  p_nota text,
  p_profesional_id uuid DEFAULT NULL,
  p_turno_id uuid DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_diagnostico text := NULLIF(pg_catalog.btrim(p_diagnostico), '');
  v_tratamiento text := NULLIF(pg_catalog.btrim(p_tratamiento), '');
  v_nota text := NULLIF(pg_catalog.btrim(p_nota), '');
  v_fecha date := COALESCE(p_fecha, app.hoy_clinica());
  v_profesional uuid := p_profesional_id;
  v_id uuid;
BEGIN
  PERFORM app.exigir_permiso_ficha(ARRAY['crear', 'ver']);
  PERFORM app.exigir_fdi(p_fdi);
  IF NOT app.paciente_de_ficha(p_paciente_id) THEN
    RAISE EXCEPTION 'El paciente está dado de baja: reactivalo antes de agregar al historial.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'odontograma_paciente_inactivo',
            COLUMN = 'pacienteId';
  END IF;
  IF v_diagnostico IS NULL AND v_tratamiento IS NULL AND v_nota IS NULL THEN
    RAISE EXCEPTION 'Escribí al menos el diagnóstico, el tratamiento o una nota.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'historial_vacio', COLUMN = 'diagnostico';
  END IF;
  IF pg_catalog.char_length(v_diagnostico) > 200 THEN
    RAISE EXCEPTION 'El diagnóstico va hasta 200 letras.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'historial_diagnostico',
            COLUMN = 'diagnostico';
  END IF;
  IF pg_catalog.char_length(v_tratamiento) > 200 THEN
    RAISE EXCEPTION 'El tratamiento va hasta 200 letras.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'historial_tratamiento',
            COLUMN = 'tratamiento';
  END IF;
  IF pg_catalog.char_length(v_nota) > 1000 THEN
    RAISE EXCEPTION 'La nota va hasta 1000 letras.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'historial_nota', COLUMN = 'nota';
  END IF;
  IF v_fecha > app.hoy_clinica() THEN
    RAISE EXCEPTION 'La fecha no puede ser futura: elegí hoy o un día anterior.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'historial_fecha_futura', COLUMN = 'fecha';
  END IF;
  IF v_fecha < DATE '1900-01-01' THEN
    RAISE EXCEPTION 'Revisá la fecha.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'historial_fecha_invalida',
            COLUMN = 'fecha';
  END IF;
  IF v_profesional IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM app.profesional p
                   WHERE p.clinica_id = v_clinica AND p.id = v_profesional AND p.activo) THEN
      RAISE EXCEPTION 'Elegí un profesional activo de la clínica.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'historial_profesional_invalido',
              COLUMN = 'profesionalId';
    END IF;
  ELSE
    SELECT p.id INTO v_profesional
    FROM app.profesional p
    JOIN app.membresia m ON m.clinica_id = p.clinica_id AND m.id = p.membresia_id
    WHERE p.clinica_id = v_clinica AND p.activo AND m.usuario_id = app.usuario_actual()
      AND m.estado = 'activo'
    LIMIT 1;
  END IF;
  IF p_turno_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM app.turno t
       WHERE t.clinica_id = v_clinica AND t.id = p_turno_id AND t.paciente_id = p_paciente_id) THEN
    RAISE EXCEPTION 'Ese turno no es de este paciente.'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'historial_turno_invalido',
            COLUMN = 'turnoId';
  END IF;

  INSERT INTO app.historial_diente (clinica_id, paciente_id, fdi, fecha, diagnostico, tratamiento,
                                    nota, profesional_id, turno_id)
  VALUES (v_clinica, p_paciente_id, p_fdi, v_fecha, v_diagnostico, v_tratamiento, v_nota,
          v_profesional, p_turno_id)
  RETURNING id INTO v_id;
  RETURN app.entradas_historial_json(NULL, NULL, v_id) -> 0;
END
$$;
COMMENT ON FUNCTION app.agregar_entrada_historial(uuid, integer, date, text, text, text, uuid, uuid) IS
  'Agrega una entrada al historial de un diente (al menos diagnóstico, tratamiento o nota; fecha no futura; profesional por defecto el del usuario). ficha_clinica:crear y ver. Devuelve la entrada.';

CREATE OR REPLACE FUNCTION app.anular_entrada_historial(p_entrada_id uuid, p_motivo text) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_motivo text := pg_catalog.btrim(p_motivo);
  v_anulado timestamptz;
BEGIN
  PERFORM app.exigir_permiso_ficha(ARRAY['anular', 'ver']);
  IF v_motivo IS NULL OR pg_catalog.char_length(v_motivo) NOT BETWEEN 3 AND 300 THEN
    RAISE EXCEPTION 'Contanos por qué se anula la entrada (de 3 a 300 letras).'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'historial_motivo', COLUMN = 'motivo';
  END IF;
  SELECT e.anulado_en INTO v_anulado FROM app.historial_diente e
  WHERE e.clinica_id = v_clinica AND e.id = p_entrada_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay ninguna entrada del historial con ese id en esta clínica.'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'historial_no_encontrado';
  END IF;
  IF v_anulado IS NOT NULL THEN
    RAISE EXCEPTION 'Esa entrada del historial ya está anulada.'
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'historial_ya_anulado';
  END IF;
  UPDATE app.historial_diente e
  SET anulado_en = pg_catalog.now(), anulado_por = app.usuario_actual(), motivo_anulacion = v_motivo
  WHERE e.clinica_id = v_clinica AND e.id = p_entrada_id;
  RETURN app.entradas_historial_json(NULL, NULL, p_entrada_id) -> 0;
END
$$;
COMMENT ON FUNCTION app.anular_entrada_historial(uuid, text) IS
  'Anula una entrada del historial del diente, una vez, con motivo de 3 a 300. ficha_clinica:anular y ver. Devuelve la entrada anulada.';

-- ---------------------------------------------------------------------------------------------
-- Lectura
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.odontograma(
  p_paciente_id uuid,
  p_ahora timestamptz DEFAULT pg_catalog.now()
) RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := app.clinica_actual();
  v_edad integer;
  v_pediatrico boolean;
  v_hallazgos jsonb;
  v_dos boolean;
BEGIN
  PERFORM app.exigir_permiso_ficha(ARRAY['ver']);
  PERFORM app.paciente_de_ficha(p_paciente_id);
  -- Edad y «pediátrico» del único lugar que los calcula (app.resumen_pacientes, 0025/0030).
  SELECT r.edad, r.pediatrico INTO v_edad, v_pediatrico
  FROM app.resumen_pacientes(p_ahora) r WHERE r.id = p_paciente_id;
  v_hallazgos := app.hallazgos_vigentes_json(p_paciente_id, NULL);
  SELECT pg_catalog.count(DISTINCT (h.fdi >= 50)) = 2 INTO v_dos
  FROM app.hallazgo_dental h
  WHERE h.clinica_id = v_clinica AND h.paciente_id = p_paciente_id AND h.vigente_hasta IS NULL;
  RETURN pg_catalog.jsonb_build_object(
    'pacienteId', p_paciente_id,
    'hallazgos', v_hallazgos,
    'denticion', pg_catalog.jsonb_build_object(
      'sugerida', CASE WHEN v_pediatrico THEN 'temporal' ELSE 'adulto' END,
      'mixta', COALESCE(v_edad >= 6 AND v_pediatrico, false) OR v_dos),
    'edad', v_edad);
END
$$;
COMMENT ON FUNCTION app.odontograma(uuid, timestamptz) IS
  'Odontograma del paciente (odontogramaSchema): hallazgos vigentes, edad y dentición sugerida (edad_pediatrica de la clínica) y mixta. ficha_clinica:ver.';

CREATE OR REPLACE FUNCTION app.hallazgos_diente(p_paciente_id uuid, p_fdi integer) RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.exigir_permiso_ficha(ARRAY['ver']);
  PERFORM app.exigir_fdi(p_fdi);
  PERFORM app.paciente_de_ficha(p_paciente_id);
  RETURN pg_catalog.jsonb_build_object('fdi', p_fdi,
                                       'hallazgos', app.hallazgos_vigentes_json(p_paciente_id, p_fdi));
END
$$;
COMMENT ON FUNCTION app.hallazgos_diente(uuid, integer) IS
  'Hallazgos vigentes de un diente (hallazgosDienteSchema): el `actual` del 409 de un cambio. ficha_clinica:ver.';

CREATE OR REPLACE FUNCTION app.historial_de_diente(p_paciente_id uuid, p_fdi integer) RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.exigir_permiso_ficha(ARRAY['ver']);
  PERFORM app.exigir_fdi(p_fdi);
  PERFORM app.paciente_de_ficha(p_paciente_id);
  RETURN pg_catalog.jsonb_build_object('fdi', p_fdi,
                                       'entradas', app.entradas_historial_json(p_paciente_id, p_fdi));
END
$$;
COMMENT ON FUNCTION app.historial_de_diente(uuid, integer) IS
  'Historial de un diente (historialDienteSchema), de la entrada más nueva a la más vieja, con las anuladas. ficha_clinica:ver.';

CREATE OR REPLACE FUNCTION app.diagnosticos_odontograma() RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.exigir_permiso_ficha(ARRAY['ver']);
  RETURN pg_catalog.jsonb_build_object('diagnosticos', COALESCE((
    SELECT pg_catalog.jsonb_agg(d.texto ORDER BY d.orden, d.texto, d.id)
    FROM app.diagnostico_catalogo d
    WHERE d.clinica_id = app.clinica_actual() AND d.activo), '[]'::jsonb));
END
$$;
COMMENT ON FUNCTION app.diagnosticos_odontograma() IS
  'Diagnósticos sugeridos para el historial (diagnosticosSchema), los activos de la clínica. ficha_clinica:ver.';

-- ---------------------------------------------------------------------------------------------
-- Permisos: solo las funciones que llama la API
-- ---------------------------------------------------------------------------------------------
GRANT EXECUTE ON FUNCTION app.aplicar_cambio_odontograma(uuid, integer, uuid[], jsonb, uuid) TO app_api;
GRANT EXECUTE ON FUNCTION app.cambiar_estado_hallazgo(uuid, text) TO app_api;
GRANT EXECUTE ON FUNCTION app.agregar_entrada_historial(uuid, integer, date, text, text, text, uuid, uuid) TO app_api;
GRANT EXECUTE ON FUNCTION app.anular_entrada_historial(uuid, text) TO app_api;
GRANT EXECUTE ON FUNCTION app.odontograma(uuid, timestamptz) TO app_api;
GRANT EXECUTE ON FUNCTION app.hallazgos_diente(uuid, integer) TO app_api;
GRANT EXECUTE ON FUNCTION app.historial_de_diente(uuid, integer) TO app_api;
GRANT EXECUTE ON FUNCTION app.diagnosticos_odontograma() TO app_api;

CALL app.asegurar_permisos();
