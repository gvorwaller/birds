-- td-bb214e cutover gate (read-only), step 5/6 baseline: run in ONE snapshot
-- right before deploy-to-DO.sh, together with the no-running-load check.
-- Save the output; reconciliation compares against it.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT count(*) AS running FROM external_loads WHERE status IN ('leased', 'staging');
SELECT id, status FROM external_loads ORDER BY id;
COMMIT;
