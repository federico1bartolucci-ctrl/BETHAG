-- Replace the complete document-link set under the parent-work lock.
-- This prevents two stale Register sessions from deleting each other's selections.
CREATE OR REPLACE FUNCTION public.replace_condominium_work_documents(
  p_workspace_id uuid,
  p_condominium_id uuid,
  p_work_id uuid,
  p_expected_document_ids bigint[],
  p_document_ids bigint[]
)
RETURNS TABLE (work_id uuid, linked_count integer, changed boolean)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
  v_work_id uuid;
  v_current_ids bigint[];
  v_expected_ids bigint[];
  v_desired_ids bigint[];
  v_inserted integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  IF p_workspace_id IS NULL
    OR p_condominium_id IS NULL
    OR p_work_id IS NULL
    OR p_expected_document_ids IS NULL
    OR p_document_ids IS NULL
  THEN
    RAISE EXCEPTION 'WORK_DOCUMENT_LINKS_ARGUMENTS_REQUIRED';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(p_expected_document_ids) AS ids(document_id)
    WHERE ids.document_id IS NULL OR ids.document_id <= 0
  ) OR EXISTS (
    SELECT 1
    FROM unnest(p_document_ids) AS ids(document_id)
    WHERE ids.document_id IS NULL OR ids.document_id <= 0
  ) THEN
    RAISE EXCEPTION 'WORK_DOCUMENT_LINKS_INVALID_ID';
  END IF;

  IF cardinality(p_expected_document_ids) <> (
    SELECT count(DISTINCT ids.document_id)
    FROM unnest(p_expected_document_ids) AS ids(document_id)
  ) OR cardinality(p_document_ids) <> (
    SELECT count(DISTINCT ids.document_id)
    FROM unnest(p_document_ids) AS ids(document_id)
  ) THEN
    RAISE EXCEPTION 'WORK_DOCUMENT_LINKS_DUPLICATE_ID';
  END IF;

  -- Serialize every replacement for this work. The authoritative link set is
  -- read only after this lock has been acquired.
  SELECT w.id
    INTO v_work_id
  FROM public.condominium_works AS w
  WHERE w.id = p_work_id
    AND w.workspace_id = p_workspace_id
    AND w.condominium_id = p_condominium_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'WORK_NOT_FOUND';
  END IF;

  SELECT COALESCE(
    array_agg(l.document_id ORDER BY l.document_id),
    ARRAY[]::bigint[]
  )
    INTO v_current_ids
  FROM public.condominium_work_documents AS l
  WHERE l.workspace_id = p_workspace_id
    AND l.condominium_id = p_condominium_id
    AND l.work_id = p_work_id;

  SELECT COALESCE(
    array_agg(ids.document_id ORDER BY ids.document_id),
    ARRAY[]::bigint[]
  )
    INTO v_expected_ids
  FROM unnest(p_expected_document_ids) AS ids(document_id);

  SELECT COALESCE(
    array_agg(ids.document_id ORDER BY ids.document_id),
    ARRAY[]::bigint[]
  )
    INTO v_desired_ids
  FROM unnest(p_document_ids) AS ids(document_id);

  -- Every requested bigint is a documents.legacy_id in the same workspace
  -- and condominium. The link table has no FK to documents.legacy_id, so the
  -- RPC must enforce this scope itself before either retry-success or writes.
  IF cardinality(v_desired_ids) <> (
    SELECT count(*)
    FROM public.documents AS d
    WHERE d.workspace_id = p_workspace_id
      AND d.condominium_id = p_condominium_id
      AND d.legacy_id = ANY(v_desired_ids)
  ) THEN
    RAISE EXCEPTION 'WORK_DOCUMENT_LINKS_DOCUMENT_SCOPE_INVALID';
  END IF;

  -- A retry after a lost response is successful if the requested set is
  -- already persisted, even when the caller's original snapshot is stale.
  IF v_current_ids = v_desired_ids THEN
    RETURN QUERY SELECT v_work_id, cardinality(v_current_ids)::integer, false;
    RETURN;
  END IF;

  -- Do not silently overwrite a different administrator's committed edit.
  IF v_current_ids IS DISTINCT FROM v_expected_ids THEN
    RAISE EXCEPTION 'WORK_DOCUMENT_LINKS_CONCURRENT_CHANGE';
  END IF;

  -- Preserve unchanged link rows (including their title/notes/created_at),
  -- remove only obsolete IDs, and insert only missing IDs.
  DELETE FROM public.condominium_work_documents AS l
  WHERE l.workspace_id = p_workspace_id
    AND l.condominium_id = p_condominium_id
    AND l.work_id = p_work_id
    AND (
      l.document_id IS NULL
      OR NOT (l.document_id = ANY(v_desired_ids))
    );

  INSERT INTO public.condominium_work_documents (
    workspace_id,
    condominium_id,
    work_id,
    document_id,
    title,
    notes
  )
  SELECT
    p_workspace_id,
    p_condominium_id,
    p_work_id,
    ids.document_id,
    COALESCE((
      SELECT d.title
      FROM public.documents AS d
      WHERE d.workspace_id = p_workspace_id
        AND d.condominium_id = p_condominium_id
        AND d.legacy_id = ids.document_id
      LIMIT 1
    ), ''),
    ''
  FROM unnest(v_desired_ids) AS ids(document_id)
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.condominium_work_documents AS existing
    WHERE existing.workspace_id = p_workspace_id
      AND existing.condominium_id = p_condominium_id
      AND existing.work_id = p_work_id
      AND existing.document_id = ids.document_id
  );

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT COALESCE(
    array_agg(l.document_id ORDER BY l.document_id),
    ARRAY[]::bigint[]
  )
    INTO v_current_ids
  FROM public.condominium_work_documents AS l
  WHERE l.workspace_id = p_workspace_id
    AND l.condominium_id = p_condominium_id
    AND l.work_id = p_work_id;

  IF v_current_ids IS DISTINCT FROM v_desired_ids THEN
    RAISE EXCEPTION 'WORK_DOCUMENT_LINKS_REPLACEMENT_INCOMPLETE';
  END IF;

  RETURN QUERY SELECT v_work_id, cardinality(v_current_ids)::integer, true;
END;
$function$;

REVOKE ALL ON FUNCTION public.replace_condominium_work_documents(uuid, uuid, uuid, bigint[], bigint[])
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.replace_condominium_work_documents(uuid, uuid, uuid, bigint[], bigint[])
  TO authenticated;
