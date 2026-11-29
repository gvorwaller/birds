-- td-bb214e cutover gate (read-only): facts, never a cause. A current load's
-- recent rows whose record is present but whose taxon pair the source-wide
-- row now gives another species (or none, e.g. rank OTHER). external_taxa.load_id
-- is only the load that last published the pair, not the one that changed it.
SELECT x.source_id, x.region_code, x.upstream_taxon_id, x.canonical_name,
       x.species_code AS recent_species, t.species_code AS now_species, t.rank AS now_rank,
       lp.region_code AS last_published_by_county, count(*) AS recent_rows
  FROM external_places p
  JOIN external_recent_reports x ON x.source_id = p.source_id AND x.region_code = p.region_code AND x.load_id = p.load_id
  -- The record must be this load's own, with the recent row's own taxon pair
  -- (CODEX1 code review round 3 F2); otherwise it is missing or differing,
  -- which the coverage query reports instead.
  JOIN external_records r ON r.source_id = x.source_id AND r.region_code = x.region_code AND r.upstream_record_id = x.upstream_record_id
                         AND r.load_id = x.load_id AND r.upstream_taxon_id = x.upstream_taxon_id AND r.canonical_name = x.canonical_name
  JOIN external_taxa t ON t.source_id = r.source_id AND t.upstream_taxon_id = r.upstream_taxon_id AND t.canonical_name = r.canonical_name
  LEFT JOIN external_loads lp ON lp.id = t.load_id
 WHERE p.place_key = p.region_code
   AND t.species_code IS DISTINCT FROM x.species_code
 GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
 ORDER BY 1, 2, 3;
