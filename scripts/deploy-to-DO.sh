#!/usr/bin/env bash
# Deploy birds to the shared DigitalOcean droplet.
#
# Flow:
#   1. local pre-flight (clean tree, on main, pushed to origin)
#   2. (optional) push pending commits
#   3. SSH single-shot to the target in .local/ops.env (never the public domain):
#      a. git pull --ff-only
#      b. NODE_ENV=development npm ci   (devDeps needed for build)
#      c. npm run build
#      d. backend/db/migrate_pg.sh      (connects as birds_owner)
#      e. if deploy/nginx.conf checksum changed → copy + nginx -t + reload
#      f. pm2 startOrReload ecosystem.config.cjs --update-env
#      g. health-check: db==ok required; gallery_source is informational
#
# Idempotent: rerun is safe.
# Flags: --skip-push to redeploy current origin/main without new commits.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
OPS_ENV="${BIRDS_OPS_ENV:-${PROJECT_ROOT}/.local/ops.env}"
if [[ -f "${OPS_ENV}" ]]; then
  # shellcheck disable=SC1090
  source "${OPS_ENV}"
fi
DROPLET_SSH="${BIRDS_DROPLET_SSH:-}"
APP_DIR="/opt/birds"
PM2_APP="birds"
NGINX_CONF_SRC="deploy/nginx.conf"
NGINX_CONF_DST="/etc/nginx/sites-available/birds.gaylon.photos"
NGINX_LINK="/etc/nginx/sites-enabled/birds.gaylon.photos"
HEALTH_URL_INTERNAL="http://127.0.0.1:3003/api/health"
HEALTH_URL_PUBLIC="https://birds.gaylon.photos/api/health"

SKIP_PUSH=0
for arg in "$@"; do
  case "$arg" in
    --skip-push) SKIP_PUSH=1 ;;
    -h|--help)
      cat <<EOF
Usage: $0 [--skip-push]

Deploys current main to the configured droplet at ${APP_DIR}.
Bails if working tree is dirty or local main is behind origin/main.
EOF
      exit 0
      ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

say()  { printf '\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!!  %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[1;31mxx  %s\033[0m\n' "$*" >&2; exit 1; }

cd "${PROJECT_ROOT}"

[[ -n "${DROPLET_SSH}" ]] || die "Missing BIRDS_DROPLET_SSH. Define it in ${OPS_ENV}."

say "Local pre-flight"

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[[ "${CURRENT_BRANCH}" == "main" ]] || die "Not on main (on ${CURRENT_BRANCH}). Switch first."

if ! git diff-index --quiet HEAD --; then
  die "Working tree is dirty. Commit or stash before deploying."
fi
if [[ -n "$(git ls-files --others --exclude-standard)" ]]; then
  warn "Untracked files present (not blocking)."
fi

git fetch --quiet origin main

LOCAL_SHA="$(git rev-parse HEAD)"
REMOTE_SHA="$(git rev-parse origin/main)"

if [[ "${LOCAL_SHA}" != "${REMOTE_SHA}" ]]; then
  if [[ ${SKIP_PUSH} -eq 1 ]]; then
    die "Local and origin/main differ but --skip-push was passed."
  fi
  say "Pushing local main → origin"
  git push origin main
fi

# --- Remote deploy ----------------------------------------------------------
say "SSH configured droplet for remote deploy"

ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new \
    "${DROPLET_SSH}" \
    APP_DIR="${APP_DIR}" PM2_APP="${PM2_APP}" \
    NGINX_CONF_SRC="${NGINX_CONF_SRC}" NGINX_CONF_DST="${NGINX_CONF_DST}" \
    NGINX_LINK="${NGINX_LINK}" \
    HEALTH_URL_INTERNAL="${HEALTH_URL_INTERNAL}" \
    bash -se <<'REMOTE'
set -euo pipefail

# One birds deploy at a time, for the WHOLE remote run: checkout, install,
# build, migrations, nginx and the health gate (td-4acf1a, CODEX1 round 4).
# A second deploy stops here, before it touches anything. Released when this
# shell exits.
DEPLOY_LOCK="${DEPLOY_LOCK:-/run/lock/birds-deploy.lock}"
exec 9>"${DEPLOY_LOCK}"
if ! flock -n 9; then
  echo "!! another birds deploy is running; nothing changed. Try again when it finishes." >&2
  exit 1
fi

