-- The canonical member-sync trigger updates portal_access.data after the
-- qualification trigger runs. Its BEFORE trigger historically reset every owner
-- row to the full default list, silently re-granting owner-only permissions on
-- tenant-to-owner promotion. Make that synchronization monotonic: INSERT keeps
-- established role defaults; UPDATE can only retain/revoke permissions already
-- present in both OLD and NEW, intersected with the role allow-list.
CREATE OR REPLACE FUNCTION private.apply_portal_member_permissions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  member_role text;
  v_allowed_permissions text[];
  v_next_permissions jsonb;
BEGIN
  SELECT coalesce(cm.data->>'role', cm.role)
    INTO member_role
  FROM public.condominium_members cm
  WHERE cm.id = NEW.member_id
    AND cm.active = true;

  IF NOT FOUND THEN
    SELECT coalesce(cm.data->>'role', cm.role)
      INTO member_role
    FROM public.condominium_members cm
    WHERE cm.condominium_id = NEW.condominium_id
      AND (
        (NEW.user_id IS NOT NULL AND cm.user_id = NEW.user_id)
        OR pg_catalog.lower(pg_catalog.btrim(cm.email)) = pg_catalog.lower(pg_catalog.btrim(NEW.email))
      )
      AND cm.active = true
    ORDER BY
      CASE WHEN NEW.user_id IS NOT NULL AND cm.user_id = NEW.user_id THEN 0 ELSE 1 END,
      cm.created_at
    LIMIT 1;

    IF NOT FOUND THEN
      -- Preserve compatibility for legacy, currently unlinked Portal rows.
      RETURN NEW;
    END IF;
  END IF;

  IF member_role IS NULL THEN
    NEW.permissions := '[]'::jsonb;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF member_role = 'Inquilino' THEN
      NEW.permissions := '["pagamenti_ordinari","comunicazioni","regolamento"]'::jsonb;
    ELSIF member_role = 'Proprietario' THEN
      NEW.permissions := '["documenti","verbali","regolamento","pagamenti_ordinari","pagamenti_straordinari","assemblee","comunicazioni"]'::jsonb;
    ELSE
      NEW.permissions := '[]'::jsonb;
    END IF;
    RETURN NEW;
  END IF;

  IF member_role = 'Inquilino' THEN
    v_allowed_permissions := ARRAY['pagamenti_ordinari','comunicazioni','regolamento'];
  ELSIF member_role = 'Proprietario' THEN
    v_allowed_permissions := ARRAY[
      'documenti','verbali','regolamento','pagamenti_ordinari',
      'pagamenti_straordinari','assemblee','comunicazioni'
    ];
  ELSE
    NEW.permissions := '[]'::jsonb;
    RETURN NEW;
  END IF;

  WITH old_grants AS (
    SELECT DISTINCT
      CASE WHEN item.permission = 'pagamenti' THEN 'pagamenti_ordinari' ELSE item.permission END AS permission
    FROM pg_catalog.jsonb_array_elements_text(
      CASE
        WHEN pg_catalog.jsonb_typeof(OLD.permissions) = 'array' THEN OLD.permissions
        ELSE '[]'::jsonb
      END
    ) AS item(permission)
  ),
  requested_grants AS (
    SELECT DISTINCT
      CASE WHEN item.permission = 'pagamenti' THEN 'pagamenti_ordinari' ELSE item.permission END AS permission
    FROM pg_catalog.jsonb_array_elements_text(
      CASE
        WHEN pg_catalog.jsonb_typeof(NEW.permissions) = 'array' THEN NEW.permissions
        ELSE '[]'::jsonb
      END
    ) AS item(permission)
  )
  SELECT coalesce(
    pg_catalog.jsonb_agg(old_grants.permission ORDER BY old_grants.permission),
    '[]'::jsonb
  )
    INTO v_next_permissions
  FROM old_grants
  JOIN requested_grants USING (permission)
  WHERE old_grants.permission = ANY(v_allowed_permissions);

  NEW.permissions := v_next_permissions;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION private.apply_portal_member_permissions() IS
  'On Portal insert, assign the established role defaults. On Portal updates caused by member synchronization, preserve only the intersection of previously persisted and requested grants under the current member-role allow-list; owner promotion never silently expands permissions. Explicit permission-only administration remains separate.';

