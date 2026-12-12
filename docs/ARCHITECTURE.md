# Canada AI Jobs: how the project works

Written from the code in this repo (HEAD `3f1d658`), not from memory. Where the repo disagrees with the README or with earlier discussion, it is called out in "Repo notes" at the end.

## 1. What the project is

A free website, "Canada AI Jobs", listing AI engineering and Forward Deployed Engineer (FDE) jobs at companies hiring in Canada. It is for job seekers: no signup, no ads, no cookies, no trackers. Every 6 hours a cron job pulls the public job-board APIs of a hand-picked list of companies (55 boards in `data/companies.json`), keeps only the Canadian postings, classifies them, records them in SQLite, and regenerates a static website from the result. Visitors only ever touch static files served by nginx.

## 2. Architecture at a glance

```
 data/companies.json   (55 boards: name, ats, slug, optional aiNative)
        |
        v
 cron 05:17/11:17/17:17/23:17 UTC --> docker compose run fetcher run                (src/cli.ts "run")
        |
        v
 +--- src/run.ts: every board in parallel -------------------------------------------+
 |  src/http.ts          1 request/second per host, retries, User-Agent               |
 |  src/adapters/*       greenhouse | lever | ashby | workable (one JSON GET each)    |
 |  src/normalize.ts     Canada filter (src/location.ts) + classifier (src/classify.ts)|
 |  src/sync.ts          open / update / reopen / close, per-board 50% guard          |
 +------------------------------------------------------------------------------------+
        |                              \--> data/raw/<day>/*.json.gz   (3 days, debug)
        v
 data/jobs.db            SQLite, WAL mode, full history, private          (src/db.ts)
        |  VACUUM INTO + integrity check + atomic rename                (src/publish.ts)
        v
 data/public/jobs.public.db      standalone copy, mode 0444
        |
 same cron line --> docker compose run site-build                (src/cli.ts "build-site")
        |  reads view site_jobs, displayable columns only          (src/site/build.ts)
        v
 data/site/releases/<UTC stamp>/   index.html, jobs.json, robots.txt, sitemap.xml, assets/
 data/site/current -> releases/<stamp>        (symlink swapped atomically, newest 3 kept)
        |
        v
 nginx (web container, :8080, read-only) --> Traefik (n8n_default network, TLS) --> visitor

 data/public/jobs.public.db  (same copy, mounted :ro)
        |  one fixed SELECT on site_jobs, held in memory           (src/mcp/data.ts)
        v
 mcp container (:8080, read-only, own image) --> Traefik --> AI agents       POST /mcp, no session, no auth
```

- The fetcher is the only thing that writes `jobs.db`. Everything downstream gets less and less access: the public copy, then a static folder.
- Cron runs two separate one-shot containers from the same image. Neither is a daemon. The long-running containers are nginx and the MCP server.
- Each stage hands over by atomic rename (public copy, release directory, `current` symlink), so a reader never sees half-written data.
- Failures stop at a stage and leave the previous output in place. The visitor keeps getting yesterday's site.
- Traefik is not part of this repo. `compose.yaml` only attaches labels to the `web` and `mcp` services and joins the existing external network `n8n_default`.

## 3. The stack

