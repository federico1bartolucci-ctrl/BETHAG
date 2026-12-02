-- Proposed forward migration; outside the frozen canonical migration chain.
-- Serialize concurrent SAL sequence edits on the parent work row and validate
-- neighbours after the lock is acquired. Do not deploy without a new reviewed
-- migration freeze, exact SQL hash approval, and the normal cutover gates.
CREATE OR REPLACE FUNCTION public.validate_condominium_work_progress_sequence()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_work record;
  v_previous record;
  v_next record;
  v_existing_id uuid;
  v_excluded_id uuid;
  v_previous_no integer;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.work_id IS DISTINCT FROM OLD.work_id THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'Non è consentito spostare un SAL tra interventi';
  END IF;

  -- progress_no is the immutable sequence key for an existing milestone.
  -- Renumbering one persisted row would leave a gap even if its new neighbours
  -- happened to satisfy the date and percentage checks below.
  IF TG_OP = 'UPDATE' AND NEW.progress_no IS DISTINCT FROM OLD.progress_no THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'Non è consentito modificare il numero di un SAL esistente';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_excluded_id := OLD.id;
  ELSE
    v_excluded_id := NULL;
  END IF;

  -- The parent row is the serialization point for every SAL write on a work.
  SELECT workspace_id, condominium_id, start_date, expected_end_date
    INTO v_work
  FROM public.condominium_works
  WHERE id = NEW.work_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '23503',
      MESSAGE = 'Lavoro collegato al SAL non trovato';
  END IF;

  IF NEW.workspace_id IS DISTINCT FROM v_work.workspace_id
     OR NEW.condominium_id IS DISTINCT FROM v_work.condominium_id THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'SAL non coerente con workspace e condominio del lavoro';
  END IF;

  IF NEW.progress_no IS NULL OR NEW.progress_no < 1 THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'Il numero del SAL deve essere un intero maggiore o uguale a 1';
  END IF;

  IF NEW.progress_date IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'La data del SAL è obbligatoria';
  END IF;

  IF NEW.percentage IS NULL OR NEW.percentage < 0 OR NEW.percentage > 100 THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'La percentuale del SAL deve essere compresa tra 0 e 100';
  END IF;

  IF v_work.start_date IS NOT NULL AND NEW.progress_date < v_work.start_date THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'La data del SAL non può essere precedente alla data di inizio del lavoro';
  END IF;

  IF v_work.expected_end_date IS NOT NULL AND NEW.progress_date > v_work.expected_end_date THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'La data del SAL supera la data di fine prevista del lavoro';
  END IF;

  -- INSERT ... ON CONFLICT may be an edit of an existing progress number.
  -- Apply the consecutive-number rule only when this is a genuinely new row.
  IF TG_OP = 'INSERT' THEN
    SELECT id
      INTO v_existing_id
    FROM public.condominium_work_progress
    WHERE workspace_id = NEW.workspace_id
      AND condominium_id = NEW.condominium_id
      AND work_id = NEW.work_id
      AND progress_no = NEW.progress_no
    LIMIT 1;

    IF NOT FOUND THEN
      SELECT progress_no
        INTO v_previous_no
      FROM public.condominium_work_progress
      WHERE workspace_id = NEW.workspace_id
        AND condominium_id = NEW.condominium_id
        AND work_id = NEW.work_id
        AND progress_no < NEW.progress_no
      ORDER BY progress_no DESC
      LIMIT 1;

      IF FOUND THEN
        IF NEW.progress_no <> v_previous_no + 1 THEN
          RAISE EXCEPTION USING ERRCODE = '23514',
            MESSAGE = 'La numerazione dei SAL deve essere progressiva';
        END IF;
      ELSIF NEW.progress_no <> 1 THEN
        RAISE EXCEPTION USING ERRCODE = '23514',
          MESSAGE = 'Il primo SAL deve essere numerato 1';
      END IF;
    END IF;
  END IF;

  SELECT progress_no, progress_date, percentage
    INTO v_previous
  FROM public.condominium_work_progress
  WHERE workspace_id = NEW.workspace_id
    AND condominium_id = NEW.condominium_id
    AND work_id = NEW.work_id
    AND id IS DISTINCT FROM v_excluded_id
    AND progress_no < NEW.progress_no
  ORDER BY progress_no DESC
  LIMIT 1;

  IF FOUND THEN
    IF NEW.progress_date < v_previous.progress_date THEN
      RAISE EXCEPTION USING ERRCODE = '23514',
        MESSAGE = 'La data del SAL non può essere precedente a quella del SAL precedente';
    END IF;
    IF NEW.percentage + 0.000001 < v_previous.percentage THEN
      RAISE EXCEPTION USING ERRCODE = '23514',
        MESSAGE = 'La percentuale del SAL non può essere inferiore a quella del SAL precedente';
    END IF;
  END IF;

  SELECT progress_no, progress_date, percentage
    INTO v_next
  FROM public.condominium_work_progress
  WHERE workspace_id = NEW.workspace_id
    AND condominium_id = NEW.condominium_id
    AND work_id = NEW.work_id
    AND id IS DISTINCT FROM v_excluded_id
    AND progress_no > NEW.progress_no
  ORDER BY progress_no
  LIMIT 1;

  IF FOUND THEN
    IF NEW.progress_date > v_next.progress_date THEN
      RAISE EXCEPTION USING ERRCODE = '23514',
        MESSAGE = 'La data del SAL non può essere successiva a quella del SAL seguente';
    END IF;
    IF NEW.percentage - 0.000001 > v_next.percentage THEN
      RAISE EXCEPTION USING ERRCODE = '23514',
        MESSAGE = 'La percentuale del SAL non può essere superiore a quella del SAL seguente';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_condominium_work_progress_sequence()
FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS validate_condominium_work_progress_sequence
ON public.condominium_work_progress;

CREATE TRIGGER validate_condominium_work_progress_sequence
BEFORE INSERT OR UPDATE OF workspace_id, condominium_id, work_id, progress_no, progress_date, percentage
ON public.condominium_work_progress
FOR EACH ROW
EXECUTE FUNCTION public.validate_condominium_work_progress_sequence();

COMMENT ON FUNCTION public.validate_condominium_work_progress_sequence()
IS 'Serializes SAL sequence writes by locking the parent work and validating chronological and cumulative neighbour invariants.';


-- Parent edits must not invalidate SAL rows that were valid when they were written.
-- The child trigger locks this same parent row, so parent edits and SAL writes
-- serialize on one row and cannot pass each other using stale snapshots.
CREATE OR REPLACE FUNCTION public.validate_condominium_work_progress_parent_update()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NEW.start_date IS NOT DISTINCT FROM OLD.start_date
     AND NEW.expected_end_date IS NOT DISTINCT FROM OLD.expected_end_date
     AND NEW.workspace_id IS NOT DISTINCT FROM OLD.workspace_id
     AND NEW.condominium_id IS NOT DISTINCT FROM OLD.condominium_id THEN
    RETURN NEW;
  END IF;

  IF NEW.start_date IS NOT NULL
     AND NEW.expected_end_date IS NOT NULL
     AND NEW.start_date > NEW.expected_end_date THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'La data di inizio del lavoro non può essere successiva alla fine prevista';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.condominium_work_progress
    WHERE work_id = NEW.id
      AND (
        workspace_id IS DISTINCT FROM NEW.workspace_id
        OR condominium_id IS DISTINCT FROM NEW.condominium_id
      )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'Il lavoro non può cambiare workspace o condominio mentre esistono SAL collegati';
  END IF;

  IF NEW.start_date IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.condominium_work_progress
    WHERE work_id = NEW.id
      AND progress_date < NEW.start_date
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'La nuova data di inizio del lavoro renderebbe precedente un SAL esistente';
  END IF;

  IF NEW.expected_end_date IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.condominium_work_progress
    WHERE work_id = NEW.id
      AND progress_date > NEW.expected_end_date
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'La nuova data di fine prevista escluderebbe un SAL esistente';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_condominium_work_progress_parent_update()
FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS validate_condominium_work_progress_parent_update
ON public.condominium_works;

CREATE TRIGGER validate_condominium_work_progress_parent_update
BEFORE UPDATE OF workspace_id, condominium_id, start_date, expected_end_date
ON public.condominium_works
FOR EACH ROW
EXECUTE FUNCTION public.validate_condominium_work_progress_parent_update();

COMMENT ON FUNCTION public.validate_condominium_work_progress_parent_update()
IS 'Prevents work date or scope edits from invalidating existing SAL rows; parent edits serialize with SAL writes on the same work row.';
