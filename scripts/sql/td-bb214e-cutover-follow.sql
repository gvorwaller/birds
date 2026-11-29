-- td-bb214e cutover gate (read-only), step 6 reconciliation, after every old
-- process has exited. $1 = every load id in the baseline, $2 = the ids that
-- were non-terminal there. Follows those, plus every id absent from the
-- baseline (a queue transaction still open at the baseline is caught here).
-- result.counts tells which release finished a load (CODEX1 code review round 2 F5):
-- a 'recent' key means the old app, a 'records' key without 'recent' release 1,
-- anything else (no result, no counts, neither key) stays unattributed.
-- A load already superseded at the first look was published, then replaced.
-- queued_blocker names why a queued load can't run (CODEX1 code review round 4 F2):
-- its source switched off, or no unrevoked connector token for it. Such a load
-- is reported while still queued, and re-read later.
SELECT l.id, l.source_id, l.region_code, l.status, l.origin, l.error, l.finished_at,
       l.result -> 'counts' AS counts,
       -- No positive attribution without its evidence (CODEX1 code review round 9 F1).
       CASE WHEN (l.result -> 'counts') ? 'recent' THEN 'old app'
            WHEN (l.result -> 'counts') ? 'records' THEN 'release 1'
       END AS finished_by,
       s.active AS source_active,
       (SELECT count(*) FROM external_connectors k WHERE k.source_id = l.source_id AND k.revoked_at IS NULL) AS usable_tokens,
       CASE WHEN l.status <> 'queued' THEN NULL
            WHEN NOT s.active THEN 'source switched off'
            WHEN NOT EXISTS (SELECT 1 FROM external_connectors k WHERE k.source_id = l.source_id AND k.revoked_at IS NULL)
              THEN 'no usable connector'
       END AS queued_blocker
  FROM external_loads l
  JOIN external_sources s ON s.id = l.source_id
 WHERE l.id = ANY($2::uuid[]) OR NOT (l.id = ANY($1::uuid[]))
 ORDER BY l.created_at, l.id;
