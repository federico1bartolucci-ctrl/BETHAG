-- Durable, idempotent Storage cleanup for condominium deletion.
-- The job and item rows commit in the same transaction as the condominium
-- deletion. A lost PostgREST response therefore cannot lose the cleanup work.
CREATE TABLE private.condominium_storage_cleanup_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  condominium_id uuid NOT NULL,
  legacy_id bigint NOT NULL,
  requested_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed')),
  total_paths integer NOT NULL DEFAULT 0 CHECK (total_paths >= 0),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  lease_token uuid,
  lease_expires_at timestamptz,
  last_error_code text
    CHECK (last_error_code IS NULL OR last_error_code IN (
      'storage_remove_failed',
      'storage_remove_unconfirmed',
      'storage_info_unavailable'
    )),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  CONSTRAINT condominium_storage_cleanup_job_lease_state CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR
    (status <> 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL)
  ),
  CONSTRAINT condominium_storage_cleanup_job_completed_state CHECK (
    (status = 'completed') = (completed_at IS NOT NULL)
  )
);

CREATE TABLE private.condominium_storage_cleanup_items (
  job_id uuid NOT NULL
    REFERENCES private.condominium_storage_cleanup_jobs(id) ON DELETE CASCADE,
  storage_path text NOT NULL CHECK (btrim(storage_path) <> ''),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error_code text
    CHECK (last_error_code IS NULL OR last_error_code IN (
      'storage_remove_failed',
      'storage_remove_unconfirmed',
      'storage_info_unavailable'
    )),
  removed_at timestamptz,
  claimed_lease_token uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (job_id, storage_path)
);

CREATE INDEX condominium_storage_cleanup_jobs_claim_idx
  ON private.condominium_storage_cleanup_jobs(workspace_id, created_at, id)
  WHERE status IN ('pending', 'processing');

CREATE INDEX condominium_storage_cleanup_items_pending_idx
  ON private.condominium_storage_cleanup_items(job_id, storage_path)
  WHERE removed_at IS NULL;

REVOKE ALL ON TABLE
  private.condominium_storage_cleanup_jobs,
  private.condominium_storage_cleanup_items
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE private.condominium_storage_cleanup_jobs IS
  'Durable at-least-once Storage cleanup jobs created atomically with condominium deletion.';