- **Node 26.13.1, pinned** in `.nvmrc`, `package.json` and the `Dockerfile`. `node:sqlite` is still experimental, so a minor bump could change it. TypeScript runs directly through Node's type stripping, so there is no build step and no `dist/`. Imports carry the `.ts` extension. `tsconfig.json` has `erasableSyntaxOnly`, which forbids TS features that need real compilation (enums, parameter properties).
- **Dependencies: none at runtime.** Dev only: `typescript` and `@types/node` (for `npm run typecheck`) and `@modelcontextprotocol/client`, pinned, used by one test file to check the MCP server against the official client. Why: nothing to patch or audit, and the image needs no `npm install`. HTTP is built-in `fetch`, tests use `node --test`, arg parsing uses `node:util`.
- **SQLite via `node:sqlite`.** One writer, one batch every 6 hours, a few thousand rows. Why over Postgres: no server to run. Why over `better-sqlite3`: no native module to compile.
- **Docker image `node:26.13.1-alpine3.24`,** running as the unprivileged `node` user (uid 1000), read-only filesystem, all capabilities dropped. Why: the fetcher parses untrusted third-party data.
- **nginx: `nginxinc/nginx-unprivileged:1.30.6-alpine`, pinned by digest.** Runs as uid 101 on port 8080, read-only root. Why over a Node server: nothing to exploit at runtime, no code in the serving path.
- **Traefik** (already on the VPS) terminates TLS and routes `Host(fde.daniszwarc.cloud)`. Why over adding certbot to nginx: it already exists and handles certificates.
- **Front end: plain HTML, one CSS file, about 170 lines of vanilla JS modules.** Self-hosted Newsreader and IBM Plex Sans (OFL licences in `site/assets/fonts/`). No framework, no CDN, no external requests.

## 4. Section by section

### `src/adapters/` (`greenhouse`, `lever`, `ashby`, `workable`, `index`)
One file per applicant tracking system (ATS). Each makes one JSON GET to the vendor's public API and maps the vendor's field names into a common `RawJob`. `index.ts` picks the adapter and never throws: errors come back as `{ ok: false }`, so a broken board can never be mistaken for "all jobs gone". **Easiest to misunderstand:** the date meaning differs per vendor. Ashby, Lever and Workable give a publish date. Greenhouse gives `first_published` only sometimes, otherwise just `updated_at`. That is why `posted_at_kind` exists.

### `src/location.ts`
Decides whether a posting names Canada: the word Canada, a province name, a province code after a comma ("Toronto, ON"), or a known Canadian city. In: location strings plus an optional structured country. Out: `{ canadian, remote }`. **Misunderstood:** it is deliberately conservative. "Remote, North America" does not count. Ambiguous codes (NL, PE, SK) only count next to a Canadian city or province name.

### `src/normalize.ts`
The pipeline middle: for each raw job, drop non-Canadian ones, classify, strip the description to an excerpt, and format AI-term counts. Out: `NormalizedJob`s plus `boardTotal`, the count of all jobs on the board in any country. **Misunderstood:** boilerplate detection runs over every posting on the board, including non-Canadian ones, before the Canada filter.

### `src/classify.ts`
Pure functions. `familyOf(title)` gives the role family. `classifyDetailed` gives the AI `category` and a stored `reason`. Rules are title-first regexes on accent-folded lowercase text. **Misunderstood:** order matters. Product/program manager is checked before FDE, so "Technical Program Manager, Forward Deployed Engineering" is not an FDE. Category is only set for `engineering` and `fde`; everything else gets `null` and never reaches the site.

### `src/text.ts`
HTML to plain text (entity decoding, tag stripping, two passes) and `excerpt` (1500 characters on a word boundary). **Misunderstood:** descriptions are stored, but only as a capped plain-text excerpt, and the website never reads them.

### `src/http.ts` and `src/netguard.ts`
`createHttp` is the only network layer: `getJson` for ATS APIs, `getPage` for `detect`. Per-host rate limit, 20 s timeout, up to 2 retries on 429/502/503/504 and network errors, `Retry-After` honoured (capped at 60 s). `netguard.ts` refuses private, loopback and metadata addresses for `getPage`, checked at every redirect hop. **Misunderstood:** the guard protects `detect` (which fetches arbitrary URLs), not the scheduled run (which only calls fixed vendor hosts). The code comments admit a DNS-rebinding gap.

### `src/db.ts`
Schema as an append-only list of migrations, tracked by `PRAGMA user_version`. Tables: `runs`, `boards`, `jobs`, `board_runs`; plus the view `site_jobs`. `openDb` migrates and enables WAL. `openDbReadOnly` is for consumers. **Misunderstood:** never edit an old migration, only append. `site_jobs` is "open AND family in (engineering, fde) AND category not null", and it includes interns (the page hides them by default).

