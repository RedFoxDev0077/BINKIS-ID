#!/usr/bin/env bash
# BINKIS ID loyalty sweeper. Runs every 15 minutes from /etc/cron.d/binkis-loyalty.
#
# Registering a figure earns its owner a Binkicoin. The award is written inside
# the claim transaction, so the point is never lost; it is handed to the store
# after the response, which means it can be late: the store was down, the
# request timed out, or the process died between the commit and the call.
# Nothing else would ever retry. This is what makes "late" bounded.
#
# Lives on the server rather than in the repository, like deploy.sh and
# backup.sh, so the key it reads never passes through GitHub. Documented in
# docs/RUNBOOK-ADDITIONS.md.
set -euo pipefail

ROOT=/opt/binkis-id
LOG=/var/log/binkis-loyalty.log

# The deploy lock, not a lock of its own. A deploy tears the stack down, which
# would kill a one-off container mid-delivery; and a half-second sweep is not
# worth making a deploy wait. Whoever gets there first wins, the other skips
# and the next run picks the work up.
exec 9>"$ROOT/.deploy.lock"
flock -n 9 || exit 0

set -a
. "$ROOT/.env"
set +a

cd "$ROOT/app"
OUT=$(docker compose --env-file "$ROOT/.env" run --rm --no-deps \
        -e LOYALTY_AWARD_URL -e LOYALTY_API_KEY \
        migrate node scripts/loyalty-awards.ts --send 2>&1) && RC=0 || RC=$?

# Quiet when there was nothing to do. This runs 96 times a day and a log that
# is all silence is a log nobody reads when it finally says something.
if [ "$RC" -eq 0 ] && printf '%s' "$OUT" | grep -q 'Sent: 0 paid, 0 failed'; then
  exit 0
fi

{
  printf '\n===== %s (exit %s) =====\n' "$(date -u '+%Y-%m-%d %H:%M:%S UTC')" "$RC"
  printf '%s\n' "$OUT" | grep -v -E '^ (Container|Network)'
} >> "$LOG"
