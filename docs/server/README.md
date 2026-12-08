# Reference copies of what runs on the server

The scripts the VPS runs on a schedule live on the VPS, not in this repository.
`deploy.sh` is pinned there by a forced command in `authorized_keys`, so
somebody who can push to this repository still cannot change what the deploy
key executes. `backup.sh` and `loyalty-sweep.sh` follow the same shape, and
they read `/opt/binkis-id/.env`, which holds the pepper and the store key.

These are **copies, for reading and for rebuilding a lost server.** Editing one
here changes nothing. To change behaviour, edit the file on the server.

| File | On the server | Schedule |
|---|---|---|
| `loyalty-sweep.sh` | `/opt/binkis-id/loyalty-sweep.sh`, mode 700, root | `*/15 * * * *` via `/etc/cron.d/binkis-loyalty` |

## Installing the loyalty sweeper from scratch

```bash
scp docs/server/loyalty-sweep.sh root@157.245.251.48:/opt/binkis-id/loyalty-sweep.sh
ssh root@157.245.251.48 'chown root:root /opt/binkis-id/loyalty-sweep.sh && chmod 700 /opt/binkis-id/loyalty-sweep.sh'
```

Then the schedule:

```bash
ssh root@157.245.251.48 'cat > /etc/cron.d/binkis-loyalty' <<'CRON'
# Hands over any Binkicoin a registration earned but could not deliver at the
# time. See /opt/binkis-id/loyalty-sweep.sh. Silent unless it pays or fails.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
*/15 * * * * root /opt/binkis-id/loyalty-sweep.sh
CRON
ssh root@157.245.251.48 'chmod 644 /etc/cron.d/binkis-loyalty'
```

`cron.d` is picked up without restarting anything. Check it works by running
the script by hand once: with nothing owed it prints nothing and writes no log,
which is the intended quiet.

See section 10 of `docs/HANDOVER.md` for what the sweeper is for and why it
takes the deploy lock rather than one of its own.