### `src/sync.ts`
The state machine for one board's results, in one transaction. Inserts new jobs, updates seen ones, reopens returning ones, closes the ones that vanished, unless the result looks suspicious (see sections 5 and 6). `acknowledgeBoard` clears a flag. **Misunderstood:** `first_seen_at` is never overwritten, and a job that vanishes is closed, not deleted. History stays in the table.

### `src/run.ts`
Orchestrates one run: dedupe companies, start a run row, fetch all boards concurrently, apply each result, optionally save raw snapshots, build the summary, write the public copy. Also formats the text report and does the healthcheck ping. Returns status `ok` or `fail`. **Misunderstood:** fetches overlap, but the limiter spaces them per host, and the SQLite writes are synchronous, so they never interleave.

### `src/publish.ts`
`VACUUM INTO` a temp file, verify (`integrity_check`, not WAL, same row count as the source), chmod 0444, rename over the old copy. On failure the old copy stays. **Misunderstood:** the public copy is a full copy of the database, descriptions included. The isolation comes from what `build-site` selects and what the container mounts, not from the file being stripped.

### `src/cli.ts`
The single entry point (`node src/cli.ts <command>`). Config comes from environment variables. Commands:
- `run`: the scheduled fetch (every 6 hours). Exit 0 if ok, 2 if the run is a "fail".
- `build-site [--force]`: exit 0 or 1.
- `ack <ats> <board>`: accept a flagged board's new size.
- `discover <name...>`: try slug guesses on all four ATSs and show sample titles.
- `detect [Name=]<careers-url>`: read a company's careers page and report which ATS it uses.
- `sample`: export real descriptions with their tags to tune the classifier.

It also validates `companies.json` (slugs must be URL-safe). **Misunderstood:** exit code 2 means "needs attention", not "crashed". The public copy is still valid.

### `src/detect.ts`, `src/signatures.ts`, `src/discover.ts`
Tooling for adding companies, not part of the scheduled run. `signatures.ts` is a data-driven table of regexes that find ATS URLs in a page. `detect` scans a careers page and up to 3 same-site careers links. `discover` guesses slugs from a name. **Misunderstood:** `discover` results are guesses. Compare the sample titles (and the Greenhouse board name) with the company you meant. `signatures.ts` recognises 14 vendors, but only four have adapters.

### `src/sample.ts`
Deterministic review sample (hash order, no randomness) in four groups: tagged `ai-dev`, near-misses, excluded-but-AI-heavy, clear negatives. Output is labelled untrusted text. **Misunderstood:** it only samples jobs decided by the body rule (`ai-body`, `below-threshold`, `excluded-title`), not FDE or AI-native ones.

### `src/types.ts`
Shared types, including the `Family` and `Category` unions. Read this first when learning the data model.

### `src/site/*`
- `config.ts`: the one place for the title, hostname, time zone, stale threshold, `AGE_OPTIONS`, `DEFAULT_AGE_DAYS` and the build guard numbers.
- `strings.en.ts`: every visible English string.
- `escape.ts`: `escapeHtml`, `cleanText` (strips control and bidi-override characters), `safeHttpsUrl` (https only, no credentials), `jsonForScript`.
- `format.ts`: dates in America/Toronto from the data's timestamps, with our own month and "a.m." tables.
- `render.ts`: pure functions returning the HTML string, `robots.txt` and `sitemap.xml`.
- `build.ts`: reads the public copy, validates rows, writes the release, switches `current`, prunes old releases.

**Misunderstood:** "Updated" is `MAX(last_seen_at)` over all jobs, not the build time. A job's age is measured against that value, so the page never depends on the clock of the builder or the visitor.

