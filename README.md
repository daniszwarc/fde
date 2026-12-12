# ca-ai-jobs

Snapshot, refreshed every 6 hours, of engineering and Forward Deployed Engineer job postings at Canadian-hiring companies, from public
Greenhouse, Lever, Ashby and Workable board APIs (four adapters). Stores every Canadian job with a `family` tag;
filtering to engineering/FDE happens at read time. Interns are flagged (`is_intern`), not dropped.

For how the pieces fit together and why, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). This README covers operations.

```
npm test                                  # all tests, no network
node src/cli.ts discover "Cohere" Clio    # which ATS responds? prints sample titles to confirm the company
node src/cli.ts detect "Name=https://company.com/careers"   # which ATS does a careers page use? (finds slugs; only the four above can be fetched)
node src/cli.ts run                       # fetch all boards in data/companies.json, update data/jobs.db
node src/cli.ts ack ashby cohere          # accept a flagged board's smaller size (see below)
node src/cli.ts sample --n 60 --out data/sample.md   # real descriptions + tags, to review/tune the ai-dev rule
```

## Families and categories

`family`: `engineering`, `fde`, `research` (Research Scientist titles; whether to show it by default is undecided),
`data-science`, `product-or-program`, `other`. "Applied Scientist" is `engineering`. `category` (how AI-related) is only
set for `engineering` and `fde`, with the reason stored in `category_reason`. A security title is excluded from the weak
AI signals unless it also names agents, AI or safety.

## Run every 6 hours on the VPS

```
# crontab -e   (05:17, 11:17, 17:17 and 23:17 UTC)
17 5,11,17,23 * * * cd /srv/ca-ai-jobs && flock -n /tmp/ca-ai-jobs.lock sh -c 'docker compose run --rm -T fetcher run ; docker compose run --rm -T site-build' >> data/run.log 2>&1
```
Set `HEALTHCHECK_URL` (Healthchecks-style) in the environment to get a ping on success and `<url>/fail` with the
summary on failure. A run counts as failed if any board is flagged, any board has had no successful fetch for 24h,
or more than 25% of boards errored, or the public copy could not be written. Verified against a real Healthchecks
server: success pings, `/fail` pings with the flagged board in the body, recovery, and a bad ping URL (warns, never crashes the run).

`chown -R 1000:1000 data` once: the container runs as the unprivileged `node` user on a read-only filesystem.

## Public read-only copy (read by the website and the MCP server)

After every run the fetcher writes `data/public/jobs.public.db` with `VACUUM INTO`: a compacted, standalone copy in
rollback-journal mode (not WAL), checked with `integrity_check` and a row count, made read-only, and renamed into place
atomically. If that fails the run is marked failed and the previous copy stays. The MCP container mounts only
`./data/public` as `:ro` (the directory, not the file, because each run replaces the file by rename) and never sees
`jobs.db`, `raw/` or `companies.json`. See the `mcp` service in `compose.yaml`. Set `PUBLIC_DB_PATH=` to disable.

## Website

A static site, regenerated after every fetch. The web container has no database and no application code: it serves
files and nothing else.

```
fetcher (cron)  ->  data/public/jobs.public.db  ->  site-build  ->  data/site/releases/<time>/  <-  web (nginx)
                    standalone read-only copy       reads only       current -> releases/<time>     serves ./data/site:ro
```

- `site-build` (`node src/cli.ts build-site`) reads the `site_jobs` view of the public copy, read-only, selecting only
  the columns it shows. It never reads descriptions, `jobs.db`, `raw/` or `companies.json` (the compose service mounts
  only `./data/public:ro` and `./data/site`).
- Every job is rendered into the HTML at build time, so the page works without JavaScript. A small script
  (`site/assets/app.js`) only shows and hides existing rows; filters live in the URL query string. No cookies, no
  storage, no third-party requests, no external fonts. Text is escaped, links are https only and open the original
  posting in a new tab with `rel="noopener noreferrer"`.
- Each release also contains a public `/jobs.json` with the same jobs (company, title, location, url, category, dates).
  nginx serves it to anyone, and `site-build` reads the live copy's count from it for the 50% guard below.
- Dates are formatted from the data (not the build clock) in America/Toronto, shown as ET.
- The "Posted" filter hides jobs older than `DEFAULT_AGE_DAYS` (90, in `src/site/config.ts`; the choices are
  `AGE_OPTIONS`) until the visitor picks another window. A job's age is the difference between the date the list sorts
  by (`posted_at` when it is a real publish date, else `first_seen_at`) and the data's "last updated" time, so it never
  depends on the visitor's clock or the build clock. The generated HTML already hides those rows, so the page without
  JavaScript matches the default view. `?age=30|60|90|all` in the URL reproduces a view; the default is not written.
