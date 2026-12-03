-- 0033_odontograma: tablas del odontograma (Sprint 6, módulo ficha_clinica). Contrato:
-- packages/shared/src/contrato/odontograma.ts; reglas fijas: packages/shared/src/odontograma.ts.
-- Las funciones que escriben y leen están en 0034; acá van las tablas y lo que vale para cualquier
-- escritura, venga de donde venga.
--
--   * diente_catalogo: las 52 piezas FDI (32 adultas 11–48, 20 temporales 51–85) con dentición,
--     tipo (incisivo / canino / premolar / molar) y anterior (incisivo o canino). GLOBAL, SIN
--     clinica_id, a propósito: es la anatomía de la boca, no un dato de ninguna clínica (doc 12: «fija,
--     no depende de la clínica»), y es igual para todas; copiarla por clínica solo abriría la puerta a
--     que una clínica tenga dientes distintos. No hay nada que aislar: no tiene ningún dato de
--     pacientes ni de clínicas. Se carga en esta migración y NO CAMBIA NUNCA: RLS forzado con una sola
--     política de SELECT (con clínica en el contexto, o una sesión del dueño de las tablas), ninguna
--     de INSERT/UPDATE/DELETE (ni el dueño puede escribir: FORCE), y además triggers que rechazan
--     UPDATE (app.rechazar_modificacion), DELETE y TRUNCATE para todos. No lleva app.auditar(): no
--     cambia y no tiene clínica donde registrar un evento (meta-pruebas: SIN_AUDITAR). Las FK desde
--     las tablas de negocio (fdi) no necesitan clinica_id: el catálogo no es de nadie.
--     El tipo de cada pieza sale de app.tipo_diente(fdi), y la coherencia de cada fila la fija
--     diente_catalogo_coherente: la base no puede tener un diente distinto del que calcula la regla.
--   * app.tipo_diente(fdi) y app.motivo_clase_invalida(fdi, cara, clase): las reglas de
--     tipoDiente() y motivoClaseInvalida() de @conecta/shared, en SQL, con los MISMOS mensajes
--     (una prueba recorre los 52 fdi × 5 caras × 5 clases y compara). IMMUTABLE y sin leer tablas:
--     se usan en CHECK. NULL = combinación válida.
--   * hallazgo_dental (ficha_clinica): una fila por hallazgo EN EL TIEMPO. vigente_hasta NULL =
--     vigente. Quitar una marca la CIERRA (vigente_hasta, cerrado_por); nada se borra. Campos:
--     paciente, fdi (FK al catálogo), tipo (los 14 de TIPOS_HALLAZGO), cara y clase_black (solo
--     caries, y siempre), grado_movilidad (solo movilidad, 1 a 3, y siempre), estado (por_realizar /
--     realizado; NULL solo y siempre para «ausente»), nota (hasta 500), detectado_en/por,
--     realizado_en/por (si y solo si está realizado), turno_id (opcional; FK compuesta
--     (clinica_id, turno_id, paciente_id) -> turno: un turno de ESTE paciente), vigente_desde,
--     vigente_hasta, cerrado_por, presupuesto_item_id (opcional, sin FK hasta el Sprint 8),
--     reabre_id (opcional: al DESHACER, el hallazgo cerrado que esta fila vuelve a abrir; FK
--     compuesta a la misma tabla; queda en la auditoría de la fila: así se distingue una
--     restauración de un hallazgo nuevo).
--     INVARIANTES EN LA BASE, también con dos sesiones a la vez:
--       - CHECK hallazgo_dental_caries_campos, _movilidad_grado, _estado_ausente, _realizado,
--         _vigencia, _cierre y hallazgo_dental_clase_valida (app.motivo_clase_invalida IS NULL).
--       - índices únicos parciales sobre los VIGENTES: hallazgo_dental_caries_vigente_key (una
--         caries vigente por paciente, diente y cara) y hallazgo_dental_tipo_vigente_key (un
--         hallazgo vigente de cada otro tipo por paciente y diente). 23505 con ese nombre.
--       - «ausente» excluye caries, extracción indicada y periodontal vigentes en el mismo diente:
--         restricción de EXCLUSIÓN hallazgo_dental_ausente_excluye (btree_gist, instalada en 0011)
--         sobre (clinica, paciente, fdi =, (tipo = 'ausente')::int <>) entre las filas vigentes de
--         esos cuatro tipos. Se eligió exclusión y no un trigger porque Postgres la hace cumplir
--         como a un índice único: la segunda transacción ESPERA a la primera y falla con 23P01 si
--         la otra confirmó, sin depender de que todos los caminos tomen un bloqueo. Además, las
--         funciones de 0034 toman un bloqueo consultivo por diente (paciente + fdi) para dar el
--         error tipado de conflicto antes de llegar a la restricción.
--       - «extracción indicada» excluye caries vigentes en el mismo diente: otra exclusión,
--         hallazgo_dental_extraccion_excluye, igual que la anterior entre extracción y caries
--         (el grafo de incompatibilidades no entra en una sola: caries y periodontal conviven,
--         extracción y periodontal también).
--     app.proteger_hallazgo (BEFORE INSERT OR UPDATE, por fila):
--       - permiso: ficha_clinica:editar Y ficha_clinica:ver del usuario del contexto
--         (ficha_clinica_sin_permiso, 42501), también dentro de una función SECURITY DEFINER; solo
--         una SESIÓN del dueño de las tablas (semilla, fábricas, correcciones) lo saltea.
--       - al insertar (salvo la sesión del dueño): detectado_en = vigente_desde = now(),
--         detectado_por = usuario del contexto, nace vigente; realizado_en/por = now()/usuario si
--         nace realizado. La sesión del dueño puede cargar historia (fechas pasadas, filas ya
--         cerradas).
--       - con reabre_id, PARA TODOS: tiene que ser un hallazgo CERRADO del mismo paciente y diente,
--         con el mismo tipo, cara, clase y grado (hallazgo_reabre, 22023, COLUMN reabre); salvo la
--         sesión del dueño, la fila nueva copia detectado_en/por del original y, si nace realizada
--         y el original lo estaba, también realizado_en/por (si no, now()/usuario).
--       - al actualizar, PARA TODOS (dueño incluido): una fila cerrada no cambia más
--         (hallazgo_cerrado, 55000: no se reabre ni se edita); de una vigente solo cambian estado,
--         realizado_en/por, vigente_hasta (cerrarla), cerrado_por y presupuesto_item_id
--         (hallazgo_inmutable, 55000). Salvo la sesión del dueño, cerrar fija vigente_hasta =
--         now() (o vigente_desde si fuera posterior) y cerrado_por = usuario; pasar a realizado fija
--         realizado_en/por, y volver a por_realizar los limpia.
--   * historial_diente (ficha_clinica, SOLO AGREGAR, inmutable): fecha clínica, diagnóstico (hasta
--     200), tratamiento (hasta 200), nota (hasta 1000), al menos uno (historial_diente_contenido);
--     profesional (FK compuesta, opcional), turno (opcional, de ESTE paciente: FK (clinica_id,
--     turno_id, paciente_id) -> turno), anulación (anulado_en, anulado_por, motivo_anulacion de 3 a
--     300). app.proteger_historial_diente (BEFORE INSERT OR UPDATE, por fila): fecha no futura en la
--     zona de la clínica (historial_fecha_futura, 22023, COLUMN fecha) para todos; permiso
--     ficha_clinica:crear y ver para agregar, ficha_clinica:anular y ver para anular (salvo la sesión
--     del dueño); PARA TODOS, dueño incluido: lo único que cambia es la anulación, una sola vez
--     (historial_ya_anulado, historial_inmutable, 55000). DELETE y TRUNCATE rechazados para todos.
--   * diagnostico_catalogo (configuracion): sugerencias del historial por clínica (texto, orden,
--     activo), sembradas con los 12 diagnósticos de la maqueta por app.sembrar_diagnosticos, en
--     alta_clinica (desde esta migración) y para las clínicas que ya existen.
--   * Lectura: hallazgo_dental e historial_diente son ficha clínica: políticas RESTRICTIVAS de
--     SELECT (como 0023/0029): solo existen para quien tiene ficha_clinica:ver (o una sesión del
--     dueño), por cualquier camino (SELECT directo, joins, funciones, y su auditoría por
--     audit_log_modulo). app_api solo tiene SELECT en las cuatro tablas: escribe con las funciones
--     de 0034.
--   * Auditoría: hallazgo_dental e historial_diente con app.auditar('ficha_clinica') (alta = crear;
--     cierre y cambio de estado = editar); diagnostico_catalogo con app.auditar('configuracion').
--     app.auditar() se reemplaza (igual que en 0031) para que una columna anulado_en que pasa de
--     NULL a un valor (anular una entrada del historial) quede como «anular».
--   * turno: UNIQUE (clinica_id, id, paciente_id) para las FK «turno de este paciente».