COMMENT ON TABLE private.condominium_storage_cleanup_items IS
  'Per-object cleanup manifest; completed item rows are deleted after the job is fully acknowledged.';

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
  v_cleanup_id uuid;
  v_path_count integer := 0;
  v_path text;
  v_prefix text := p_workspace_id::text || '/';
  v_relative text;
  v_segment text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Autenticazione richiesta'; END IF;
  IF p_workspace_id IS NULL OR p_legacy_id IS NULL THEN
    RAISE EXCEPTION 'CONDOMINIUM_DELETE_SCOPE_REQUIRED';
  END IF;
  IF private.can_manage_workspace_module(p_workspace_id, 'condomini') IS DISTINCT FROM true THEN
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

  -- Validate every distinct effective pointer before creating the durable job.
  FOR v_path IN
    SELECT DISTINCT COALESCE(
      NULLIF(BTRIM(d.file_path), ''),
      NULLIF(BTRIM(d.data->>'storagePath'), '')
    )
    FROM public.documents d
    WHERE d.workspace_id = p_workspace_id AND d.condominium_id = v_condominium_id
      AND COALESCE(
        NULLIF(BTRIM(d.file_path), ''),
        NULLIF(BTRIM(d.data->>'storagePath'), '')
      ) IS NOT NULL
    ORDER BY 1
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

  v_cleanup_id := gen_random_uuid();
  INSERT INTO private.condominium_storage_cleanup_jobs (
    id, workspace_id, condominium_id, legacy_id, requested_by, status, total_paths
  )
  VALUES (
    v_cleanup_id, p_workspace_id, v_condominium_id, p_legacy_id, auth.uid(), 'pending', 0
  );

  INSERT INTO private.condominium_storage_cleanup_items(job_id, storage_path)
  SELECT v_cleanup_id, collected.path
  FROM (
    SELECT DISTINCT COALESCE(
      NULLIF(BTRIM(d.file_path), ''),
      NULLIF(BTRIM(d.data->>'storagePath'), '')
    ) AS path
    FROM public.documents d
    WHERE d.workspace_id = p_workspace_id AND d.condominium_id = v_condominium_id
  ) AS collected
  WHERE collected.path IS NOT NULL;
  GET DIAGNOSTICS v_path_count = ROW_COUNT;

  UPDATE private.condominium_storage_cleanup_jobs
  SET total_paths = v_path_count,
      status = CASE WHEN v_path_count = 0 THEN 'completed' ELSE 'pending' END,
      completed_at = CASE WHEN v_path_count = 0 THEN clock_timestamp() ELSE NULL END,
      updated_at = clock_timestamp()
  WHERE id = v_cleanup_id;

  -- The durable manifest and the relational deletion commit or roll back together.
  PERFORM private.delete_condominium(p_workspace_id, p_legacy_id, p_security_code);

  RETURN jsonb_build_object(
    'databaseDeleted', true,
    'cleanupId', v_cleanup_id,
    'storagePathCount', v_path_count,
    'cleanupStatus', CASE WHEN v_path_count = 0 THEN 'completed' ELSE 'pending' END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_condominium_storage_cleanup(
  p_workspace_id uuid,
  p_cleanup_id uuid DEFAULT NULL::uuid,
  p_batch_size integer DEFAULT 1000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_job_id uuid;
  v_lease_token uuid;
  v_paths jsonb := '[]'::jsonb;
  v_remaining integer := 0;
  v_pending boolean := false;
BEGIN
  -- Workspace hydration can run for read-only collaborators/residents.
  -- Unauthorized callers receive no job and learn nothing about the outbox.
  IF auth.uid() IS NULL
     OR private.can_manage_workspace_module(p_workspace_id, 'condomini') IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('claimed', false, 'pending', false);
  END IF;

  IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 1000 THEN
    RAISE EXCEPTION 'CONDOMINIUM_STORAGE_CLEANUP_BATCH_SIZE_INVALID';
  END IF;

  SELECT j.id INTO v_job_id
  FROM private.condominium_storage_cleanup_jobs j
  WHERE j.workspace_id = p_workspace_id
    AND (p_cleanup_id IS NULL OR j.id = p_cleanup_id)
    AND (
      j.status = 'pending'
      OR (j.status = 'processing' AND j.lease_expires_at <= clock_timestamp())
    )
    AND EXISTS (
      SELECT 1 FROM private.condominium_storage_cleanup_items i
      WHERE i.job_id = j.id AND i.removed_at IS NULL
    )
  ORDER BY j.created_at, j.id
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF v_job_id IS NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM private.condominium_storage_cleanup_jobs j
      WHERE j.workspace_id = p_workspace_id
        AND (p_cleanup_id IS NULL OR j.id = p_cleanup_id)
        AND j.status IN ('pending', 'processing')
    ) INTO v_pending;
    RETURN jsonb_build_object('claimed', false, 'pending', v_pending);
  END IF;

  v_lease_token := gen_random_uuid();
  UPDATE private.condominium_storage_cleanup_jobs
  SET status = 'processing',
      lease_token = v_lease_token,
      lease_expires_at = clock_timestamp() + interval '5 minutes',
      attempt_count = attempt_count + 1,
      updated_at = clock_timestamp()
  WHERE id = v_job_id;

  WITH claimed_items AS (
    UPDATE private.condominium_storage_cleanup_items i
    SET attempt_count = i.attempt_count + 1,
        last_error_code = NULL,
        claimed_lease_token = v_lease_token
    WHERE i.job_id = v_job_id
      AND i.removed_at IS NULL
      AND i.storage_path IN (
        SELECT selected.storage_path
        FROM private.condominium_storage_cleanup_items selected
        WHERE selected.job_id = v_job_id AND selected.removed_at IS NULL
        ORDER BY selected.storage_path
        LIMIT p_batch_size
      )
    RETURNING i.storage_path
  )
  SELECT COALESCE(jsonb_agg(claimed_items.storage_path ORDER BY claimed_items.storage_path), '[]'::jsonb)
  INTO v_paths
  FROM claimed_items;

  SELECT count(*)::integer INTO v_remaining
  FROM private.condominium_storage_cleanup_items i
  WHERE i.job_id = v_job_id AND i.removed_at IS NULL;

  RETURN jsonb_build_object(
    'claimed', true,
    'jobId', v_job_id,
    'leaseToken', v_lease_token,
    'paths', v_paths,
    'remainingCount', v_remaining
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.acknowledge_condominium_storage_cleanup(
  p_job_id uuid,
  p_lease_token uuid,
  p_removed_paths text[],
  p_error_code text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_job private.condominium_storage_cleanup_jobs%rowtype;
  v_remaining integer := 0;
  v_workspace_pending boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Autenticazione richiesta'; END IF;
  IF p_removed_paths IS NULL THEN
    RAISE EXCEPTION 'CONDOMINIUM_STORAGE_CLEANUP_REMOVED_PATHS_REQUIRED';
  END IF;
  IF p_error_code IS NOT NULL AND p_error_code NOT IN (
    'storage_remove_failed',
    'storage_remove_unconfirmed',
    'storage_info_unavailable'
  ) THEN
    RAISE EXCEPTION 'CONDOMINIUM_STORAGE_CLEANUP_ERROR_CODE_INVALID';
  END IF;
  IF cardinality(p_removed_paths) = 0 AND p_error_code IS NULL THEN
    RAISE EXCEPTION 'CONDOMINIUM_STORAGE_CLEANUP_EMPTY_ACK';
  END IF;
  IF cardinality(p_removed_paths) <> (
    SELECT count(DISTINCT requested.path)::integer
    FROM unnest(p_removed_paths) AS requested(path)
  ) THEN
    RAISE EXCEPTION 'CONDOMINIUM_STORAGE_CLEANUP_DUPLICATE_ACK_PATH';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(p_removed_paths) AS requested(path)
    WHERE requested.path IS NULL OR BTRIM(requested.path) = ''
  ) THEN
    RAISE EXCEPTION 'CONDOMINIUM_STORAGE_CLEANUP_INVALID_ACK_PATH';
  END IF;

  SELECT j.* INTO v_job
  FROM private.condominium_storage_cleanup_jobs j
  WHERE j.id = p_job_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONDOMINIUM_STORAGE_CLEANUP_JOB_NOT_FOUND'; END IF;
  IF private.can_manage_workspace_module(v_job.workspace_id, 'condomini') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Operazione non autorizzata';
  END IF;
  IF v_job.status <> 'processing'
     OR v_job.lease_token IS DISTINCT FROM p_lease_token
     OR v_job.lease_expires_at IS NULL
     OR v_job.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'CONDOMINIUM_STORAGE_CLEANUP_LEASE_INVALID';
  END IF;

  IF EXISTS (
    SELECT 1 FROM unnest(p_removed_paths) AS requested(path)
    WHERE NOT EXISTS (
      SELECT 1 FROM private.condominium_storage_cleanup_items i
      WHERE i.job_id = p_job_id
        AND i.storage_path = requested.path
        AND i.removed_at IS NULL
        AND i.claimed_lease_token = p_lease_token
    )
  ) THEN
    RAISE EXCEPTION 'CONDOMINIUM_STORAGE_CLEANUP_ACK_PATH_NOT_PENDING';
  END IF;

  UPDATE private.condominium_storage_cleanup_items i
  SET removed_at = clock_timestamp(),
      last_error_code = NULL,
      claimed_lease_token = NULL
  WHERE i.job_id = p_job_id
    AND i.storage_path = ANY(p_removed_paths)
    AND i.removed_at IS NULL;

  UPDATE private.condominium_storage_cleanup_items i
  SET last_error_code = p_error_code,
      claimed_lease_token = NULL
  WHERE i.job_id = p_job_id
    AND i.removed_at IS NULL
    AND i.claimed_lease_token = p_lease_token;

  SELECT count(*)::integer INTO v_remaining
  FROM private.condominium_storage_cleanup_items i
  WHERE i.job_id = p_job_id AND i.removed_at IS NULL;

  IF v_remaining = 0 THEN
    DELETE FROM private.condominium_storage_cleanup_items WHERE job_id = p_job_id;
  END IF;

  UPDATE private.condominium_storage_cleanup_jobs
  SET status = CASE WHEN v_remaining = 0 THEN 'completed' ELSE 'pending' END,
      lease_token = NULL,
      lease_expires_at = NULL,
      last_error_code = CASE WHEN v_remaining = 0 THEN NULL ELSE p_error_code END,
      completed_at = CASE WHEN v_remaining = 0 THEN clock_timestamp() ELSE NULL END,
      updated_at = clock_timestamp()
  WHERE id = p_job_id;

  SELECT EXISTS (
    SELECT 1 FROM private.condominium_storage_cleanup_jobs j
    WHERE j.workspace_id = v_job.workspace_id
      AND j.status IN ('pending', 'processing')
  ) INTO v_workspace_pending;

  RETURN jsonb_build_object(
    'completed', v_remaining = 0,
    'remainingCount', v_remaining,
    'workspacePending', v_workspace_pending
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_condominium_with_storage_paths(uuid, bigint, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_condominium_with_storage_paths(uuid, bigint, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.claim_condominium_storage_cleanup(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_condominium_storage_cleanup(uuid, uuid, integer)
  TO authenticated;

REVOKE ALL ON FUNCTION public.acknowledge_condominium_storage_cleanup(uuid, uuid, text[], text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.acknowledge_condominium_storage_cleanup(uuid, uuid, text[], text)
  TO authenticated;
