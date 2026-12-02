-- Enforce the ledger workspace/condominium pair independently of optional references.
-- SECURITY DEFINER is required because an accounting collaborator may manage ledger
-- entries without having SELECT access to the condominiums module. The function uses
-- an empty search_path, schema-qualified relations, and retains service_role-only EXECUTE.
CREATE OR REPLACE FUNCTION public.validate_condominium_ledger_scope()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ws uuid;
  v_cond uuid;
  v_ref_ws uuid;
  v_ref_cond uuid;
begin
  select workspace_id, condominium_id
    into v_ws, v_cond
  from public.condominiums
  where id = new.condominium_id;

  if not found then
    raise exception 'Il condominio indicato non esiste';
  end if;

  if v_ws is distinct from new.workspace_id then
    raise exception 'Record e condominio devono appartenere allo stesso workspace';
  end if;

  if new.fiscal_year_id is not null then
    select workspace_id, condominium_id into v_ws, v_cond
    from public.condominium_fiscal_years where id=new.fiscal_year_id;
    if not found then
      raise exception 'L''esercizio contabile indicato non esiste';
    end if;
    if v_ws <> new.workspace_id or v_cond <> new.condominium_id then
      raise exception 'Il movimento e l''esercizio contabile devono appartenere allo stesso workspace e condominio';
    end if;
  end if;

  if new.unit_id is not null then
    select workspace_id, condominium_id into v_ref_ws, v_ref_cond
    from public.condominium_units where id=new.unit_id;
    if not found or v_ref_ws <> new.workspace_id or v_ref_cond <> new.condominium_id then
      raise exception 'L''unità collegata al movimento deve appartenere allo stesso workspace e condominio';
    end if;
  end if;

  if new.member_id is not null then
    select c.workspace_id, m.condominium_id into v_ref_ws, v_ref_cond
    from public.condominium_members m
    join public.condominiums c on c.id=m.condominium_id
    where m.id=new.member_id;
    if not found or v_ref_ws <> new.workspace_id or v_ref_cond <> new.condominium_id then
      raise exception 'Il condòmino collegato al movimento deve appartenere allo stesso workspace e condominio';
    end if;
  end if;

  if new.supplier_id is not null then
    select workspace_id, condominium_id into v_ref_ws, v_ref_cond
    from public.suppliers where id=new.supplier_id;
    if not found or v_ref_ws <> new.workspace_id or v_ref_cond is distinct from new.condominium_id then
      raise exception 'Il fornitore collegato al movimento deve appartenere allo stesso workspace e condominio';
    end if;
  end if;

  if new.document_id is not null then
    select workspace_id, condominium_id into v_ref_ws, v_ref_cond
    from public.documents where id=new.document_id;
    if not found or v_ref_ws <> new.workspace_id or v_ref_cond is distinct from new.condominium_id then
      raise exception 'Il documento collegato al movimento deve appartenere allo stesso workspace e condominio';
    end if;
  end if;

  return new;
end
$function$;

REVOKE ALL ON FUNCTION public.validate_condominium_ledger_scope() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_condominium_ledger_scope() TO service_role;