# >>> nginx helpers (the deploy-script simulation sources this block too)
# True when NGINX_LINK is a symlink to the birds conf. With the conf present,
# the link must open that same regular file; before a first install, its
# target (read relative to the link's own folder, as nginx does:
# ../sites-available/… is common) must name the conf (CODEX1 rounds 7–8).
nginx_link_is_ours() {
  [[ -L "${NGINX_LINK}" ]] || return 1
  local target
  target="$(readlink "${NGINX_LINK}")" || return 1
  # A directory-form target (…/, …/., …/..) is never the conf file, whatever
  # its last name says (CODEX1 round 8).
  case "${target}" in */ | */. | */.. | . | ..) return 1 ;; esac
  # With the conf in place, the link must open that very file (and, below,
  # by that very name: a hard-link alias would keep serving the old config
  # after the atomic replace, CODEX1 round 9).
  if [[ -e "${NGINX_CONF_DST}" ]]; then
    [[ -f "${NGINX_LINK}" && "${NGINX_LINK}" -ef "${NGINX_CONF_DST}" ]] || return 1
  fi
  # Its target, read relative to the link's folder, must name the conf.
  [[ "${target}" == /* ]] || target="$(dirname "${NGINX_LINK}")/${target}"
  local got_dir want_dir
  got_dir="$(cd "$(dirname "${target}")" 2>/dev/null && pwd -P)" || return 1
  want_dir="$(cd "$(dirname "${NGINX_CONF_DST}")" 2>/dev/null && pwd -P)" || return 1
  [[ "${got_dir}/$(basename "${target}")" == "${want_dir}/$(basename "${NGINX_CONF_DST}")" ]]
}
# <<< nginx helpers

# A failed or interrupted nginx step leaves its snapshot, recovery marker or
# staging file next to the birds conf. Stop HERE, before checkout, install,
# build or a database migration, so a retry can't change the schema and then
# stop short of restarting the app (CODEX1 round 5). The nginx block checks
# again under the same lock.
for f in "${NGINX_CONF_DST}.birds-recovery" "${NGINX_CONF_DST}.birds-prev" "${NGINX_CONF_DST}.birds-new" \
         "${NGINX_CONF_DST}.birds-restore" "${NGINX_CONF_DST}.birds-link-new"; do
  if [[ -e "${f}" || -L "${f}" ]]; then
    echo "!! ${f} is left over from an earlier deploy; nothing changed. Check nginx by hand first." >&2
    exit 1
  fi
done
# The installed conf and its enabled link must already be in a state the
# nginx step can work with; checked here too, before anything changes
# (CODEX1 round 6). The nginx block repeats these checks.
if [[ -L "${NGINX_CONF_DST}" ]] || { [[ -e "${NGINX_CONF_DST}" ]] && [[ ! -f "${NGINX_CONF_DST}" ]]; }; then
  echo "!! ${NGINX_CONF_DST} is not a regular file; nothing changed. Check it by hand." >&2
  exit 1
fi
if [[ -e "${NGINX_LINK}" || -L "${NGINX_LINK}" ]] && ! nginx_link_is_ours; then
  echo "!! ${NGINX_LINK} is not a symlink to ${NGINX_CONF_DST}; nothing changed. Check it by hand." >&2
  exit 1
fi

cd "${APP_DIR}"

echo "==> git pull --ff-only"
git pull --ff-only origin main

echo "==> npm ci (dev deps required for build)"
NODE_ENV=development npm ci --no-audit --no-fund

echo "==> build"
GIT_SHA="$(git rev-parse --short HEAD)" npm run build

echo "==> migrate DB"
./backend/db/migrate_pg.sh

# The birds nginx config, on a droplet SHARED with other sites (td-4acf1a,
# CODEX1 #8, code review #1 and re-reviews). A birds config that fails
# `nginx -t` or the reload must never stay installed: the next deploy would
# see a matching checksum and skip both, and the next reload by anyone would
# trip over it.
#   0. One deploy at a time: the deploy lock taken at the top of this
#      script is held throughout (CODEX1 round 4).
#   1. Preflight, changing nothing: the conf is a regular file or absent; the
#      enabled entry is a symlink to it or absent; no staging, snapshot or
#      recovery file is left over (one left means an earlier restore or
#      check failed, and someone must look).
#   2. Copy the source into staging and compare THAT copy with what's
#      installed, under the lock: what's compared is what gets installed.
#   3. Snapshot next to the conf (same filesystem), or on a first install,
#      write and verify the recovery marker; then arm the rollback BEFORE the
#      first change. It runs on any exit while armed: a failed step
#      under set -e, or an interruption (INT, TERM, HUP when ssh drops).
#   4. Rename the staged copy into place, so nginx never reads a half-written
#      file; a missing enabled link is made the same way.
#   5. Plain `nginx -t` (never -c: cs.md 2026-11-11), reload, disarm.
# The rollback checks every restore step and only then tests and reloads.
# Unless the restore AND its test AND its reload all succeed, it keeps the
# snapshot (or the first-install recovery marker) and prints where, so the
# next deploy stops until someone has looked. Even a deploy killed outright
# (no trap runs) leaves the snapshot or the marker behind for the same reason.
NGINX_SOURCE="${APP_DIR}/${NGINX_CONF_SRC}"
NGINX_SNAPSHOT="${NGINX_CONF_DST}.birds-prev"
NGINX_STAGE="${NGINX_CONF_DST}.birds-new"
NGINX_RESTORE="${NGINX_CONF_DST}.birds-restore"
NGINX_LINK_STAGE="${NGINX_CONF_DST}.birds-link-new"
NGINX_RECOVERY="${NGINX_CONF_DST}.birds-recovery"
NGINX_HAVE_SNAPSHOT=0
NGINX_INSTALLING=0
NGINX_LINK_CREATED=0
NGINX_MARKER_MADE=0
NGINX_ARMED=0

nginx_needs_a_person() {
  echo "!! $1" >&2
  if [[ "${NGINX_HAVE_SNAPSHOT}" == 1 ]]; then
    echo "!! the previous birds config is kept at ${NGINX_SNAPSHOT}" >&2
  else
    # The marker already exists (written and checked before the first
    # change); the reason is added if it can be.
    echo "$1" >> "${NGINX_RECOVERY}" 2>/dev/null || true
    echo "!! recovery marker: ${NGINX_RECOVERY}" >&2
  fi
  echo "!! fix ${NGINX_CONF_DST} and ${NGINX_LINK} by hand, check with a plain nginx -t, then remove the file above" >&2
}

nginx_rollback() {
  [[ "${NGINX_ARMED}" == 1 ]] || return 0
  NGINX_ARMED=0
  echo "!! nginx step failed or was interrupted; restoring the previous birds config" >&2
  local restored=1
  rm -f "${NGINX_STAGE}" "${NGINX_LINK_STAGE}" || restored=0
  if [[ "${NGINX_HAVE_SNAPSHOT}" == 1 ]]; then
    if ! { cp -p "${NGINX_SNAPSHOT}" "${NGINX_RESTORE}" && mv -f "${NGINX_RESTORE}" "${NGINX_CONF_DST}"; }; then
      restored=0
    fi
  elif [[ "${NGINX_INSTALLING}" == 1 ]]; then
    rm -f "${NGINX_CONF_DST}" || restored=0
  fi
  if [[ "${NGINX_LINK_CREATED}" == 1 ]]; then rm -f "${NGINX_LINK}" || restored=0; fi
  if [[ "${restored}" != 1 ]]; then
    nginx_needs_a_person "the restore itself failed; nginx was NOT tested or reloaded."
    return 0
  fi
  if ! nginx -t; then
    nginx_needs_a_person "nginx -t still fails after the restore; nginx was NOT reloaded."
    return 0
  fi
  if ! systemctl reload nginx; then
    nginx_needs_a_person "the reload after the restore failed."
    return 0
  fi
  if [[ "${NGINX_HAVE_SNAPSHOT}" == 1 ]]; then rm -f "${NGINX_SNAPSHOT}"; fi
  if [[ "${NGINX_MARKER_MADE}" == 1 ]]; then rm -f "${NGINX_RECOVERY}"; fi
}
nginx_on_exit() {
  local rc=$?
  nginx_rollback
  exit "${rc}"
}

# 1. Preflight.
if [[ ! -f "${NGINX_SOURCE}" ]]; then
  echo "!! ${NGINX_SOURCE} is missing; nothing changed." >&2
  exit 1
fi
if [[ -L "${NGINX_CONF_DST}" ]] || { [[ -e "${NGINX_CONF_DST}" ]] && [[ ! -f "${NGINX_CONF_DST}" ]]; }; then
  echo "!! ${NGINX_CONF_DST} is not a regular file; nothing changed. Check it by hand." >&2
  exit 1
fi
if [[ -e "${NGINX_LINK}" || -L "${NGINX_LINK}" ]]; then
  if ! nginx_link_is_ours; then
    echo "!! ${NGINX_LINK} is not a symlink to ${NGINX_CONF_DST}; nothing changed. Check it by hand." >&2
    exit 1
  fi
  NGINX_LINK_OK=1
else
  NGINX_LINK_OK=0
fi
for f in "${NGINX_RECOVERY}" "${NGINX_SNAPSHOT}" "${NGINX_STAGE}" "${NGINX_RESTORE}" "${NGINX_LINK_STAGE}"; do
  if [[ -e "${f}" || -L "${f}" ]]; then
    echo "!! ${f} is left over from an earlier run; nothing changed. Check it by hand." >&2
    exit 1
  fi
done

# 2. Stage the source and compare the staged copy with what's installed.
if ! cp "${NGINX_SOURCE}" "${NGINX_STAGE}"; then
  rm -f "${NGINX_STAGE}"
  echo "!! could not stage ${NGINX_SOURCE}; nothing changed." >&2
  exit 1
fi
NGINX_SUM_NEW="$(sha256sum "${NGINX_STAGE}" | awk '{print $1}')"
NGINX_SUM_INSTALLED="absent"
if [[ -f "${NGINX_CONF_DST}" ]]; then
  NGINX_SUM_INSTALLED="$(sha256sum "${NGINX_CONF_DST}" | awk '{print $1}')"
fi
if [[ "${NGINX_SUM_NEW}" != "${NGINX_SUM_INSTALLED}" ]]; then
  echo "==> nginx config changed; installing, testing and reloading"
  NGINX_INSTALLING=1
else
  rm -f "${NGINX_STAGE}"
  if [[ "${NGINX_LINK_OK}" == 0 ]]; then
    echo "==> nginx config unchanged, but its enabled link is missing; restoring the link"
  else
    echo "==> nginx config unchanged"
  fi
fi

if [[ "${NGINX_INSTALLING}" == 1 || "${NGINX_LINK_OK}" == 0 ]]; then
  # 3. Snapshot, then arm.
  if [[ -f "${NGINX_CONF_DST}" ]]; then
    if ! cp -p "${NGINX_CONF_DST}" "${NGINX_SNAPSHOT}"; then
      rm -f "${NGINX_SNAPSHOT}" "${NGINX_STAGE}"
      echo "!! could not snapshot ${NGINX_CONF_DST}; nothing changed." >&2
      exit 1
    fi
    NGINX_HAVE_SNAPSHOT=1
  else
    # First install: nothing to snapshot, so a marker stands in for it, made
    # and checked before anything live changes.
    if ! { printf 'birds nginx first install started %s; not finished or not rolled back cleanly\n' "$(date -u +%FT%TZ)" > "${NGINX_RECOVERY}" && [[ -s "${NGINX_RECOVERY}" ]]; }; then
      rm -f "${NGINX_RECOVERY}" "${NGINX_STAGE}"
      echo "!! could not write ${NGINX_RECOVERY}; nothing changed." >&2
      exit 1
    fi
    NGINX_MARKER_MADE=1
  fi
  trap nginx_on_exit EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  NGINX_ARMED=1
  # 4. Rename into place.
  if [[ "${NGINX_INSTALLING}" == 1 ]]; then
    mv -f "${NGINX_STAGE}" "${NGINX_CONF_DST}"
  fi
  if [[ "${NGINX_LINK_OK}" == 0 ]]; then
    ln -s "${NGINX_CONF_DST}" "${NGINX_LINK_STAGE}"
    NGINX_LINK_CREATED=1
    mv -T "${NGINX_LINK_STAGE}" "${NGINX_LINK}"
  fi
  # 5. Test and reload; any failure exits, and the EXIT trap restores.
  nginx -t
  systemctl reload nginx
  NGINX_ARMED=0
  trap - EXIT INT TERM HUP
  if [[ "${NGINX_HAVE_SNAPSHOT}" == 1 ]]; then rm -f "${NGINX_SNAPSHOT}"; fi
  if [[ "${NGINX_MARKER_MADE}" == 1 ]]; then rm -f "${NGINX_RECOVERY}"; fi
fi

echo "==> pm2 (startOrReload from ecosystem config)"
pm2 startOrReload ecosystem.config.cjs --update-env
pm2 save

# Health gate: db AND worker must be ok (a dead worker means loads queue
# silently forever — that must fail the deploy loudly). Worker needs a boot +
# first heartbeat, so the loop runs longer than the old db-only gate.
echo "==> pm2 process check"
if ! pm2 jlist | grep -q '"name":"birds-worker"'; then
  echo "!! birds-worker missing from pm2 process list" >&2
  exit 1
fi
# The sightings connectors (external sources: Norway, Sweden td-99eebf) idle
# without their secrets, so each must always be present and online. Present is
# not enough: each must stay online for 35 s, past PM2's min_uptime of 30 s
# (ecosystem.config.cjs), within 90 s, and BOTH must pass in the same pm2
# sample (one resetting while the other is up is a failure). pm2 can print
# warnings such as "[PM2][WARN] …" before the JSON, so the list is the first
# "[" from which the rest parses as a JSON array. Prints "<status> <uptime>
# <detail>": online and the smallest uptime only when every connector is online.
connector_state() {
  pm2 jlist | node -e '
    const NAMES = ["birds-connector-artsobs", "birds-connector-artportalen"];
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      let list = null;
      for (let i = s.indexOf("["); i >= 0 && !list; i = s.indexOf("[", i + 1)) {
        try {
          const v = JSON.parse(s.slice(i));
          if (Array.isArray(v)) list = v;
        } catch {}
      }
      if (!list) return console.log("unreadable 0 -");
      const rows = NAMES.map((name) => {
        const p = list.find((x) => x && x.name === name);
        if (!p || !p.pm2_env) return { name, status: "missing", up: 0 };
        const status = String(p.pm2_env.status).replace(/\s+/g, "_");
        // A start time that is missing, zero, not a number or in the future is
        // not proof of uptime (CODEX1 R10): null would read as 1970.
        const started = p.pm2_env.pm_uptime;
        const sane = typeof started === "number" && Number.isFinite(started) && started > 0 && started <= Date.now();
        if (status === "online" && !sane) return { name, status: "bad_uptime", up: 0 };
        const up = status === "online" ? Math.floor((Date.now() - started) / 1000) : 0;
        return { name, status, up };
      });
      const bad = rows.find((r) => r.status !== "online");
      const detail = rows.map((r) => `${r.name.replace("birds-connector-", "")}=${r.status}:${r.up}`).join(",");
      console.log(bad ? `${bad.status} 0 ${detail}` : `online ${Math.min(...rows.map((r) => r.up))} ${detail}`);
    });'
}
conn_ok=0
for i in $(seq 1 18); do
  read -r conn_status conn_up conn_detail < <(connector_state || echo "unreadable 0 -")
  if [[ "${conn_status}" == "online" && "${conn_up}" -ge 35 ]]; then
    echo "==> sightings connectors online (${conn_detail})"
    conn_ok=1
    break
  fi
  sleep 5
done
if [[ "${conn_ok}" != 1 ]]; then
  echo "!! sightings connectors not staying online (${conn_detail:-status=${conn_status:-?}})" >&2
  exit 1
fi

echo "==> health check (internal)"
for i in $(seq 1 12); do
  body=$(curl -fsS "${HEALTH_URL_INTERNAL}" || true)
  if [[ -n "${body}" ]]; then
    echo "${body}"
    db=$(printf '%s' "${body}" | sed -n 's/.*"db":"\([^"]*\)".*/\1/p')
    worker=$(printf '%s' "${body}" | sed -n 's/.*"worker":"\([^"]*\)".*/\1/p')
    if [[ "${db}" == "ok" && "${worker}" == "ok" ]]; then
      echo "==> health OK (db=${db} worker=${worker})"
      # Hotspot search index (td-877997): the web process builds it at startup;
      # wait for it so the first search after the deploy does not. A slow
      # build only warns; searches still work (the first one waits for it).
      echo "==> waiting for the hotspot search index"
      for j in $(seq 1 36); do
        state=$(curl -fsS "${HEALTH_URL_INTERNAL}" | sed -n 's/.*"hub_index":"\([^"]*\)".*/\1/p' || true)
        if [[ "${state}" == "ready" ]]; then
          echo "==> hotspot search index ready (~$(( (j - 1) * 5 )) s after health OK)"
          exit 0
        fi
        sleep 5
      done
      echo "!! hotspot search index not ready after 180 s (state=${state:-?}); searches will build it" >&2
      exit 0
    fi
  fi
  sleep 5
done

echo "!! health check failed (db=${db:-?} worker=${worker:-?})" >&2
exit 1
REMOTE

say "Deploy complete."
say "Public health (if DNS is up): curl ${HEALTH_URL_PUBLIC}"
