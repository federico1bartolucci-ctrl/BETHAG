-- Ensure every ledger row belongs to the workspace that owns its condominium.
-- The existing ledger-specific trigger validates optional references, but does not
-- validate the base workspace/condominium pair when those references are NULL.
DROP TRIGGER IF EXISTS trg_validate_scope_ledger_entries
  ON public.condominium_ledger_entries;

CREATE TRIGGER trg_validate_scope_ledger_entries
BEFORE INSERT OR UPDATE ON public.condominium_ledger_entries
FOR EACH ROW
EXECUTE FUNCTION public.validate_workspace_condominium_scope();
