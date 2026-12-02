-- Make the consumption-reading upsert key treat optional NULL period bounds as equal.
-- PostgreSQL's default unique-index semantics treat NULL values as distinct, so the
-- existing ON CONFLICT target can insert duplicates when period_start or period_end is NULL.
--
-- Keep the index replacement in one DO statement. If existing rows collide under
-- NULLS NOT DISTINCT, the whole block rolls back and the original index remains intact.
DO $migration$
BEGIN
  EXECUTE $create_index$
    CREATE UNIQUE INDEX condominium_consumption_readings_unique_nnd_idx
    ON public.condominium_consumption_readings USING btree
      (workspace_id, condominium_id, fiscal_year_id, unit_id, service_type, meter_code, period_start, period_end)
    NULLS NOT DISTINCT
  $create_index$;

  EXECUTE 'DROP INDEX public.condominium_consumption_readings_unique_idx';
  EXECUTE 'ALTER INDEX public.condominium_consumption_readings_unique_nnd_idx RENAME TO condominium_consumption_readings_unique_idx';
END
$migration$;
