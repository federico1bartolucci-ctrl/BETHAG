-- Atomic and idempotent work closure. Kept in proposed-forward-migrations until reviewed and re-frozen.
CREATE UNIQUE INDEX IF NOT EXISTS condominium_work_events_closure_request_unique
  ON public.condominium_work_events (
    workspace_id,
    work_id,
    (data ->> 'closure_request_id')
  )
  WHERE event_type = 'Chiusura'
    AND data ? 'closure_request_id';

CREATE OR REPLACE FUNCTION public.close_condominium_work_with_history(
  p_workspace_id uuid,
  p_condominium_id uuid,
  p_work_id uuid,
  p_closure_request_id uuid,
  p_actual_end_date date
)
RETURNS TABLE (work_id uuid, event_id uuid)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
  v_status text;
  v_start_date date;
  v_work_id uuid;
  v_event_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  IF p_workspace_id IS NULL
    OR p_condominium_id IS NULL
    OR p_work_id IS NULL
    OR p_closure_request_id IS NULL
    OR p_actual_end_date IS NULL
  THEN
    RAISE EXCEPTION 'WORK_CLOSURE_ARGUMENTS_REQUIRED';
  END IF;

  -- The parent row is the serialization point for concurrent closure attempts.
  SELECT w.id, w.status, w.start_date
    INTO v_work_id, v_status, v_start_date
  FROM public.condominium_works AS w
  WHERE w.id = p_work_id
    AND w.workspace_id = p_workspace_id
    AND w.condominium_id = p_condominium_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'WORK_NOT_FOUND';
  END IF;

  -- Re-check after acquiring the lock: a retry with the same request ID
  -- returns the event created by the transaction that already committed.
  SELECT e.id
    INTO v_event_id
  FROM public.condominium_work_events AS e
  WHERE e.workspace_id = p_workspace_id
    AND e.condominium_id = p_condominium_id
    AND e.work_id = p_work_id
    AND e.event_type = 'Chiusura'
    AND e.data ->> 'closure_request_id' = p_closure_request_id::text
  LIMIT 1;

  IF FOUND THEN
    IF v_status <> 'Completato' THEN
      RAISE EXCEPTION 'WORK_CLOSURE_IDEMPOTENCY_INCONSISTENT';
    END IF;

    RETURN QUERY SELECT v_work_id, v_event_id;
    RETURN;
  END IF;

  IF v_start_date IS NOT NULL AND p_actual_end_date < v_start_date THEN
    RAISE EXCEPTION 'WORK_CLOSURE_BEFORE_START_DATE';
  END IF;

  IF v_status NOT IN ('Da programmare', 'Approvato', 'In corso', 'Sospeso') THEN
    RAISE EXCEPTION 'WORK_NOT_CLOSABLE';
  END IF;

  UPDATE public.condominium_works AS w
  SET status = 'Completato',
      progress_percent = 100,
      actual_end_date = p_actual_end_date,
      updated_at = now()
  WHERE w.id = p_work_id
    AND w.workspace_id = p_workspace_id
    AND w.condominium_id = p_condominium_id
    AND w.status IN ('Da programmare', 'Approvato', 'In corso', 'Sospeso')
  RETURNING w.id INTO v_work_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'WORK_NOT_CLOSABLE';
  END IF;

  INSERT INTO public.condominium_work_events (
    workspace_id,
    condominium_id,
    work_id,
    event_type,
    title,
    description,
    amount,
    data
  )
  VALUES (
    p_workspace_id,
    p_condominium_id,
    p_work_id,
    'Chiusura',
    'Intervento completato',
    'Intervento chiuso dopo verifica economica e documentale.',
    0,
    jsonb_build_object(
      'source', 'BETHAG',
      'closure_request_id', p_closure_request_id::text
    )
  )
  RETURNING id INTO v_event_id;

  RETURN QUERY SELECT v_work_id, v_event_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.close_condominium_work_with_history(uuid, uuid, uuid, uuid, date)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.close_condominium_work_with_history(uuid, uuid, uuid, uuid, date)
  TO authenticated;
