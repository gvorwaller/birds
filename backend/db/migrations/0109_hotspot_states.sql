-- td-84291f: Similar species can say which look-alikes are recorded in the
-- reader's state, so the species page needs the state its place is in.
--
-- Forecast's rule is used: the state most hotspots near the place are in (a
-- strict majority). eBird's hotspot lists name each hotspot's state
-- (subnational1Code), but only the coordinates were kept (0084/0085). The
-- lists that carried the codes live in ebird_cache for 48 hours at most; on
-- prod (2026-12-17) one such list was cached, against 519,690 official
-- hotspots in ebird_locations.
--
--  1. ebird_locations.subnational1_code: written by the official coordinate
--     writer from any hotspot list (the world catalog, the nearby lists).
--     NULL for observation-only rows and until a list names the hotspot.
--  2. A GiST index on the point of hotspots that have a state, for the
--     "hotspots within the page's distance" box (0098's pattern). Empty when
--     built: no row has a state yet.
--  3. hotspot_catalog.with_states: an 'ok' unit stored before this migration
--     kept no states, so it is due again (hotspot-coordinate-repair.ts). The
--     worker's next check queues the catalog run; the whole world took 2.5
--     minutes on 2026-12-11 (252 eBird requests).
--
-- Wrapped in one transaction by migrate_pg.sh. The new columns have constant
-- defaults (no table rewrite). A 5 s lock_timeout aborts the whole migration
-- (nothing applied, the deploy stops before the PM2 reload) rather than
-- queueing readers behind a long wait. Retry the deploy.
SET LOCAL lock_timeout = '5s';

ALTER TABLE ebird_locations
	ADD COLUMN subnational1_code text
		CONSTRAINT ebird_locations_subnational1_code_check
		CHECK (subnational1_code ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$');

CREATE INDEX ebird_locations_state_point_idx
	ON ebird_locations USING gist (point(lng, lat))
	WHERE subnational1_code IS NOT NULL;

ALTER TABLE hotspot_catalog
	ADD COLUMN with_states boolean NOT NULL DEFAULT false;
