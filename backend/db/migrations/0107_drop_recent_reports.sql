-- migrate: no-transaction
-- td-bb214e, release 2: drop the 14-day Latest-reports copy and its staging
-- table. Release 1 (deployed 2026-11-29, 3352ec0) never reads or writes either
-- (enforced by no-recent-tables.test.ts), and every county has republished
-- under it. Plan: docs/2026-11-28-latest-reports-from-records-plan-CC.md,
-- "Release 2".
--
-- Nothing else changes: external_load_chunks keeps 'recent' as an allowed
-- stored kind for old receipts.
--
-- external_stage_recent references external_loads, so dropping it also
-- removes that foreign key's triggers on external_loads and needs a lock
-- there. A plain DROP would queue behind a running publish and hold up every
-- reader of external_loads meanwhile. As in 0106, each try takes all the locks
-- at once with NOWAIT; a try that can't get them rolls back, sleeps a second
-- and tries again, so it never waits while holding a lock. After 60 failed
-- tries it raises and the deploy stops before PM2 reloads; running it again
-- finishes the work (it is idempotent).
DO $$
DECLARE
    tries int := 0;
    present text;
BEGIN
    LOOP
        SELECT string_agg(quote_ident(t), ', ') INTO present
          FROM unnest(ARRAY['external_recent_reports', 'external_stage_recent']) AS t
         WHERE to_regclass(t) IS NOT NULL;
        EXIT WHEN present IS NULL;
        BEGIN
            EXECUTE format('LOCK TABLE external_loads, %s IN ACCESS EXCLUSIVE MODE NOWAIT', present);
            EXECUTE format('DROP TABLE %s', present);
            EXIT;
        EXCEPTION WHEN lock_not_available THEN
            tries := tries + 1;
            IF tries >= 60 THEN
                RAISE EXCEPTION 'td-bb214e 0107: could not lock external_loads and the two recent tables after 60 tries; run the migration again';
            END IF;
        END;
        PERFORM pg_sleep(1);
    END LOOP;
END
$$;
