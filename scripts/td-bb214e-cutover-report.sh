#!/usr/bin/env bash
# td-bb214e cutover report (read-only): the coverage and reclassification
# queries in ONE repeatable-read, read-only transaction on prod, so a
# concurrent publish can't mix two snapshots (CODEX1 code review round 2 F5).
# Uses BIRDS_DROPLET_SSH from .local/ops.env; never prints it.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.local/ops.env; set +a
{
  echo "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;"
  cat scripts/sql/td-bb214e-cutover-coverage.sql
  cat scripts/sql/td-bb214e-cutover-reclassified.sql
  echo "COMMIT;"
} | ssh -o BatchMode=yes "$BIRDS_DROPLET_SSH" "sudo -u postgres psql -p 5436 -d birds -X -A -F' | ' -v ON_ERROR_STOP=1 -f -"