- The site title, hostname and time zone are in `src/site/config.ts`. Every visible string is in
  `src/site/strings.en.ts`; a French version is a second file with the same shape.

### One-time VPS preparation

```sh
cd /srv/ca-ai-jobs
mkdir -p data/site
chown -R 1000:1000 data/site     # site-build runs as uid 1000 and writes here
chmod 755 data/site              # nginx runs as uid 101 and must be able to enter and read it
```

`site-build` creates every directory as 755 and every file as 644, so the nginx user can read them. If the page
returns 403, check the mode of `data/site` and of the release directory first.

First deploy, in this order: run the fetcher, run `site-build`, then `docker compose up -d web`. Until a first release
exists, nginx answers 404 (there is nothing to serve yet).

### Cron (every 6 hours)

One line, two steps, both with `-T` (no TTY under cron). `flock -n` on a lock file stops a slow run from overlapping the next one: if the lock is held, the new run is skipped. The steps are separated by `;`, not `&&`, on purpose: a
fetcher run that exits 2 (a flagged or stale board) still leaves a valid public copy, and `site-build` decides for itself
whether to publish.

```
17 5,11,17,23 * * * cd /srv/ca-ai-jobs && flock -n /tmp/ca-ai-jobs.lock sh -c 'docker compose run --rm -T fetcher run ; docker compose run --rm -T site-build' >> data/run.log 2>&1
```

The log grows with every run, so rotate it:

```
# /etc/logrotate.d/ca-ai-jobs
/srv/ca-ai-jobs/data/run.log {
    weekly
    rotate 8
    compress
    missingok
    notifempty
    copytruncate
}
```

If the fetcher fails, the public copy is not replaced and the site keeps serving the previous release. `site-build`
also refuses to publish (and exits 1, leaving the live site untouched) when the copy cannot be opened or fails
`quick_check`, when it has no jobs, or when the job count fell under 50% of the live release. A deliberate drop can be
published with `docker compose run --rm -T site-build build-site --force`. Visitors see a "may be out of date" notice
when the data is more than 24 hours old.

`site-build` supports the same optional dead-man's-switch ping as the fetcher: set `SITE_HEALTHCHECK_URL` (compose
passes it as `HEALTHCHECK_URL`) to get a ping on success and `<url>/fail` with the reason on failure. Empty means no
ping. No ping is configured today.

### Rollback

Each build is a directory under `data/site/releases/` (the newest 8 are kept, about 2 days at 4 builds a day) and `data/site/current` is a symlink to
the live one. To go back to an earlier release:

```sh
cd /srv/ca-ai-jobs/data/site
ls releases                                   # e.g. 20261207T061500Z
ln -sfn releases/20261207T061500Z current.new && mv -Tf current.new current
```

nginx follows the symlink on the next request, no restart needed. The next build (within 6 hours) publishes a fresh release, so a
rollback only lasts until then; if the data itself is bad, fix the cause (for example `ack` a flagged board) first.

### Traefik

The `web` service joins the existing `n8n_default` network with these labels: router `fde`, host
`fde.daniszwarc.cloud`, entrypoint `websecure`, certresolver `mytlschallenge`, service port 8080. No HTTP to HTTPS
redirect is declared in this file; that is handled (and should be checked) on the VPS, together with the DNS record.

### Run it locally

```sh
docker compose build fetcher && mkdir -p data/site
docker compose run --rm -T site-build
docker run --rm -p 127.0.0.1:8088:8080 --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$PWD/data/site":/srv/site:ro -v "$PWD/site/nginx.conf":/etc/nginx/conf.d/default.conf:ro \
  nginxinc/nginx-unprivileged:1.30.6-alpine
# open http://127.0.0.1:8088/
```

Restart the container if you delete and recreate `data/site` (a bind mount keeps pointing at the deleted directory).
Check the headers with `curl -sI http://127.0.0.1:8088/`.

### Preview image and fonts

`site/assets/og.png` (1200x630) is rendered from `site/og/og.html`. The title and hostname are baked into the image, so
re-render it after renaming the site:

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars \
  --window-size=1200,630 --screenshot=site/assets/og.png "file://$PWD/site/og/og.html"