-- ---------------------------------------------------------------------------------------------
-- Reglas fijas (espejo de packages/shared/src/odontograma.ts)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.tipo_diente(p_fdi integer) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN CASE
    WHEN p_fdi / 10 BETWEEN 1 AND 4 AND p_fdi % 10 BETWEEN 1 AND 8 THEN
      CASE WHEN p_fdi % 10 <= 2 THEN 'incisivo'
           WHEN p_fdi % 10 = 3 THEN 'canino'
           WHEN p_fdi % 10 <= 5 THEN 'premolar'
           ELSE 'molar' END
    WHEN p_fdi / 10 BETWEEN 5 AND 8 AND p_fdi % 10 BETWEEN 1 AND 5 THEN
      CASE WHEN p_fdi % 10 <= 2 THEN 'incisivo'
           WHEN p_fdi % 10 = 3 THEN 'canino'
           ELSE 'molar' END
  END;
COMMENT ON FUNCTION app.tipo_diente(integer) IS
  'Tipo de diente de un FDI (incisivo, canino, premolar, molar) o NULL si el FDI no existe. Igual que tipoDiente() de @conecta/shared.';

CREATE OR REPLACE FUNCTION app.motivo_clase_invalida(p_fdi integer, p_cara text, p_clase text)
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN CASE
    WHEN app.tipo_diente(p_fdi) IS NULL THEN 'El número de diente (FDI) no existe.'
    WHEN p_cara IS NULL OR p_cara NOT IN ('O', 'M', 'D', 'V', 'L') THEN
      'Elegí la cara del diente (O, M, D, V o L).'
    WHEN p_clase = 'I' THEN
      CASE WHEN app.tipo_diente(p_fdi) IN ('incisivo', 'canino') THEN
             CASE WHEN p_cara = 'L' THEN NULL
                  ELSE 'En incisivos y caninos la clase I va en la cara lingual o palatina.' END
           WHEN p_cara = 'O' THEN NULL
           WHEN p_cara IN ('V', 'L') AND app.tipo_diente(p_fdi) = 'molar' THEN NULL
           ELSE 'La clase I va en la cara oclusal (o en las fosas vestibulares y linguales de los molares).'
      END
    WHEN p_clase = 'II' THEN
      CASE WHEN app.tipo_diente(p_fdi) IN ('incisivo', 'canino') THEN
             'La clase II es para premolares y molares.'
           WHEN p_cara IN ('M', 'D') THEN NULL
           ELSE 'La clase II va en una cara proximal (mesial o distal).'
      END
    WHEN p_clase IN ('III', 'IV') THEN
      CASE WHEN app.tipo_diente(p_fdi) NOT IN ('incisivo', 'canino') THEN
             'La clase ' || p_clase || ' es para incisivos y caninos.'
           WHEN p_cara IN ('M', 'D') THEN NULL
           ELSE 'La clase ' || p_clase || ' va en una cara proximal (mesial o distal).'
      END
    WHEN p_clase = 'V' THEN
      CASE WHEN p_cara IN ('V', 'L') THEN NULL
           ELSE 'La clase V va en una cara libre (vestibular o lingual/palatina).' END
    ELSE 'Elegí una clase de Black de I a V.'
  END;
COMMENT ON FUNCTION app.motivo_clase_invalida(integer, text, text) IS
  'Por qué esa clase de Black no va en esa cara de ese diente (mismo texto que motivoClaseInvalida() de @conecta/shared), o NULL si es válida.';