### `src/mcp/*` (the MCP server, `Dockerfile.mcp`)
A public, unauthenticated, read-only MCP server. Full design and the reasons for each choice: `docs/MCP-DESIGN.md`.
- `main.ts`: entry point of the `mcp` container. Reads `PUBLIC_DB_PATH`, fails fast if the copy cannot be loaded, writes one JSON log line per request.
- `server.ts`: the HTTP layer. `POST /mcp` only, `/healthz`, Origin check, body and header limits, per-client and global rate limits, an in-flight cap, hardening headers, and a log line with no personal data.
- `protocol.ts`: JSON-RPC and MCP, with no HTTP in it. Serves protocol 2026-07-28 (no `initialize`; per-request `_meta`; `server/discover`; `Mcp-Method` and `Mcp-Name` headers checked against the body) and, statelessly, 2025-11-25, 2025-06-18 and 2025-03-26.
- `tools.ts`: `search_jobs`, `get_job`, `list_companies`, `get_stats`, each wrapped in the untrusted-data envelope. `validate.ts` is a strict, table-driven validator that also generates the tools' JSON Schema. `sanitize.ts` cleans every third-party string on the way out.
- `data.ts`: loads the `site_jobs` view with one fixed `SELECT` into memory, derives provinces (`provincesOf` in `src/location.ts`) and duplicate groups, and swaps the snapshot when the file is replaced. `ratelimit.ts`: token buckets with an injectable clock. `config.ts`: every limit.

**Misunderstood:** nothing is queried per request, so no SQL is ever built from input. The shared `site_jobs` rules are duplicated in `data.ts` rather than shared with `src/site/build.ts`; a parity test keeps them equal. The first version of the design assumed the old `initialize` handshake; the current specification removed it (see section 14 of the design doc).

### `site/assets/` and `site/nginx.conf`
- `filter.js` is pure filtering logic (no DOM), unit tested.
- `app.js` wires it to the DOM.
- `styles.css`, `favicon.svg`, `og.png`, `fonts/`.
- `filter.d.ts` is a types-only file for the checker. The build skips it when copying.
- `site/og/og.html` is the template the preview image was rendered from.
- `nginx.conf` holds the headers, CSP, method limit, `/healthz` and cache rules.

**Misunderstood:** the page is complete HTML before any JavaScript runs. The filter form is `hidden` until the script starts. The script only shows or hides existing `<li>` rows and keeps state in the URL.

### `test/`
21 files, 442 tests, no network (fixtures in `test/fixtures/`). Run with `npm test`. They cover each module, plus the build guards and the age-filter boundaries. **Misunderstood:** tests exist for the filter logic in `site/assets/filter.js` through direct import, but the DOM wiring in `app.js` has no automated test (I verified it by hand in a browser).

### `data/`
Only `companies.json` is tracked (`.gitignore`). The rest is runtime: `jobs.db` (+ `-wal`, `-shm`), `raw/` (gzipped API responses, kept `RAW_KEEP_DAYS`, default 3), `public/`, `site/`. **Misunderstood:** `companies.json` is mounted at runtime, not baked into the image, so editing it needs no rebuild.

### `Dockerfile`, `compose.yaml`
One image (`ca-ai-jobs:latest`) used by two services: `fetcher` (default command `run`) and `site-build` (profile `tools`, so `docker compose up` does not start it). `web` is the nginx container. `Dockerfile.mcp` builds a second, much smaller image for the `mcp` service: the MCP source and three shared files, no fetcher code. `site-build` mounts `./data/public` read-only and `./data/site` writable, and nothing else. **Misunderstood:** `src/` and `site/assets/` are copied into the image, so any code or default-age change needs `docker compose build` before it takes effect.

### `README.md`
Operations notes: the cron line, the VPS preparation, rollback, local run. Mostly accurate; see "Repo notes".

## 5. How one run works (every 6 hours)

