-- migrate: no-transaction
-- td-bb214e, release 1: the species card's Latest reports reads every stored
-- report (external_records) instead of the 14-day external_recent_reports
-- copy. Plan: docs/2026-11-28-latest-reports-from-records-plan-CC.md.
--
-- This release stops reading and writing external_recent_reports and
-- external_stage_recent; release 2 drops them. Until then this migration only:
--   1. drops external_recent_reports' two foreign keys (to external_places and
--      external_loads), so its now-unmaintained rows can never block a place or
--      load delete in release 1's publish;
--   2. adds external_loads.pins_checked: a load's exact points may be shown.
--      Release 1's finish sets it. Existing done loads get it when none of
--      their recent rows was marked generalized (the old reader hid that
--      row's point; the records table carries no such flag). A load the old
--      app publishes after this migration, during the handoff, keeps false,
--      so its card shows no exact points until the county reloads.
--
-- None of this can make a statement the still-running old app sends fail:
-- dropping a constraint only removes failure modes, and the old app never
-- names the defaulted column. The old app's publish locks external_loads and
-- later deletes from external_recent_reports; a plain DROP CONSTRAINT would
-- lock in the opposite order. So everything runs in one DO block whose tries
-- are subtransactions that take all three table locks at once with NOWAIT: a
-- try that can't get them rolls back (releasing anything it took), sleeps a
-- second and tries again. It never waits while holding a lock, so it can't
-- deadlock. After 60 failed tries it raises and the deploy stops before PM2
-- reloads; running it again finishes the work (every step is idempotent).
DO $$
DECLARE
    tries int := 0;
    fk record;
BEGIN
    LOOP
        BEGIN
            LOCK TABLE external_loads, external_places, external_recent_reports IN ACCESS EXCLUSIVE MODE NOWAIT;

            -- Found by referenced relation, not by name.
            FOR fk IN
                SELECT conname FROM pg_constraint
                 WHERE conrelid = 'external_recent_reports'::regclass AND contype = 'f'
                   AND confrelid IN ('external_places'::regclass, 'external_loads'::regclass)
            LOOP
                EXECUTE format('ALTER TABLE external_recent_reports DROP CONSTRAINT %I', fk.conname);
            END LOOP;

            IF NOT EXISTS (
                SELECT 1 FROM pg_attribute
                 WHERE attrelid = 'external_loads'::regclass AND attname = 'pins_checked' AND NOT attisdropped
            ) THEN
                ALTER TABLE external_loads ADD COLUMN pins_checked BOOLEAN NOT NULL DEFAULT false;
                UPDATE external_loads l SET pins_checked = true
                 WHERE l.status IN ('done', 'superseded')
                   AND NOT EXISTS (SELECT 1 FROM external_recent_reports r WHERE r.load_id = l.id AND r.generalized);
            END IF;
            EXIT;
        EXCEPTION WHEN lock_not_available THEN
            tries := tries + 1;
            IF tries >= 60 THEN
                RAISE EXCEPTION 'td-bb214e 0106: could not lock external_loads, external_places and external_recent_reports after 60 tries; run the migration again';
            END IF;
        END;
        PERFORM pg_sleep(1);
    END LOOP;
END
$$;