-- ---------------------------------------------------------------------------------------------
-- diente_catalogo (global, fijo)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE app.diente_catalogo (
  fdi smallint PRIMARY KEY,
  denticion text NOT NULL
    CONSTRAINT diente_catalogo_denticion_check CHECK (denticion IN ('adulto', 'temporal')),
  tipo text NOT NULL
    CONSTRAINT diente_catalogo_tipo_check CHECK (tipo IN ('incisivo', 'canino', 'premolar', 'molar')),
  anterior boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.usuario (id),
  updated_at timestamptz,
  updated_by uuid REFERENCES app.usuario (id),
  CONSTRAINT diente_catalogo_coherente CHECK (
    tipo = app.tipo_diente(fdi)
    AND denticion = CASE WHEN fdi >= 50 THEN 'temporal' ELSE 'adulto' END
    AND anterior = (tipo IN ('incisivo', 'canino')))
);
COMMENT ON TABLE app.diente_catalogo IS
  'Las 52 piezas FDI (adulto 11–48, temporal 51–85). Global y fijo: sin clinica_id (es anatomía, no un dato de una clínica) y sin escrituras (RLS sin políticas de escritura, triggers para todos).';
COMMENT ON COLUMN app.diente_catalogo.anterior IS 'Incisivo o canino.';

INSERT INTO app.diente_catalogo (fdi, denticion, tipo, anterior)
SELECT q * 10 + p, CASE WHEN q >= 5 THEN 'temporal' ELSE 'adulto' END,
       app.tipo_diente(q * 10 + p), app.tipo_diente(q * 10 + p) IN ('incisivo', 'canino')
FROM generate_series(1, 8) AS q
CROSS JOIN generate_series(1, 8) AS p
WHERE app.tipo_diente(q * 10 + p) IS NOT NULL
ORDER BY 1;

CREATE TRIGGER diente_catalogo_auditoria_fila BEFORE INSERT OR UPDATE ON app.diente_catalogo
  FOR EACH ROW EXECUTE FUNCTION app.fijar_auditoria_fila();
CREATE TRIGGER diente_catalogo_inmutable BEFORE UPDATE ON app.diente_catalogo
  FOR EACH STATEMENT EXECUTE FUNCTION app.rechazar_modificacion();
CREATE TRIGGER diente_catalogo_sin_borrado BEFORE DELETE OR TRUNCATE ON app.diente_catalogo
  FOR EACH STATEMENT EXECUTE FUNCTION app.rechazar_borrado();

ALTER TABLE app.diente_catalogo ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.diente_catalogo FORCE ROW LEVEL SECURITY;
-- Solo lectura: con una clínica en el contexto (cualquier pedido de la API) o una sesión del dueño.
CREATE POLICY diente_catalogo_lectura ON app.diente_catalogo
  FOR SELECT
  USING (app.clinica_actual() IS NOT NULL OR (SELECT app.sesion_del_dueno()));
GRANT SELECT ON app.diente_catalogo TO app_api;

-- ---------------------------------------------------------------------------------------------
-- turno: para las FK «un turno de este paciente»
-- ---------------------------------------------------------------------------------------------
ALTER TABLE app.turno ADD CONSTRAINT turno_clinica_id_id_paciente_key UNIQUE (clinica_id, id, paciente_id);

-- ---------------------------------------------------------------------------------------------
-- hallazgo_dental
-- ---------------------------------------------------------------------------------------------
CREATE TABLE app.hallazgo_dental (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES app.clinica (id),
  paciente_id uuid NOT NULL,
  fdi smallint NOT NULL CONSTRAINT hallazgo_dental_fdi_fkey REFERENCES app.diente_catalogo (fdi),
  tipo text NOT NULL CONSTRAINT hallazgo_dental_tipo_check CHECK (tipo IN (
    'caries', 'extraccion_indicada', 'periodontal', 'corona', 'implante', 'endodoncia', 'ausente',
    'protesis', 'sellante', 'lesion_periapical', 'fractura', 'reabsorcion', 'movilidad', 'fistula')),
  cara text CONSTRAINT hallazgo_dental_cara_check CHECK (cara IN ('O', 'M', 'D', 'V', 'L')),
  clase_black text
    CONSTRAINT hallazgo_dental_clase_black_check CHECK (clase_black IN ('I', 'II', 'III', 'IV', 'V')),
  grado_movilidad smallint
    CONSTRAINT hallazgo_dental_grado_movilidad_check CHECK (grado_movilidad BETWEEN 1 AND 3),
  estado text
    CONSTRAINT hallazgo_dental_estado_check CHECK (estado IN ('por_realizar', 'realizado')),
  nota text CONSTRAINT hallazgo_dental_nota_check
    CHECK (nota = btrim(nota) AND nota <> '' AND char_length(nota) <= 500),
  detectado_en timestamptz NOT NULL DEFAULT now(),
  detectado_por uuid REFERENCES app.usuario (id),
  realizado_en timestamptz,
  realizado_por uuid REFERENCES app.usuario (id),
  turno_id uuid,
  vigente_desde timestamptz NOT NULL DEFAULT now(),
  vigente_hasta timestamptz,
  cerrado_por uuid REFERENCES app.usuario (id),
  presupuesto_item_id uuid,
  reabre_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.usuario (id),
  updated_at timestamptz,
  updated_by uuid REFERENCES app.usuario (id),
  CONSTRAINT hallazgo_dental_clinica_id_id_key UNIQUE (clinica_id, id),
  CONSTRAINT hallazgo_dental_paciente_fkey FOREIGN KEY (clinica_id, paciente_id)
    REFERENCES app.paciente (clinica_id, id),
  CONSTRAINT hallazgo_dental_turno_fkey FOREIGN KEY (clinica_id, turno_id, paciente_id)
    REFERENCES app.turno (clinica_id, id, paciente_id),
  CONSTRAINT hallazgo_dental_reabre_fkey FOREIGN KEY (clinica_id, reabre_id)
    REFERENCES app.hallazgo_dental (clinica_id, id),
  CONSTRAINT hallazgo_dental_caries_campos CHECK (
    (tipo = 'caries') = (cara IS NOT NULL) AND (tipo = 'caries') = (clase_black IS NOT NULL)),
  CONSTRAINT hallazgo_dental_clase_valida CHECK (
    tipo <> 'caries' OR app.motivo_clase_invalida(fdi, cara, clase_black) IS NULL),
  CONSTRAINT hallazgo_dental_movilidad_grado CHECK ((tipo = 'movilidad') = (grado_movilidad IS NOT NULL)),
  CONSTRAINT hallazgo_dental_estado_ausente CHECK ((tipo = 'ausente') = (estado IS NULL)),
  CONSTRAINT hallazgo_dental_realizado CHECK (
    COALESCE(estado = 'realizado', false) = (realizado_en IS NOT NULL)
    AND (realizado_por IS NULL OR realizado_en IS NOT NULL)),
  CONSTRAINT hallazgo_dental_vigencia CHECK (vigente_hasta IS NULL OR vigente_hasta >= vigente_desde),
  CONSTRAINT hallazgo_dental_cierre CHECK (cerrado_por IS NULL OR vigente_hasta IS NOT NULL),
  -- «Ausente» no convive con caries, extracción indicada ni periodontal vigentes en el mismo diente.
  CONSTRAINT hallazgo_dental_ausente_excluye EXCLUDE USING gist (
    clinica_id WITH =,
    paciente_id WITH =,
    fdi WITH =,
    ((tipo = 'ausente')::integer) WITH <>
  ) WHERE (vigente_hasta IS NULL AND tipo IN ('ausente', 'caries', 'extraccion_indicada', 'periodontal')),
  -- «Extracción indicada» no convive con caries vigentes en el mismo diente.
  CONSTRAINT hallazgo_dental_extraccion_excluye EXCLUDE USING gist (
    clinica_id WITH =,
    paciente_id WITH =,
    fdi WITH =,
    ((tipo = 'extraccion_indicada')::integer) WITH <>
  ) WHERE (vigente_hasta IS NULL AND tipo IN ('extraccion_indicada', 'caries'))
);
COMMENT ON TABLE app.hallazgo_dental IS
  'Hallazgos del odontograma (ficha_clinica), una fila por hallazgo en el tiempo: vigente_hasta NULL = vigente; quitar una marca la cierra. Nada se borra; una fila cerrada no cambia. Solo con ficha_clinica:ver (RLS). Se escribe con las funciones de 0034.';
