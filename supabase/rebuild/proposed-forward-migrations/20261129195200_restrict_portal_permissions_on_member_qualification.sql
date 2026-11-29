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
  IF coalesce(auth.jwt()->>'role', '') <> 'service_role'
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
