-- td-f5b8a3: a Field Guide list filtered to a place links each species to
-- eBird's own map of its sightings there (all years), where every point
-- opens its checklists. eBird's map takes a box; countries and states have
-- one (regions, 0047), counties do not. A county's box is the extent of its
-- saved hotspots, so each hotspot's county is kept like its state (0109).
--
--  1. ebird_locations.subnational2_code: written by the official coordinate
--     writer from any hotspot list (subnational2Code). NULL for
--     observation-only rows, for hotspots eBird files with no county, and
--     until a list names the hotspot. Every county code with loaded data on
--     prod (3,527, 2026-12-18) matches the CHECK.
--  2. An index on it for the county extent (min/max of its hotspots).
--  3. hotspot_catalog.with_counties: an 'ok' unit stored before this
--     migration kept no counties, so it is due again
--     (hotspot-coordinate-repair.ts). The worker's next check queues the
--     catalog run; the whole world took about 3 minutes on 2026-12-18
--     (252 eBird requests).
--
-- Wrapped in one transaction by migrate_pg.sh. The new columns have constant
-- defaults (no table rewrite). A 5 s lock_timeout aborts the whole migration
-- (nothing applied, the deploy stops before the PM2 reload) rather than
-- queueing readers behind a long wait. Retry the deploy.
SET LOCAL lock_timeout = '5s';

ALTER TABLE ebird_locations
	ADD COLUMN subnational2_code text
		CONSTRAINT ebird_locations_subnational2_code_check
		CHECK (subnational2_code ~ '^[A-Z]{2}-[A-Z0-9]{1,3}-[A-Z0-9]{1,6}$');

CREATE INDEX ebird_locations_county_idx
	ON ebird_locations (subnational2_code)
	WHERE subnational2_code IS NOT NULL;

ALTER TABLE hotspot_catalog
	ADD COLUMN with_counties boolean NOT NULL DEFAULT false;