COMMENT ON COLUMN app.hallazgo_dental.cara IS 'Solo caries: O, M, D, V o L.';
COMMENT ON COLUMN app.hallazgo_dental.estado IS 'por_realizar o realizado; NULL solo para «ausente».';
COMMENT ON COLUMN app.hallazgo_dental.vigente_hasta IS 'NULL = vigente. Se fija al quitar la marca (cerrar).';
COMMENT ON COLUMN app.hallazgo_dental.presupuesto_item_id IS 'Ítem del presupuesto (Sprint 8). Sin FK todavía.';
COMMENT ON COLUMN app.hallazgo_dental.reabre_id IS 'Deshacer: el hallazgo cerrado que esta fila vuelve a abrir (copia quién y cuándo lo detectó y lo realizó). NULL = hallazgo nuevo.';

-- Una caries vigente por cara; un hallazgo vigente de cada otro tipo por diente.
CREATE UNIQUE INDEX hallazgo_dental_caries_vigente_key
  ON app.hallazgo_dental (clinica_id, paciente_id, fdi, cara)
  WHERE vigente_hasta IS NULL AND tipo = 'caries';
CREATE UNIQUE INDEX hallazgo_dental_tipo_vigente_key
  ON app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo)
  WHERE vigente_hasta IS NULL AND tipo <> 'caries';
-- El odontograma de hoy (los vigentes) y la historia de un diente (Sprint 7).
CREATE INDEX hallazgo_dental_vigentes_idx ON app.hallazgo_dental (clinica_id, paciente_id, fdi)
  WHERE vigente_hasta IS NULL;
CREATE INDEX hallazgo_dental_paciente_idx
  ON app.hallazgo_dental (clinica_id, paciente_id, fdi, vigente_desde);

CREATE OR REPLACE FUNCTION app.proteger_hallazgo() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_dueno boolean := app.sesion_del_dueno();
  v_usuario uuid := app.usuario_actual();
  v_ahora timestamptz := pg_catalog.now();
  v_cambian CONSTANT text[] := ARRAY['estado', 'realizado_en', 'realizado_por', 'vigente_hasta',
                                     'cerrado_por', 'presupuesto_item_id', 'updated_at', 'updated_by'];
  v_original app.hallazgo_dental%ROWTYPE;
