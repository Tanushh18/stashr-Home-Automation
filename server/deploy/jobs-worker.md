# Stashr Jobs Autopilot: dedicated VM worker

The API and worker share the existing MongoDB queue and scheduler database lease. Do not create a second discovery implementation.

## Install on the Oracle VM

The existing checkout is expected at `/home/ubuntu/stashr/server`. Keep the API running while installing.

1. Update code and dependencies: `cd /home/ubuntu/stashr && git pull --ff-only origin main && npm --prefix server ci`.
2. Add `JOBS_AUTOPILOT_EXTERNAL_WORKER=true` to `/home/ubuntu/stashr/server/config.env`. This disables only the Jobs Autopilot minute tick in the API process; other home/tablet tasks continue.
3. Install the unit: `sudo cp /home/ubuntu/stashr/server/deploy/stashr-jobs-worker.service /etc/systemd/system/stashr-jobs-worker.service`.
4. Enable it: `sudo systemctl daemon-reload && sudo systemctl enable --now stashr-jobs-worker`.
5. Restart the API so it reads the setting: `sudo systemctl restart stashr`. If its unit has another name, restart the actual API unit.
6. Verify: `systemctl is-active stashr-jobs-worker`, `systemctl status stashr-jobs-worker --no-pager`, and `journalctl -u stashr-jobs-worker -n 100 --no-pager`.

## Behaviour and safety

- Runs immediately, then after each completed tick (60 seconds by default; minimum 15 seconds). Slow ticks never overlap.
- Retries MongoDB connection failures on the next cycle.
- Uses the existing MongoDB scheduler lease so old/new process overlap cannot run two scheduler ticks concurrently.
- Reuses existing queue capacity, source schedules, application limits, approval states and tablet dispatch behaviour.
- Does not bypass CAPTCHAs, login challenges, rate limits or consent.
- Keep only one authoritative Jobs Autopilot worker enabled. The API flag prevents duplicate minute ticks.
- Rollback: remove the flag from API `config.env`, restart the API, then run `sudo systemctl disable --now stashr-jobs-worker`.

This unit assumes VM user `ubuntu`, Node at `/usr/bin/node`, and API unit `stashr`. Verify these names/paths on the VM before enabling.