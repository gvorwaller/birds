-- td-bb214e cutover gate (read-only): one row per currently published county.
-- Plan: docs/2026-11-28-latest-reports-from-records-plan-CC.md → "Cutover gate".
-- Coverage kind follows src/lib/external-coverage.ts. Every count must be 0
-- for a clean county; an 'invalid' coverage is reported as unverifiable.
-- After the reload, run it with the reclassification query in ONE read-only
-- repeatable-read transaction: scripts/td-bb214e-cutover-report.sh.
WITH pub AS (
  -- pins_checked arrives with 0106; read through to_jsonb so the check also runs before it.
  SELECT p.source_id, p.region_code, l.id AS load_id, l.window_start, l.window_end, (to_jsonb(l) ->> 'pins_checked')::boolean AS pins_checked,
         (l.retrieved_at AT TIME ZONE 'UTC')::date AS retrieval_day,
         (l.finished_at AT TIME ZONE 'UTC')::date AS finish_day,
         l.retrieved_at IS NULL OR l.finished_at IS NULL AS no_times,
         l.source_snapshot ? 'through' AND jsonb_typeof(l.source_snapshot -> 'through') <> 'null' AS has_through,
         l.source_snapshot ->> 'through' AS through_txt
    FROM external_places p
    JOIN external_loads l ON l.id = p.load_id
   WHERE p.place_key = p.region_code
),
cov AS (
  SELECT pub.*, LEAST(retrieval_day, finish_day) AS ceiling,
         CASE
           WHEN no_times THEN 'invalid'
           WHEN has_through THEN
             CASE WHEN through_txt ~ '^\d{4}-\d{2}-\d{2}$' AND pg_input_is_valid(through_txt, 'date')
                       AND window_end < through_txt::date AND through_txt::date <= LEAST(retrieval_day, finish_day)
                  THEN 'through' ELSE 'invalid' END
           WHEN window_end < LEAST(retrieval_day, finish_day) THEN 'omitted'
           ELSE 'invalid'
         END AS kind
    FROM pub
),
c AS (
  SELECT cov.*, CASE WHEN kind = 'through' THEN through_txt::date WHEN kind = 'omitted' THEN ceiling END AS coverage_end FROM cov
)
SELECT c.source_id, c.region_code, c.load_id, c.kind AS coverage, c.coverage_end, c.pins_checked,
  (SELECT count(*) FROM external_records r WHERE r.source_id = c.source_id AND r.region_code = c.region_code AND r.load_id = c.load_id) AS records,
  -- Records of the county from any other load: never evidence (CODEX1 code review round 2 F2).
  (SELECT count(*) FROM external_records r WHERE r.source_id = c.source_id AND r.region_code = c.region_code AND r.load_id <> c.load_id) AS foreign_load_records,
  CASE WHEN c.kind = 'invalid' THEN NULL ELSE
    (SELECT count(*) FROM external_records r WHERE r.source_id = c.source_id AND r.region_code = c.region_code AND r.load_id = c.load_id
        AND (r.observed_on < c.window_start OR r.observed_on > c.coverage_end)) END AS records_outside_coverage,
  (SELECT count(*) FROM external_taxon_month tm
     WHERE tm.source_id = c.source_id AND tm.region_code = c.region_code AND tm.place_key = tm.region_code
       AND tm.reports > (SELECT count(*) FROM external_records r
                          WHERE r.source_id = tm.source_id AND r.region_code = tm.region_code AND r.load_id = c.load_id
                            AND r.upstream_taxon_id = tm.upstream_taxon_id AND r.canonical_name = tm.canonical_name
                            AND r.observed_on BETWEEN c.window_start AND c.window_end
                            AND extract(month FROM r.observed_on) = tm.month)) AS short_cells,
  (SELECT count(*) FROM external_place_month_totals t
     WHERE t.source_id = c.source_id AND t.place_key = c.region_code
       AND t.reports - t.unkeyed > (SELECT count(*) FROM external_records r
                                      JOIN external_taxa x ON x.source_id = r.source_id AND x.upstream_taxon_id = r.upstream_taxon_id
                                                          AND x.canonical_name = r.canonical_name AND x.rank <> 'OTHER'
                                     WHERE r.source_id = c.source_id AND r.region_code = c.region_code AND r.load_id = c.load_id
                                       AND r.observed_on BETWEEN c.window_start AND c.window_end
                                       AND extract(month FROM r.observed_on) = t.month)) AS short_county_months,
  (SELECT count(*) FROM external_place_month_totals t
     WHERE t.source_id = c.source_id AND t.place_key = c.region_code
       AND t.reports - t.unkeyed < (SELECT COALESCE(sum(m.reports - m.unkeyed), 0) FROM external_place_month_totals m
                                     WHERE m.source_id = c.source_id AND m.region_code = c.region_code
                                       AND m.place_key <> m.region_code AND m.month = t.month)) AS municipal_over_county,
  -- Municipal cells above the county cell of the same pair and month, a missing
  -- county cell counting 0, as finish refuses (CODEX1 code review round 2 F3).
  (SELECT count(*) FROM (
     SELECT m.upstream_taxon_id, m.canonical_name, m.month, sum(m.reports) AS r
       FROM external_taxon_month m
      WHERE m.source_id = c.source_id AND m.region_code = c.region_code AND m.place_key <> m.region_code
      GROUP BY 1, 2, 3) mc
     WHERE mc.r > COALESCE((SELECT k.reports FROM external_taxon_month k
                             WHERE k.source_id = c.source_id AND k.place_key = c.region_code
                               AND k.upstream_taxon_id = mc.upstream_taxon_id AND k.canonical_name = mc.canonical_name
                               AND k.month = mc.month), 0)) AS municipal_cells_over_county,
  (SELECT count(*) FROM external_recent_reports x WHERE x.load_id = c.load_id AND x.generalized) AS generalized_recent,
  -- Parity with this load's own recent rows (release 1 keeps older loads' rows on purpose),
  -- against this load's records only (CODEX1 code review round 2 F1–F2).
  (SELECT count(*) FROM external_recent_reports x
     WHERE x.load_id = c.load_id
       AND NOT EXISTS (SELECT 1 FROM external_records r
                        WHERE r.source_id = x.source_id AND r.region_code = x.region_code
                          AND r.upstream_record_id = x.upstream_record_id AND r.load_id = c.load_id)) AS recent_missing,
  (SELECT count(*) FROM external_recent_reports x
     JOIN external_records r ON r.source_id = x.source_id AND r.region_code = x.region_code
                            AND r.upstream_record_id = x.upstream_record_id AND r.load_id = c.load_id
     JOIN external_places rp ON rp.source_id = r.source_id AND rp.place_key = r.place_key
     WHERE x.load_id = c.load_id
       AND (r.upstream_taxon_id, r.canonical_name, r.place_key, r.observed_on, r.lat, r.lon, r.uncertainty_m, r.count, r.record_url,
            COALESCE(r.locality, rp.name))
           IS DISTINCT FROM
           (x.upstream_taxon_id, x.canonical_name, x.place_key, x.observed_on, x.lat, x.lon, x.uncertainty_m, x.count, x.record_url,
            x.locality)) AS recent_differing
FROM c
ORDER BY c.source_id, c.region_code;