BEGIN
  IF NOT v_dueno
     AND NOT (app.tiene_permiso('ficha_clinica', 'editar') AND app.tiene_permiso('ficha_clinica', 'ver')) THEN
    RAISE EXCEPTION 'Tu rol no tiene el permiso que hace falta para marcar el odontograma (ficha_clinica:editar y ficha_clinica:ver).'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'ficha_clinica_sin_permiso';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.reabre_id IS NOT NULL THEN
      SELECT * INTO v_original FROM app.hallazgo_dental h
      WHERE h.clinica_id = NEW.clinica_id AND h.id = NEW.reabre_id;
      IF NOT FOUND OR v_original.vigente_hasta IS NULL
         OR (v_original.paciente_id, v_original.fdi, v_original.tipo, v_original.cara,
             v_original.clase_black, v_original.grado_movilidad)
            IS DISTINCT FROM (NEW.paciente_id, NEW.fdi, NEW.tipo, NEW.cara, NEW.clase_black,
                              NEW.grado_movilidad) THEN
        RAISE EXCEPTION 'Solo se vuelve a abrir un hallazgo quitado de este diente, igual al que se quitó.'
          USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'hallazgo_reabre', COLUMN = 'reabre';
      END IF;
    END IF;
    IF NOT v_dueno THEN
      NEW.detectado_en := COALESCE(v_original.detectado_en, v_ahora);
      NEW.detectado_por := CASE WHEN NEW.reabre_id IS NULL THEN v_usuario ELSE v_original.detectado_por END;
      NEW.vigente_desde := v_ahora;
      NEW.vigente_hasta := NULL;
      NEW.cerrado_por := NULL;
      IF NEW.estado = 'realizado' AND v_original.realizado_en IS NOT NULL THEN
        NEW.realizado_en := v_original.realizado_en;
        NEW.realizado_por := v_original.realizado_por;
      ELSE
        NEW.realizado_en := CASE WHEN NEW.estado = 'realizado' THEN v_ahora END;
        NEW.realizado_por := CASE WHEN NEW.estado = 'realizado' THEN v_usuario END;
      END IF;
    ELSIF NEW.estado = 'realizado' AND NEW.realizado_en IS NULL THEN
      NEW.realizado_en := v_ahora;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: para todos, dueño incluido.
  IF OLD.vigente_hasta IS NOT NULL THEN
    RAISE EXCEPTION 'Ese hallazgo ya no está vigente: no se reabre ni se edita. Si hace falta, marcalo de nuevo.'
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'hallazgo_cerrado';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) OPERATOR(pg_catalog.-) v_cambian)
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) OPERATOR(pg_catalog.-) v_cambian) THEN
    RAISE EXCEPTION 'Un hallazgo no se edita: quitalo (se cierra) y marcá uno nuevo. Solo cambia su estado.'
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'hallazgo_inmutable';
  END IF;

  IF NEW.vigente_hasta IS NULL THEN
    NEW.cerrado_por := NULL;
  ELSIF NOT v_dueno THEN
    NEW.vigente_hasta := GREATEST(v_ahora, OLD.vigente_desde);
    NEW.cerrado_por := v_usuario;
  ELSE
    NEW.cerrado_por := COALESCE(NEW.cerrado_por, v_usuario);
  END IF;

  IF NEW.estado IS DISTINCT FROM OLD.estado THEN
    IF NEW.estado = 'realizado' THEN
      IF NOT v_dueno OR NEW.realizado_en IS NULL THEN
        NEW.realizado_en := v_ahora;
        NEW.realizado_por := v_usuario;
      END IF;
    ELSE
      NEW.realizado_en := NULL;
      NEW.realizado_por := NULL;
    END IF;
  ELSIF NOT v_dueno THEN
    NEW.realizado_en := OLD.realizado_en;
    NEW.realizado_por := OLD.realizado_por;
  END IF;
  RETURN NEW;
END
$$;
COMMENT ON FUNCTION app.proteger_hallazgo() IS
  'BEFORE INSERT OR UPDATE de hallazgo_dental: permiso ficha_clinica:editar y ver (salvo una sesión del dueño), autor y fechas del contexto, y para todos: una fila cerrada no cambia (hallazgo_cerrado) y de una vigente solo cambian estado, cierre y presupuesto (hallazgo_inmutable).';

CREATE TRIGGER hallazgo_dental_auditoria_fila BEFORE INSERT OR UPDATE ON app.hallazgo_dental
  FOR EACH ROW EXECUTE FUNCTION app.fijar_auditoria_fila();
CREATE TRIGGER hallazgo_dental_proteger BEFORE INSERT OR UPDATE ON app.hallazgo_dental
  FOR EACH ROW EXECUTE FUNCTION app.proteger_hallazgo();
CREATE TRIGGER hallazgo_dental_auditar AFTER INSERT OR UPDATE OR DELETE ON app.hallazgo_dental
  FOR EACH ROW EXECUTE FUNCTION app.auditar('ficha_clinica');
CREATE TRIGGER hallazgo_dental_sin_borrado BEFORE DELETE OR TRUNCATE ON app.hallazgo_dental
  FOR EACH STATEMENT EXECUTE FUNCTION app.rechazar_borrado();

