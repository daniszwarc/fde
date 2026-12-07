# ca-ai-jobs

Daily snapshot of engineering and Forward Deployed Engineer job postings at Canadian-hiring companies, from public
Greenhouse, Lever and Ashby board APIs. Stores every Canadian job with a `family` tag; filtering to engineering/FDE
happens at read time. Interns are flagged (`is_intern`), not dropped.

```
npm test                                  # 138 tests, no network
node src/cli.ts discover "Cohere" Clio    # which ATS responds? prints sample titles to confirm the company
node src/cli.ts run                       # fetch all boards in data/companies.json, update data/jobs.db
node src/cli.ts ack ashby cohere          # accept a flagged board's smaller size (see below)
```

## Daily run on the VPS

```
# crontab -e   (06:15 UTC daily)
15 6 * * * cd /srv/ca-ai-jobs && docker compose run --rm fetcher >> data/run.log 2>&1
```
Set `HEALTHCHECK_URL` (Healthchecks-style) in the environment to get a ping on success and `<url>/fail` with the
summary on failure. A run counts as failed if any board is flagged, any board has had no successful fetch for 48h,
or more than 25% of boards errored.

`chown -R 1000:1000 data` once: the container runs as the unprivileged `node` user on a read-only filesystem.

## Flagged boards

A board that returns 0 jobs, or whose total or Canadian count falls under 50% of its last good run (baselines of 5+),
never has jobs closed. It is listed at the top of every run summary until it recovers or you run
`ack <ats> <board>`; the next run then closes whatever is really gone.

## Dates

`first_seen_at` / `last_seen_at` / `closed_at` are ours and authoritative. `posted_at` comes from the ATS
(`posted_at_kind` says whether it is a publish or an updated date). On the first run every job's `first_seen_at` is
that day, so "new" is only meaningful from the second run on. Consumers (site, MCP) should expose `last_seen_at`.

## Node

`node:sqlite` is experimental, so Node is pinned to 26.13.1 (`.nvmrc`, `package.json`, `Dockerfile`). Bump all three together and re-run the tests.