-- Restrict existing resident Portal grants when the condominium qualification is downgraded.
-- Keep this forward proposal outside the frozen canonical migration chain.
CREATE OR REPLACE FUNCTION private.restrict_portal_permissions_on_member_qualification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_workspace_id uuid;
  v_legacy_role text;
  v_claim_role text;
  v_jwt_role text;
  v_claims jsonb;
BEGIN
  IF NEW.legacy_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT c.workspace_id
    INTO v_workspace_id
  FROM public.condominiums c
  WHERE c.id = NEW.condominium_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PORTAL_PERMISSION_CONDOMINIUM_NOT_FOUND';
  END IF;

  -- The member edit is authorized by the condominium module. The trigger
  -- narrowly bypasses the separate Portal-module RLS policy only to revoke
  -- permissions; it never grants permissions or changes Portal identity data.
  -- PostgREST sets these claim GUCs from the already-validated JWT.
  -- Accept either supported representation, but fail closed if both disagree.
  v_legacy_role := nullif(pg_catalog.current_setting('request.jwt.claim.role', true), '');
  BEGIN
    v_claims := nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb;
    v_claim_role := v_claims->>'role';
  EXCEPTION WHEN invalid_text_representation THEN
    v_claim_role := NULL;
  END;

  IF v_legacy_role IS NOT NULL
     AND v_claim_role IS NOT NULL
     AND v_legacy_role <> v_claim_role THEN
    v_jwt_role := NULL;
  ELSE
    v_jwt_role := coalesce(v_legacy_role, v_claim_role);
  END IF;

  IF coalesce(v_jwt_role, '') <> 'service_role'
     AND NOT private.can_manage_workspace_module(v_workspace_id, 'condomini') THEN
    RAISE EXCEPTION 'PORTAL_PERMISSION_SYNC_FORBIDDEN';
  END IF;

  IF coalesce(NEW.data->>'role', '') = 'Inquilino' THEN
    UPDATE public.portal_access pa
    SET permissions = (
      SELECT coalesce(
        jsonb_agg(DISTINCT CASE
          WHEN p.permission = 'pagamenti' THEN 'pagamenti_ordinari'
          ELSE p.permission
        END),
        '[]'::jsonb
      )
      FROM jsonb_array_elements_text(
        CASE
          WHEN jsonb_typeof(coalesce(pa.permissions, '[]'::jsonb)) = 'array'
            THEN coalesce(pa.permissions, '[]'::jsonb)
          ELSE '[]'::jsonb
        END
      ) AS p(permission)
      WHERE CASE
        WHEN p.permission = 'pagamenti' THEN 'pagamenti_ordinari'
        ELSE p.permission
      END IN ('pagamenti_ordinari', 'comunicazioni', 'regolamento')
    )
    WHERE pa.workspace_id = v_workspace_id
      AND pa.condominium_id = NEW.condominium_id
      AND pa.legacy_id = NEW.legacy_id;
  ELSIF coalesce(NEW.data->>'role', '') <> 'Proprietario' THEN
    -- Unknown or missing qualifications must not retain any Portal grants.
    UPDATE public.portal_access pa
    SET permissions = '[]'::jsonb
    WHERE pa.workspace_id = v_workspace_id
      AND pa.condominium_id = NEW.condominium_id
      AND pa.legacy_id = NEW.legacy_id;
  END IF;

  -- A promotion to Proprietario deliberately does not add permissions.
  -- Existing grants are preserved; any expansion remains an explicit admin action.
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION private.restrict_portal_permissions_on_member_qualification() IS
  'Atomically removes Portal permissions not allowed by a condominium member qualification; tenant downgrades retain only ordinary payments, communications and regulations. SECURITY DEFINER is restricted to authenticated callers authorized for the condominium module or trusted service_role restore operations; the trigger only removes grants.';

REVOKE ALL ON FUNCTION private.restrict_portal_permissions_on_member_qualification()
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION private.restrict_portal_permissions_on_member_qualification()
  TO authenticated, service_role;

DROP TRIGGER IF EXISTS restrict_portal_permissions_on_member_qualification
  ON public.condominium_members;

CREATE TRIGGER restrict_portal_permissions_on_member_qualification
AFTER UPDATE OF data, legacy_id, condominium_id
ON public.condominium_members
FOR EACH ROW
EXECUTE FUNCTION private.restrict_portal_permissions_on_member_qualification();