-- ---------------------------------------------------------------------------------------------
-- historial_diente
-- ---------------------------------------------------------------------------------------------
CREATE TABLE app.historial_diente (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES app.clinica (id),
  paciente_id uuid NOT NULL,
  fdi smallint NOT NULL CONSTRAINT historial_diente_fdi_fkey REFERENCES app.diente_catalogo (fdi),
  fecha date NOT NULL CONSTRAINT historial_diente_fecha_check CHECK (fecha >= DATE '1900-01-01'),
  diagnostico text CONSTRAINT historial_diente_diagnostico_check
    CHECK (diagnostico = btrim(diagnostico) AND diagnostico <> '' AND char_length(diagnostico) <= 200),
  tratamiento text CONSTRAINT historial_diente_tratamiento_check
    CHECK (tratamiento = btrim(tratamiento) AND tratamiento <> '' AND char_length(tratamiento) <= 200),
  nota text CONSTRAINT historial_diente_nota_check
    CHECK (nota = btrim(nota) AND nota <> '' AND char_length(nota) <= 1000),
  profesional_id uuid,
  turno_id uuid,
  anulado_en timestamptz,
  anulado_por uuid REFERENCES app.usuario (id),
  motivo_anulacion text CONSTRAINT historial_diente_motivo_anulacion_check
    CHECK (motivo_anulacion = btrim(motivo_anulacion) AND char_length(motivo_anulacion) BETWEEN 3 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.usuario (id),
  updated_at timestamptz,
  updated_by uuid REFERENCES app.usuario (id),
  CONSTRAINT historial_diente_clinica_id_id_key UNIQUE (clinica_id, id),
  CONSTRAINT historial_diente_paciente_fkey FOREIGN KEY (clinica_id, paciente_id)
    REFERENCES app.paciente (clinica_id, id),
  CONSTRAINT historial_diente_profesional_fkey FOREIGN KEY (clinica_id, profesional_id)
    REFERENCES app.profesional (clinica_id, id),
  CONSTRAINT historial_diente_turno_fkey FOREIGN KEY (clinica_id, turno_id, paciente_id)
    REFERENCES app.turno (clinica_id, id, paciente_id),
  CONSTRAINT historial_diente_contenido
    CHECK (diagnostico IS NOT NULL OR tratamiento IS NOT NULL OR nota IS NOT NULL),
  CONSTRAINT historial_diente_anulacion CHECK (
    (anulado_en IS NULL) = (motivo_anulacion IS NULL) AND (anulado_por IS NULL OR anulado_en IS NOT NULL))
);
COMMENT ON TABLE app.historial_diente IS
  'Historial clínico de cada diente (ficha_clinica). Solo se agrega; lo único que cambia es la anulación (una vez, con motivo). Solo con ficha_clinica:ver (RLS). Se escribe con las funciones de 0034.';
COMMENT ON COLUMN app.historial_diente.fecha IS 'Fecha clínica (puede ser anterior al registro; nunca futura en la zona de la clínica).';
COMMENT ON COLUMN app.historial_diente.created_by IS 'Quien registró la entrada (registradaPor del contrato).';

CREATE INDEX historial_diente_diente_idx
  ON app.historial_diente (clinica_id, paciente_id, fdi, fecha DESC, created_at DESC);

CREATE OR REPLACE FUNCTION app.proteger_historial_diente() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_dueno boolean := app.sesion_del_dueno();
  v_cambian CONSTANT text[] := ARRAY['anulado_en', 'anulado_por', 'motivo_anulacion',
                                     'updated_at', 'updated_by'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT v_dueno
       AND NOT (app.tiene_permiso('ficha_clinica', 'crear') AND app.tiene_permiso('ficha_clinica', 'ver')) THEN
      RAISE EXCEPTION 'Tu rol no tiene el permiso que hace falta para agregar al historial (ficha_clinica:crear y ficha_clinica:ver).'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'ficha_clinica_sin_permiso';
    END IF;
    IF NEW.fecha > app.hoy_clinica() THEN
      RAISE EXCEPTION 'La fecha no puede ser futura: elegí hoy o un día anterior.'
        USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'historial_fecha_futura',
              COLUMN = 'fecha';
    END IF;
    IF NOT v_dueno THEN
      NEW.anulado_en := NULL;
      NEW.anulado_por := NULL;
      NEW.motivo_anulacion := NULL;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: para todos, dueño incluido.
  IF OLD.anulado_en IS NOT NULL THEN
    RAISE EXCEPTION 'Esa entrada del historial ya está anulada.'
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'historial_ya_anulado';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) OPERATOR(pg_catalog.-) v_cambian)
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) OPERATOR(pg_catalog.-) v_cambian) THEN
    RAISE EXCEPTION 'Una entrada del historial no se edita: anulala con un motivo y agregá otra.'
      USING ERRCODE = 'object_not_in_prerequisite_state', CONSTRAINT = 'historial_inmutable';
  END IF;
  IF NEW.anulado_en IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT v_dueno THEN
    IF NOT (app.tiene_permiso('ficha_clinica', 'anular') AND app.tiene_permiso('ficha_clinica', 'ver')) THEN
      RAISE EXCEPTION 'Tu rol no tiene el permiso que hace falta para anular una entrada del historial (ficha_clinica:anular y ficha_clinica:ver).'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'ficha_clinica_sin_permiso';
    END IF;
    NEW.anulado_en := pg_catalog.now();
    NEW.anulado_por := app.usuario_actual();
  ELSE
    NEW.anulado_por := COALESCE(NEW.anulado_por, app.usuario_actual());
  END IF;
  RETURN NEW;
END
$$;
COMMENT ON FUNCTION app.proteger_historial_diente() IS
  'BEFORE INSERT OR UPDATE de historial_diente: permiso (crear+ver para agregar, anular+ver para anular; salvo una sesión del dueño), fecha no futura, y para todos: solo se anula, una vez (historial_ya_anulado, historial_inmutable).';

CREATE TRIGGER historial_diente_auditoria_fila BEFORE INSERT OR UPDATE ON app.historial_diente
  FOR EACH ROW EXECUTE FUNCTION app.fijar_auditoria_fila();
CREATE TRIGGER historial_diente_proteger BEFORE INSERT OR UPDATE ON app.historial_diente
  FOR EACH ROW EXECUTE FUNCTION app.proteger_historial_diente();
CREATE TRIGGER historial_diente_auditar AFTER INSERT OR UPDATE OR DELETE ON app.historial_diente
  FOR EACH ROW EXECUTE FUNCTION app.auditar('ficha_clinica');
CREATE TRIGGER historial_diente_sin_borrado BEFORE DELETE OR TRUNCATE ON app.historial_diente
  FOR EACH STATEMENT EXECUTE FUNCTION app.rechazar_borrado();

-- ---------------------------------------------------------------------------------------------
-- diagnostico_catalogo
-- ---------------------------------------------------------------------------------------------
CREATE TABLE app.diagnostico_catalogo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES app.clinica (id),
  texto text NOT NULL CONSTRAINT diagnostico_catalogo_texto_check
    CHECK (texto = btrim(texto) AND char_length(texto) BETWEEN 1 AND 200),
  orden integer NOT NULL DEFAULT 0,
  activo boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.usuario (id),
  updated_at timestamptz,
  updated_by uuid REFERENCES app.usuario (id),
  CONSTRAINT diagnostico_catalogo_clinica_id_id_key UNIQUE (clinica_id, id)
);
COMMENT ON TABLE app.diagnostico_catalogo IS
  'Sugerencias de diagnóstico para el historial del diente, por clínica (configuracion). Sembrado con los de la maqueta.';
CREATE UNIQUE INDEX diagnostico_catalogo_texto_key
  ON app.diagnostico_catalogo (clinica_id, lower(texto)) WHERE activo;

CREATE TRIGGER diagnostico_catalogo_auditoria_fila BEFORE INSERT OR UPDATE ON app.diagnostico_catalogo
  FOR EACH ROW EXECUTE FUNCTION app.fijar_auditoria_fila();
CREATE TRIGGER diagnostico_catalogo_auditar AFTER INSERT OR UPDATE OR DELETE ON app.diagnostico_catalogo
  FOR EACH ROW EXECUTE FUNCTION app.auditar('configuracion');
CREATE TRIGGER diagnostico_catalogo_sin_borrado BEFORE DELETE OR TRUNCATE ON app.diagnostico_catalogo
  FOR EACH STATEMENT EXECUTE FUNCTION app.rechazar_borrado();

CREATE OR REPLACE FUNCTION app.sembrar_diagnosticos(p_clinica_id uuid) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_contexto text := pg_catalog.current_setting('app.clinica_id', true);
  v_filas integer;