1. **Cron** (05:17, 11:17, 17:17 and 23:17 UTC) runs both steps under `flock -n` on a lock file, so a slow run is never overlapped by the next one. The line is:

   ```
   17 5,11,17,23 * * * cd /srv/ca-ai-jobs && flock -n /tmp/ca-ai-jobs.lock sh -c 'docker compose run --rm -T fetcher run ; docker compose run --rm -T site-build' >> data/run.log 2>&1
   ```

   The `;` between the two commands is on purpose: a fetcher exit of 2 should not stop the site build. Both steps append to `data/run.log`; rotate it with logrotate:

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
2. **Load** `companies.json`, validate it, drop duplicate `(ats, slug)`, open `jobs.db` (migrating if needed), insert a `runs` row.
3. **Fetch** all boards at once. Each request waits for its host's slot (1 per second per host). Failed attempts retry up to twice.
4. **Normalize and classify** each board's postings: Canada filter, family, category, intern flag, remote flag, excerpt, AI-term counts.
5. **Sync** each board in its own transaction: insert, update, reopen, then close the jobs not seen this run, unless the board looks suspicious. The board's baseline (`last_ok_count`, `last_ok_total`) is updated only when it was accepted.
6. **Housekeeping:** raw snapshots older than 3 days are removed, then the summary is built.
7. **Publish the copy:** `VACUUM INTO` temp, check, rename to `data/public/jobs.public.db`.
8. **Report:** print the summary (problems first), ping `HEALTHCHECK_URL` if set (`/fail` on failure), exit 0 or 2.
9. **Site build:** open the public copy read-only, `quick_check`, read `site_jobs`, drop invalid rows, check the guards, write `releases/<stamp>/` in a `.tmp-` folder, rename it, swap `current`, prune to 3 releases, optional ping.
10. **nginx** follows the symlink on its next request. No restart.

Failure paths:
- **A board errors** (network, HTTP error, changed response shape): the outcome is `error`, no job on that board is touched, and its jobs stay visible. The visitor sees nothing different. The run is `fail` only if more than 25% of boards errored, or the board has had no good fetch for 24 hours (then it is "stale").
- **A board returns suspiciously few jobs** (0 jobs, or total or Canadian count under 50% of the last good run, with a baseline of 5 or more): it is flagged. New and still-present jobs are recorded, but nothing is closed. Visitors keep seeing that company's old jobs, including ones that may really be gone, until the board recovers or you `ack` it.
- **A flagged board:** it stays flagged and listed at the top of every run summary. The run exits 2 and pings `/fail` on every run until recovery or `ack`. The site still rebuilds every run. After `ack`, the next run has no baseline, closes what is really gone, and sets a new one.
- **A corrupt public copy:** two layers. If the copy cannot be written or verified, the old copy stays and the run is a `fail` (exit 2). The site build then republishes the old data. If a bad file reaches `site-build` anyway, it refuses (`quick_check` or unopenable), exits 1, and the live release is untouched. The visitor sees the previous release. If the data stays old for more than 24 hours, a "may be out of date" notice appears, but only when JavaScript runs (the notice is `hidden` in the HTML).
- **Too few jobs overall:** `site-build` refuses a release with under 50% of the live release's jobs (when the live one had 5 or more), or with zero jobs. `--force` overrides.

## 6. Key design decisions

- **Open, closed, reopened.** A job's identity is `(ats, board, id)`. A job seen this run is open. One not seen is closed (`closed_at` set), not deleted. One that comes back is reopened and `reopen_count` goes up. Why: the board API is treated as the source of truth, so we never verify jobs individually, and keeping history gives real first-seen dates (the ATS date is often only "updated").
- **The 50% guard.** Closing is the dangerous operation: a half-empty API response would wipe a company's jobs. So an unexpectedly small response is accepted for adds but never for closes, and a human has to look. The same number reappears in `site-build` as a last defence on the whole site. The 5-job minimum avoids false alarms on tiny boards.
- **Per-host rate limit.** One request per second per host, retries with back-off, a descriptive User-Agent. Several of our boards share `api.ashbyhq.com`, so they queue behind each other. Why: we are polite guests on public APIs we do not own.
- **Classification.**
  - *Family* comes from the title only.
  - *Category* is `fde` for FDE titles (including a bare "deployed engineer"). Otherwise, if "AI" is the only AI word in the title and the title also has a chip or hardware word (chip, silicon, ASIC, FPGA, RTL, HW, hardware, accelerator, semiconductor, VLSI, thermal, physical design, design verification), the job gets no category (`ai-hardware-title`), unless the title also has ML, LLM, model, inference, compiler, kernel or runtime. Otherwise `ai-engineer` if the title has AI words (including "inference") or is an "applied scientist"; an AI title is never dropped by the exclusion list. Any other title is dropped if it is in the weak-exclusion list, unless its description is strongly AI (at least 3 mentions, 2 distinct terms and 2 mentions of technology terms; the agent-wording alternative below does not lift an exclusion). The exclusion list covers (data engineer, QA, DevOps, SRE or system reliability, manager, security unless AI-related, and so on). If the company is marked `aiNative`, it becomes `ai-company`. Otherwise the description is checked: at least 3 mentions of specific AI terms, at least 2 distinct terms, and either at least 2 mentions of terms that are not "agentic" or "ai agent", or 1 such mention plus at least 2 agent-term mentions, gives `ai-dev`. (Agent wording alone often describes how a team works, not AI work.)
  - *Boilerplate removal:* a sentence that appears word for word (ignoring case, accents and punctuation) in more than half of a company's postings (needs at least 5 postings, sentences of at least 40 characters) is treated as an "About us" blurb or hiring notice and left out of the AI-term counts. Only that sentence is dropped, so a role's own AI text still counts. The excerpt keeps the full text. `ai_terms` holds only counted terms: the old trailing `~` (a term discounted board-wide) no longer exists, and rows written before this change keep their `~` until the job is next seen.
  - The `category_reason` is stored on every job so the rules can be audited on real data.
