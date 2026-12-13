-- Atomically snapshot document Storage paths and delete the condominium.
-- The parent row lock serializes document FK inserts. Existing document row
-- locks serialize path changes while the snapshot is collected. The returned
-- JSON is the only Storage cleanup manifest the client may use.
CREATE OR REPLACE FUNCTION public.delete_condominium_with_storage_paths(
  p_workspace_id uuid,
  p_legacy_id bigint,
  p_security_code text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_condominium_id uuid;
  v_code_enabled boolean := false;
  v_code_ok boolean := false;
  v_storage_paths jsonb := '[]'::jsonb;
  v_path text;
  v_prefix text := p_workspace_id::text || '/';
  v_relative text;
  v_segment text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Autenticazione richiesta'; END IF;
  IF NOT private.can_manage_workspace_module(p_workspace_id, 'condomini') THEN
    RAISE EXCEPTION 'Operazione non autorizzata';
  END IF;

  SELECT COALESCE(s.personal_code_enabled, false)
    INTO v_code_enabled
  FROM public.user_security_settings s
  WHERE s.user_id = auth.uid();

  IF v_code_enabled THEN
    SELECT public.verify_personal_security_code(p_security_code) INTO v_code_ok;
    IF NOT v_code_ok THEN RAISE EXCEPTION 'Codice personale non valido'; END IF;
  END IF;

  SELECT c.id INTO v_condominium_id
  FROM public.condominiums c
  WHERE c.workspace_id = p_workspace_id AND c.legacy_id = p_legacy_id
  FOR UPDATE;
  IF v_condominium_id IS NULL THEN RAISE EXCEPTION 'Condominio non trovato'; END IF;

  -- Existing row updates finish before their final Storage path is read.
  PERFORM d.id
  FROM public.documents d
  WHERE d.workspace_id = p_workspace_id AND d.condominium_id = v_condominium_id
  ORDER BY d.id
  FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.documents d
    WHERE d.workspace_id = p_workspace_id AND d.condominium_id = v_condominium_id
      AND jsonb_typeof(d.data) = 'object'
      AND d.data ? 'storagePath'
      AND jsonb_typeof(d.data->'storagePath') NOT IN ('string', 'null')
  ) THEN RAISE EXCEPTION 'CONDOMINIUM_STORAGE_LEGACY_PATH_MALFORMED'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.documents d
    WHERE d.workspace_id = p_workspace_id AND d.condominium_id = v_condominium_id
      AND NULLIF(BTRIM(d.file_path), '') IS NOT NULL
      AND NULLIF(BTRIM(d.data->>'storagePath'), '') IS NOT NULL
      AND BTRIM(d.file_path) <> BTRIM(d.data->>'storagePath')
  ) THEN RAISE EXCEPTION 'CONDOMINIUM_STORAGE_PATH_CONFLICT'; END IF;

  SELECT COALESCE(
    jsonb_agg(DISTINCT collected.path ORDER BY collected.path),
    '[]'::jsonb
  )
  INTO v_storage_paths
  FROM (
    SELECT COALESCE(
      NULLIF(BTRIM(d.file_path), ''),
      NULLIF(BTRIM(d.data->>'storagePath'), '')
    ) AS path
    FROM public.documents d
    WHERE d.workspace_id = p_workspace_id AND d.condominium_id = v_condominium_id
  ) AS collected
  WHERE collected.path IS NOT NULL;

  FOR v_path IN SELECT jsonb_array_elements_text(v_storage_paths)
  LOOP
    IF LEFT(v_path, LENGTH(v_prefix)) <> v_prefix THEN
      RAISE EXCEPTION 'CONDOMINIUM_STORAGE_PATH_OUTSIDE_WORKSPACE';
    END IF;
    v_relative := SUBSTRING(v_path FROM LENGTH(v_prefix) + 1);
    IF v_relative = '' THEN RAISE EXCEPTION 'CONDOMINIUM_STORAGE_PATH_UNSAFE_SEGMENT'; END IF;
    FOREACH v_segment IN ARRAY STRING_TO_ARRAY(v_relative, '/')
    LOOP
      IF v_segment = '' OR v_segment IN ('.', '..') OR POSITION(CHR(92) IN v_segment) > 0 THEN
        RAISE EXCEPTION 'CONDOMINIUM_STORAGE_PATH_UNSAFE_SEGMENT';
      END IF;
    END LOOP;
  END LOOP;

  -- The existing FK takes KEY SHARE on the parent for concurrent inserts.
  -- With our FOR UPDATE lock, an insert either commits before this snapshot
  -- and is included, or waits until deletion commits and then fails its FK.
  PERFORM private.delete_condominium(p_workspace_id, p_legacy_id, p_security_code);

  RETURN jsonb_build_object('databaseDeleted', true, 'storagePaths', v_storage_paths);
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_condominium_with_storage_paths(uuid, bigint, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_condominium_with_storage_paths(uuid, bigint, text)
  TO authenticated, service_role;