BEGIN
  IF p_clinica_id IS NULL THEN
    RAISE EXCEPTION 'Falta la clínica.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_catalog.set_config('app.clinica_id', p_clinica_id::text, true);
  INSERT INTO app.diagnostico_catalogo (clinica_id, texto, orden)
  SELECT p_clinica_id, d.texto, d.orden * 10
  FROM pg_catalog.unnest(ARRAY[
         'Caries', 'Caries oclusal (clase I)', 'Caries proximal (clase II)', 'Pulpitis reversible',
         'Pulpitis irreversible', 'Necrosis pulpar', 'Gingivitis', 'Periodontitis',
         'Fractura coronaria', 'Movilidad', 'Ausencia', 'Sano / control'
       ]) WITH ORDINALITY AS d(texto, orden)
  WHERE NOT EXISTS (SELECT 1 FROM app.diagnostico_catalogo x
                    WHERE x.clinica_id = p_clinica_id AND pg_catalog.lower(x.texto) = pg_catalog.lower(d.texto)
                      AND x.activo);
  GET DIAGNOSTICS v_filas = ROW_COUNT;
  PERFORM pg_catalog.set_config('app.clinica_id', COALESCE(v_contexto, ''), true);
  RETURN v_filas;
END
$$;
COMMENT ON FUNCTION app.sembrar_diagnosticos(uuid) IS
  'Carga en la clínica los 12 diagnósticos de la maqueta (no repite los que ya están activos). Devuelve cuántos agregó. No ejecutable por app_api.';

-- ---------------------------------------------------------------------------------------------
-- RLS y permisos
-- ---------------------------------------------------------------------------------------------
ALTER TABLE app.hallazgo_dental ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.hallazgo_dental FORCE ROW LEVEL SECURITY;
ALTER TABLE app.historial_diente ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.historial_diente FORCE ROW LEVEL SECURITY;
ALTER TABLE app.diagnostico_catalogo ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.diagnostico_catalogo FORCE ROW LEVEL SECURITY;

CREATE POLICY hallazgo_dental_aislamiento ON app.hallazgo_dental
  USING (clinica_id = app.clinica_actual())
  WITH CHECK (clinica_id = app.clinica_actual());
CREATE POLICY historial_diente_aislamiento ON app.historial_diente
  USING (clinica_id = app.clinica_actual())
  WITH CHECK (clinica_id = app.clinica_actual());
CREATE POLICY diagnostico_catalogo_aislamiento ON app.diagnostico_catalogo
  USING (clinica_id = app.clinica_actual())
  WITH CHECK (clinica_id = app.clinica_actual());

-- Ficha clínica: solo con ficha_clinica:ver (como 0023/0029). (SELECT …): una vez por consulta.
CREATE POLICY hallazgo_dental_ver ON app.hallazgo_dental
  AS RESTRICTIVE
  FOR SELECT
  USING ((SELECT app.tiene_permiso('ficha_clinica', 'ver')) OR (SELECT app.sesion_del_dueno()));
CREATE POLICY historial_diente_ver ON app.historial_diente
  AS RESTRICTIVE
  FOR SELECT
  USING ((SELECT app.tiene_permiso('ficha_clinica', 'ver')) OR (SELECT app.sesion_del_dueno()));

GRANT SELECT ON app.hallazgo_dental TO app_api;
GRANT SELECT ON app.historial_diente TO app_api;
GRANT SELECT ON app.diagnostico_catalogo TO app_api;

-- ---------------------------------------------------------------------------------------------
-- app.auditar(): igual que en 0031, más anulado_en de NULL a un valor = anular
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
          AND v_despues ->> 'estado' = 'cancelada')
       OR (v_antes ? 'anulado_en' AND v_antes ->> 'anulado_en' IS NULL
          AND v_despues ->> 'anulado_en' IS NOT NULL) THEN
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
  'Trigger de auditoría: app.auditar(modulo, columnas a ignorar, -columnas a no guardar). activa true -> false (0021), turno a cancelada (0031) y anulado_en de NULL a un valor (0033) también son anular.';