- **Untrusted text.** Every title, company and location is third-party input. Descriptions are reduced to plain text at ingest. The site never selects the description column. Text is stripped of control and bidi characters and escaped. Links must be https with no credentials, and open with `rel="noopener noreferrer"`. The page never uses `innerHTML`, and the script only toggles `hidden` and sets `textContent`. Titles are otherwise shown exactly as written.
- **Static generation, no runtime server.** The data changes every few hours, so rendering once is cheaper and safer than rendering per request. The web container has no database and no application code, so there is nothing to compromise. It also works without JavaScript, and a failed build cannot take the site down.
- **CSP.** `default-src 'none'` with only `'self'` for script, style, font and image, `connect-src 'none'`, `form-action 'none'`, `frame-ancestors 'none'`. Why: if escaping ever failed, the browser still would not run injected script or call out. The settings the script needs are in a non-executable `<script type="application/json">` block. Headers are declared once at server level, because nginx drops them in any `location` that adds its own.
- **Least privilege.** `fetcher`: writes only `./data`. `site-build`: reads only `./data/public`, writes only `./data/site`, never sees `jobs.db`, `raw/` or `companies.json`. `web`: reads `./data/site` read-only, no outbound role. All services: read-only root, all capabilities dropped, no-new-privileges, memory limits. The mounts are directories, not files, because a bind-mounted single file or deleted-and-recreated directory keeps pointing at the old inode.

## 7. Everyday tasks

All commands run from the checkout on the VPS (README uses `/srv/ca-ai-jobs`).

- **Add a company.**
  1. Find the ATS and slug with `docker compose run --rm fetcher discover "Company Name"`, or `docker compose run --rm fetcher detect "Name=https://company.com/careers"`.
  2. Add `{ "name": ..., "ats": ..., "slug": ... }` to `data/companies.json`. Add `"aiNative": true` only if every description of that company mentions LLMs.
  3. The next `run` picks it up. No rebuild.
  4. The first run for a new board has no baseline, so nothing is flagged.