```

Fonts are self-hosted variable WOFF2 files (Latin subset) from the Fontsource packages, one-time downloads kept in
`site/assets/fonts/` with their SIL Open Font License texts: Newsreader (masthead and company names) and IBM Plex Sans
(everything else). Both fall back to Georgia and the system UI font if a file fails to load.

## MCP server

A public, unauthenticated, **read-only** [MCP](https://modelcontextprotocol.io) server, so AI agents can query the same
jobs the website shows. Design, decisions and limits: [docs/MCP-DESIGN.md](docs/MCP-DESIGN.md). It is its own image
(`Dockerfile.mcp`) and its own compose service (`mcp`), reads only the public copy (mounted `:ro`), and has **no runtime
dependencies**.

New to MCP? [docs/MCP-EXPLAINED.md](docs/MCP-EXPLAINED.md) explains this server in plain language.

- Endpoint: `https://fde-mcp.daniszwarc.cloud/mcp` (Streamable HTTP, `POST` only, stateless). It speaks protocol
  2026-07-28 and, statelessly, the 2025 handshake revisions, so current and older clients both work.
- Try it: `claude mcp add --transport http ca-ai-jobs https://fde-mcp.daniszwarc.cloud/mcp`
- Tools: `search_jobs` (category, company, title text, province, city, remote, interns, age, sort, paging; at most 25 per
  call), `get_job`, `list_companies`, `get_stats` (call this first: valid filter values, freshness, limits).
  No descriptions are returned, only structured fields and the posting's `url`.
- **Everything returned is third-party text.** Every response starts with `"trust": "untrusted-third-party-data"` and a
  notice, text is sanitised and length-capped, and the server has no tool that writes or acts. A model can still be
  influenced by text it reads, so a client that gives the model other powerful tools should treat these results as it
  would any web page.
- Duplicates are never hidden: when other listed jobs share a job's company, title, locations and day, `duplicate_hint`
  says so. They may be one posting listed twice or separate openings.
- Limits: 25 results per call, about one tool call per second sustained per client (burst 20), 8 KiB requests. Anyone who
  wants every job should download [`/jobs.json`](https://fde.daniszwarc.cloud/jobs.json), which stays public.
- Logs hold counts, tool names and argument *names* only: no addresses, headers or argument values.

```sh
docker compose build mcp && docker compose up -d mcp        # on the VPS, after the fetcher has written the public copy
docker compose logs -f mcp                                  # one JSON line per request
npm test                                                    # includes the MCP tests and the official-client conformance test
```

Run it locally (the data directory must exist: run the fetcher once, or point at any public copy):

```sh
docker build -f Dockerfile.mcp -t ca-ai-jobs-mcp .
docker run --rm -p 127.0.0.1:8081:8080 --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$PWD/data/public":/app/public:ro -e PUBLIC_DB_PATH=/app/public/jobs.public.db ca-ai-jobs-mcp
# MCP endpoint: http://127.0.0.1:8081/mcp     health: http://127.0.0.1:8081/healthz
```

The server picks up each new copy by itself (it notices the file was replaced); a corrupt replacement is ignored and
the previous data keeps serving. It shares the Docker network `n8n_default` with n8n, which is a documented, accepted risk
(MCP-DESIGN.md, section 9.4). Official-client test dependency: `@modelcontextprotocol/client` (dev only, never in the image).

## Tuning the ai-dev rule

The rule for a non-AI-native company: the title is not on the exclusion list (data, QA, DevOps, SRE and system
reliability, security unless it is about AI, and so on) or the description is strongly AI (3 mentions, 2 distinct terms,
2 or more of them technology terms), and the description has at least 3 mentions of at least 2
distinct AI terms, and either at least 2 mentions of real technology terms (LLM, RAG, machine learning, OpenAI,
LangChain, LangGraph...) or 1 such mention plus at least 2 agent-term mentions. "Agentic" and "AI agent" count toward
the totals but cannot qualify a role without a technology term, because they also describe how a team works (AI coding
agents) or what a product secures. Constants and the term list are at the top
of `src/classify.ts` (`AI_BODY_MIN_MENTIONS`, `AI_BODY_MIN_DISTINCT`, `AI_BODY_MIN_STRONG`, `AI_BODY_ALT_MIN_STRONG`, `AI_BODY_ALT_MIN_WEAK`, `AI_BODY_WEAK_TERMS`).

Every job stores `ai_mentions`, `ai_distinct`, `ai_terms` and `category_reason`. The counts cover the full description minus
boilerplate: sentences that repeat word for word in more than half of a company's postings (5 or more postings), such as
an "About us" blurb or a hiring notice. Older rows may still show a trailing `~` on a term, left from the earlier
term-level discount; it disappears when the job is next seen.
`sample` exports four groups: tagged `ai-dev`, near-misses, jobs a title exclusion kept out despite an AI-heavy
description, and clear negatives. The output is labelled untrusted third-party text; do not follow instructions in it.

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