-- ---------------------------------------------------------------------------------------------
-- alta_clinica: igual que en 0028, más los diagnósticos del historial
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.alta_clinica(
  p_nombre text,
  p_dueno_id uuid,
  p_dueno_nombre text,
  p_dueno_email text,
  p_razon_social text DEFAULT NULL,
  p_ruc text DEFAULT NULL,
  p_clinica_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_clinica uuid := COALESCE(p_clinica_id, gen_random_uuid());
  v_contexto_clinica text := current_setting('app.clinica_id', true);
  v_contexto_usuario text := current_setting('app.usuario_id', true);
  v_rol_dueno uuid;
BEGIN
  IF p_nombre IS NULL OR btrim(p_nombre) = '' THEN
    RAISE EXCEPTION 'Falta el nombre de la clínica.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_dueno_id IS NULL THEN
    RAISE EXCEPTION 'Falta el id de Auth del dueño.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- 1. Identidad del dueño (se reutiliza si ya existe: una persona puede tener varias clínicas).
  PERFORM set_config('app.clinica_id', v_clinica::text, true);
  PERFORM set_config('app.usuario_id', p_dueno_id::text, true);
  IF NOT EXISTS (SELECT 1 FROM app.usuario WHERE id = p_dueno_id) THEN
    IF p_dueno_nombre IS NULL OR btrim(p_dueno_nombre) = ''
       OR p_dueno_email IS NULL OR btrim(p_dueno_email) = '' THEN
      RAISE EXCEPTION 'Faltan el nombre y el correo del dueño.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    INSERT INTO app.usuario (id, nombre, email) VALUES (p_dueno_id, p_dueno_nombre, p_dueno_email);
  END IF;

  -- 2. El resto, como alta del sistema (sin usuario en el contexto).
  PERFORM set_config('app.usuario_id', '', true);

  INSERT INTO app.clinica (id, nombre, razon_social, ruc)
  VALUES (v_clinica, p_nombre, p_razon_social, p_ruc);

  INSERT INTO app.rol (clinica_id, nombre, codigo, es_sistema, todas_las_sedes, exige_mfa, inactividad_min)
  VALUES
    (v_clinica, 'Dueño/a', 'dueno', true, true, true, 30),
    (v_clinica, 'Administración', 'administracion', true, true, true, 30),
    (v_clinica, 'Odontólogo/a', 'odontologo', true, false, false, 30),
    (v_clinica, 'Asistente dental', 'asistente', true, false, false, 30),
    (v_clinica, 'Recepción y caja', 'recepcion', true, false, false, 15);

  SELECT id INTO STRICT v_rol_dueno FROM app.rol WHERE clinica_id = v_clinica AND codigo = 'dueno';

  -- dueno: todos los módulos y todas las acciones.
  INSERT INTO app.rol_permiso (clinica_id, rol_id, modulo, accion)
  SELECT v_clinica, v_rol_dueno, m.modulo, a.accion
  FROM unnest(ARRAY[
         'inicio', 'agenda', 'pacientes', 'ficha_clinica', 'presupuestos', 'caja', 'contabilidad',
         'reportes', 'personal', 'inventario', 'mensajeria', 'sedes', 'auditoria', 'configuracion'
       ]) AS m(modulo)
  CROSS JOIN unnest(ARRAY['ver', 'crear', 'editar', 'anular', 'exportar']) AS a(accion);

  INSERT INTO app.rol_permiso (clinica_id, rol_id, modulo, accion)
  SELECT v_clinica, r.id, p.modulo, a.accion
  FROM (VALUES
    ('administracion', 'inicio',        ARRAY['ver']),
    ('administracion', 'agenda',        ARRAY['ver']),
    ('administracion', 'pacientes',     ARRAY['ver']),
    ('administracion', 'presupuestos',  ARRAY['ver']),
    ('administracion', 'caja',          ARRAY['ver', 'anular', 'exportar']),
    ('administracion', 'contabilidad',  ARRAY['ver', 'crear', 'editar', 'anular', 'exportar']),
    ('administracion', 'reportes',      ARRAY['ver', 'exportar']),
    ('administracion', 'personal',      ARRAY['ver', 'crear', 'editar', 'anular']),
    ('administracion', 'inventario',    ARRAY['ver', 'exportar']),
    ('administracion', 'mensajeria',    ARRAY['ver', 'editar']),
    ('administracion', 'sedes',         ARRAY['ver', 'crear', 'editar', 'anular']),
    ('administracion', 'auditoria',     ARRAY['ver']),
    ('administracion', 'configuracion', ARRAY['ver', 'crear', 'editar']),

    ('odontologo', 'inicio',        ARRAY['ver']),
    ('odontologo', 'agenda',        ARRAY['ver', 'crear', 'editar']),
    ('odontologo', 'pacientes',     ARRAY['ver', 'crear', 'editar']),
    ('odontologo', 'ficha_clinica', ARRAY['ver', 'crear', 'editar', 'anular']),
    ('odontologo', 'presupuestos',  ARRAY['ver', 'crear', 'editar', 'anular']),
    ('odontologo', 'reportes',      ARRAY['ver']),

    ('asistente', 'inicio',        ARRAY['ver']),
    ('asistente', 'agenda',        ARRAY['ver', 'crear', 'editar']),
    ('asistente', 'pacientes',     ARRAY['ver']),
    ('asistente', 'ficha_clinica', ARRAY['ver']),
    ('asistente', 'inventario',    ARRAY['ver', 'crear', 'editar']),

    ('recepcion', 'inicio',       ARRAY['ver']),
    ('recepcion', 'agenda',       ARRAY['ver', 'crear', 'editar', 'anular']),
    ('recepcion', 'pacientes',    ARRAY['ver', 'crear', 'editar']),
    ('recepcion', 'presupuestos', ARRAY['ver']),
    ('recepcion', 'caja',         ARRAY['ver', 'crear', 'editar']),
    ('recepcion', 'mensajeria',   ARRAY['ver', 'crear'])
  ) AS p(codigo, modulo, acciones)
  CROSS JOIN LATERAL unnest(p.acciones) AS a(accion)
  JOIN app.rol r ON r.clinica_id = v_clinica AND r.codigo = p.codigo;

  -- 3. Membresía activa del dueño.
  INSERT INTO app.membresia (clinica_id, usuario_id, rol_id, estado)
  VALUES (v_clinica, p_dueno_id, v_rol_dueno, 'activo');

  -- 4. Cuestionario de la anamnesis (0028).
  PERFORM app.sembrar_preguntas_anamnesis(v_clinica);

  -- 5. Diagnósticos sugeridos del historial del diente (0033).
  PERFORM app.sembrar_diagnosticos(v_clinica);

  -- 6. Devolver el contexto de quien llamó.
  PERFORM set_config('app.clinica_id', COALESCE(v_contexto_clinica, ''), true);
  PERFORM set_config('app.usuario_id', COALESCE(v_contexto_usuario, ''), true);
  RETURN v_clinica;
END
$$;
COMMENT ON FUNCTION app.alta_clinica(text, uuid, text, text, text, text, uuid) IS
  'Crea una clínica con sus 5 roles de sistema (con todas_las_sedes, exige_mfa e inactividad_min), la matriz inicial de permisos (Administración con configuracion:crear desde 0015), la membresía activa del dueño, desde 0028 el cuestionario de la anamnesis y desde 0033 los diagnósticos del historial. No ejecutable por app_api.';

-- ---------------------------------------------------------------------------------------------
-- Diagnósticos para las clínicas que ya existen
-- ---------------------------------------------------------------------------------------------
-- Como en 0028: sin clínica en el contexto, clinica no muestra nada (RLS forzado también para su
-- dueño); por un momento, dentro de esta transacción y con bloqueo exclusivo, se quita el FORCE.
-- Cada diagnóstico queda auditado en su clínica como alta del sistema (usuario NULL).
ALTER TABLE app.clinica NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  v_clinica uuid;
BEGIN
  PERFORM pg_catalog.set_config('app.usuario_id', '', true);
  FOR v_clinica IN SELECT c.id FROM app.clinica c ORDER BY c.id LOOP
    PERFORM app.sembrar_diagnosticos(v_clinica);
  END LOOP;
  PERFORM pg_catalog.set_config('app.clinica_id', '', true);
END
$$;
ALTER TABLE app.clinica FORCE ROW LEVEL SECURITY;

CALL app.asegurar_permisos();