- **Find the ATS and slug.** Same commands. `discover` guesses slugs and prints Canadian counts plus sample titles (confirm they are the right company). `detect` reads real evidence from the careers page and prints only URLs and slugs. If it reports a vendor we have no adapter for (Workday, SmartRecruiters, and so on), the company cannot be added yet.
- **Change a classification rule.** Edit `src/classify.ts` (regexes at the top, thresholds `AI_BODY_MIN_MENTIONS` and `AI_BODY_MIN_DISTINCT`) and the matching cases in `test/classify.test.ts`. Run `npm test`, then `docker compose build fetcher`. The next `run` re-classifies every job still on a board. Jobs already closed keep their old tags.
- **Change the age filter default.** Edit `DEFAULT_AGE_DAYS` (must be one of `AGE_OPTIONS`) in `src/site/config.ts`, then `docker compose build`, then `docker compose run --rm -T site-build`. The hidden rows in the HTML are decided at build time, so a rebuild of the site is required.
- **Review what the classifier decided.** `docker compose run --rm fetcher sample --n 60 --out data/sample.md` writes real descriptions next to their tags. Treat the text as untrusted. For ad hoc questions, `jobs.db` is a plain SQLite file; query `category`, `category_reason`, `ai_terms` (use the `sqlite3` CLI if installed on the VPS, I did not check).
- **Roll back a bad site release.** `ls data/site/releases` (the newest 8 are kept, about 2 days at 4 builds a day), then `ln -sfn releases/<id> current.new && mv -Tf current.new current` inside `data/site` (`mv -T` is GNU, fine on Linux). nginx follows on the next request. The next build (within 6 hours) replaces it, so fix the cause first.
- **Read the logs.**
  - `data/run.log`: the per-run summary, problems first, marked `!!`. The repo does not rotate it.
  - Per-board history is in the database: tables `runs` and `board_runs` (outcome, detail, counts, inserted, closed).
  - nginx: `docker compose logs web`.
  - Traefik logs live with the existing Traefik stack.
- **Acknowledge a flagged board.** Look at the board in a browser first. If it really shrank: `docker compose run --rm fetcher ack ashby cohere`. The next run closes what is truly gone.

## 8. What is not built, and known limits

- **MCP server:** built and tested locally, not yet deployed (see `docs/MCP-DESIGN.md`, section 12, for what to check on the VPS after deploying).
- **ATSs without an adapter:** `signatures.ts` recognises Teamtailor, Workday, SmartRecruiters, Recruitee, BambooHR, Personio, Breezy, Jobvite, iCIMS and Rippling, and `detect` will tell you, but only Greenhouse, Lever, Ashby and Workable can be fetched. Lever's EU region is flagged as unsupported.
- **Weakest classification areas:**
  - The `ai-dev` rule (generic "Software Engineer" at non-AI-native companies) depends on a keyword threshold over the description, so it can miss or over-include.
  - Everything is English-first regexes, with only a few French terms.
  - `aiNative` is a manual flag per company.
  - "Research Scientist" is stored as `research` but never shown on the site.
  - Developer relations, customer-facing and data-science titles are excluded by design.
- **Location:** a posting that says only "Remote" without naming Canada is dropped.
- **"New" is weak:** on a board's first run every job gets that day's `first_seen_at`. Jobs without a real publish date (some Greenhouse boards) are dated "Added <first seen>", so they age out of the 90-day filter by our first-seen date, not the real one.
- **Jobs of a removed company never close.** Closing only happens for boards in the current `companies.json`. If you delete a company, its open jobs stay open and stay on the site. (Confirmed in the code: nothing else sets `closed_at`.)
- **Visitor-side staleness is partial.** "Updated" is the newest `last_seen_at` of any board, so one healthy board keeps the site looking fresh while others fail. The "out of date" notice also needs JavaScript. The healthcheck ping is the real alarm, and none is configured per the README.
- **No individual job verification, no per-job pages, no RSS, no French UI.** No CI. No automated test of the DOM wiring in `app.js`. Tests do not hit live APIs, so a vendor changing its response shape shows up as a board error in production, not in tests.

## Repo notes (where the repo differs from the docs or earlier discussion)

- Every release contains a public `/jobs.json` (company, title, location, url, category, date, and so on) that nginx serves. The README does not mention it. It is also used as the "live job count" for the 50% guard. Check that you want it public.
- The comment on `openDbReadOnly` in `src/db.ts` talks about WAL and a writable mount. That was true for `jobs.db`, but the public copy is deliberately not WAL, so the advice is outdated for the site and MCP use.
- `.dockerignore` contains old entries (`fetch.ts`, `companies.json`, `jobs.json`) that match nothing in the build context.
- `@types/node` is `^24` while the runtime is Node 26.
