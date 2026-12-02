-- Proposed forward migration; outside the frozen canonical migration chain.
-- One SQL statement selects assigned and matching unassigned requests for the
-- active workspace. This removes the gap between two independent PostgREST
-- snapshots while retaining bounded UUID keyset pagination.

CREATE OR REPLACE FUNCTION public.list_portal_registration_requests(
  p_workspace_id uuid,
  p_after_id uuid DEFAULT NULL,
  p_page_size integer DEFAULT 1000
)
RETURNS SETOF public.portal_registration_requests
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE = '28000';
  END IF;

  IF p_workspace_id IS NULL THEN
    RAISE EXCEPTION 'PORTAL_WORKSPACE_REQUIRED' USING ERRCODE = '22023';
  END IF;

  IF p_page_size IS NULL OR p_page_size < 1 OR p_page_size > 1000 THEN
    RAISE EXCEPTION 'PORTAL_PAGE_SIZE_INVALID' USING ERRCODE = '22023';
  END IF;

  IF private.can_manage_workspace_module(p_workspace_id, 'portale') IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT r.*
  FROM public.portal_registration_requests AS r
  WHERE r.status IN ('pending', 'email_mismatch')
    AND (p_after_id IS NULL OR r.id > p_after_id)
    AND (
      r.workspace_id = p_workspace_id
      OR (
        r.workspace_id IS NULL
        AND NULLIF(BTRIM(r.condominium_name), '') IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.condominiums AS c
          WHERE c.workspace_id = p_workspace_id
            AND c.archived_at IS NULL
            AND LOWER(BTRIM(c.name)) = LOWER(BTRIM(r.condominium_name))
        )
      )
    )
  ORDER BY r.id ASC
  LIMIT p_page_size;
END;
$function$;

REVOKE ALL ON FUNCTION public.list_portal_registration_requests(uuid, uuid, integer)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.list_portal_registration_requests(uuid, uuid, integer)
  TO authenticated;

COMMENT ON FUNCTION public.list_portal_registration_requests(uuid, uuid, integer) IS
  'Returns one workspace-authorized, single-statement snapshot page of assigned and matching unassigned portal registration requests.';

DO $verify$
DECLARE
  v_function oid := 'public.list_portal_registration_requests(uuid,uuid,integer)'::regprocedure;
  v_definition text;
BEGIN
  IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc AS p WHERE p.oid = v_function) THEN
    RAISE EXCEPTION 'PORTAL_REQUEST_LIST_MUST_BE_SECURITY_DEFINER';
  END IF;

  IF NOT has_function_privilege('authenticated', v_function, 'EXECUTE')
     OR has_function_privilege('anon', v_function, 'EXECUTE')
     OR has_function_privilege('service_role', v_function, 'EXECUTE') THEN
    RAISE EXCEPTION 'PORTAL_REQUEST_LIST_EXECUTE_GRANTS_INVALID';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(v_function) INTO v_definition;
  IF POSITION('private.can_manage_workspace_module' IN v_definition) = 0
     OR POSITION('ORDER BY r.id' IN v_definition) = 0
     OR POSITION('p_after_id' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'PORTAL_REQUEST_LIST_SCOPE_OR_KEYSET_GUARD_MISSING';
  END IF;
END;
$verify$;
