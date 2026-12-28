# Dashboard (`orch ui`)

The optional local dashboard: what it shows, how its status is derived, its security model, and
how it is tested. The dashboard manages and observes work; the CLI and Claude Code sessions remain
where work is executed. It has no controller start or resume control (Start and Resume copy the
command to run in a terminal), Stop next and Stop only file the stop request `orch stop` files
(decision 2026-11-28-dashboard-files-controller-stops), and there is no chat with an agent. Operating the factory: [operations.md](operations.md).

## Dashboard

`orch ui` is optional. Factory jobs never need it; it reads the same shared database and job
artifacts that the CLI writes and offers the few human decisions the workflow has.

```sh
orch ui                 # http://127.0.0.1:4777/ until Ctrl+C
orch ui --port 0 --open # free port, open the browser
ORCH_HOME=/tmp/demo npm run ui:seed && ORCH_HOME=/tmp/demo orch ui   # representative demo data
```

`orch ui` serves in the foreground until Ctrl+C, SIGINT, or SIGTERM, or until a parent that
started it with a piped stdin closes that pipe. A null or closed stdin is ignored, so a script, a
scheduled task, or a background shell can launch it (`orch ui --port 0 < /dev/null &`, or `< NUL`
on Windows) and it keeps serving; a pipe that closes at once (`echo | orch ui`) still stops it.

**Sections.** The app bar has seven: **Home** (`#/`, the landing view), **Repos** (`#/repos`, and
`#/repos/<encoded identity>` for one repository), **Tickets** (`#/tickets`, and `#/tickets/<id>`
for one ticket), **Jobs** (`#/jobs`, and `#/jobs/<id>` for one job), **Agents** (`#/agents`),
**Runs** (`#/runs`), and **Usage** (`#/usage`). Each is a link, so every view can be opened,
reloaded, and bookmarked by its URL; any other hash is Home, and the header logo (the horizontal
lockup, named `orch`) links
Home. The board's Show, Repository, Filter, and sort live in
`#/jobs?show=&repo=&q=&sort=<column>:asc|desc` (defaults omitted, so the default board is
`#/jobs`); a board hash from before Home (`#/?show=...`, any board parameter) is replaced, not
pushed, by the same parameters under `#/jobs`. A job's tab is in `#/jobs/<id>/<tab>`, and a review
round and reviewer in `#/jobs/<id>/reviews/<round>[/<reviewer>]`; a board change replaces the URL
(the Filter after a 400 ms pause), a tab click pushes one, and a `hashchange` to a bare `#/jobs`
keeps the current board settings, so only a fresh load of `#/jobs` shows the defaults. The other
listing pages keep their filters the same way (`web/src/hashParams.ts`, shared with the board):
Tickets in `#/tickets?show=&repo=&priority=&area=&type=&origin=&q=` (Search after the same pause,
or at once on blur; a ticket page takes only `?finish=`), Runs in `#/runs?repo=&period=7|30`, and
Usage in `#/usage?range=168|720` (hours; 24 is the default). On every page an unknown value
falls back to its default and is dropped from the URL, a repository (or a Tickets area) the
loaded data does not have resets once it has loaded (a failed Runs repository list resets
nothing), and the section tab links to the page with its current filters. Every filter dropdown
(Tickets: Show, Repository, Priority, Area, Type, Origin; Jobs: Repository, Show; Runs: Repository,
Period; a job's Events: Type) reads `name (N)` on each option, its "All" / "Any" option included:
N is the rows the page would show with that option picked and every other dropdown kept, so a
dropdown's own choice never changes its own numbers and the search text changes none; an option
with no rows stays as `(0)`, and no option has a number until the page's data has loaded. The job counts, the job filters, and the
board's error alert show only in Jobs; a section
polls only what it shows, so the ticket queue is not read while Jobs is open and the job board
rests while any other section is. Usage does not poll its own data: it loads on open, on a range
change, and from its Refresh button; the shared header's runner poll still runs there, as on every
section. The tab title is `(<n>) orch` on the board when `n` jobs need a human (else `orch`), the
job's title then ` · orch` on a loaded job page (`orch` while it loads), and `<Section> · orch`
elsewhere, ticket detail included; the icon is the brand favicon under `web/public/brand/`, light
or dark by the OS scheme ([brand.md](brand.md)), so nothing requests `/favicon.ico`.
A further section is one entry in `SECTIONS` in `web/src/App.tsx` and one branch
where the page body is chosen.

**Look.** `web/src/theme.ts` is the one place the look is set: the three heading treatments
(page title, section, sub-heading), chip, button, and field size, and table density, so
every section reads the same. Components set none of these themselves.

**Help.** After the Sections nav, on every section, a `?` button (accessible name `Help`,
`web/src/Help.tsx`) opens a short popover: the refresh interval (`every 4s` by default, from `refreshMs`),
then **Stages** (the eight progress-strip steps; needs human is a pause, not a stage),
**Statuses** (every status chip's glyph, label, and `describe` text, read from `STATE` in
`web/src/format.ts`, so the wording is the chips' own), **Leases and stale**, **Review rounds and
CI repairs** (what `N / M` and `repairs n/m` count and that a spent budget escalates to needs
human), and **What the dashboard does not do**. Escape or a click outside closes it and returns
focus to the button. It has no links.

**orch on GitHub.** At the right end of the app bar, on every section, a GitHub-mark icon link
(accessible name `orch on GitHub`) opens https://github.com/jonborchardt/orch in a new tab.

**Running dots.** At the right of the app bar, before Help (`web/src/Running.tsx`, ticket 0519),
a small pill polled from `GET /api/running` at the dashboard's refresh, except on the Tour. It
shows a red ring and `Idle` when nothing runs, else one green dot per live controller
(`runnerStatus`) or live checkout claim (`listCheckouts`), controllers first, and `N running`. Each
dot is focusable; its tooltip says what it is and for how long, and a controller's dot opens Runs.
A Claude Code session shows only once it edits a file in a checkout with the `orch checkout hook`;
one that only reads or talks is not seen. Idle time is the later of the last controller's end and
any expired claim's end (a released claim leaves no trace), so it is approximate.

**Shared header.** Under the app bar, on every section except the Tour (`#/tour`, below), `App`
renders one **Factory status** box
(`web/src/FactoryStatus.tsx`) from one `usePolled(fetchRunner, refreshMs)`: what `orch status`
prints, from `GET /api/runner` (`runnerStatus`, read-only; the body is described under Tickets
below). It sits below the sticky app bar and scrolls with the page. A line reads `Updated <ago>`
(`Updated just now` under 5 s), measured from the last successful runner poll, in a `<time>` whose
`datetime` and `title` carry that exact time, and ages once a second while a poll is pending.
When the latest poll failed, a warning (a ⚠ glyph and text) gives the error, the last successful
update when there is one, and "retries every N s"; only the error and retry sentence are its
`role="status"` live region, so the ticking time is not re-announced every second. When no poll has answered for
more than three refresh intervals it reads `Not updating` with the last update time. Either
clears with the next good poll, and the last good content stays shown under it. Before the first
response nothing is shown. There is no control in the box and no Retry: the next poll is the
retry; the controller is started and resumed from the CLI only, and stop requests are filed from
the Repos tab (below) or `orch stop`. The job detail page
has no plain Refresh button either; its own poll keeps it current.

**Result notices.** A result notice (an action's result, an in-flight Pause or Resume, a copied
command) appears inside a `role="status"` region that is mounted, empty, before the notice
(`StatusRegion` and `Notice` in `web/src/Notice.tsx`), so a screen reader that skips a live region
inserted together with its text still announces it; never write `<Alert role="status">`.

**Installed build.** Under the Factory status box, on every section except the Tour, a warning
shows `build.message` from
`GET /api/runner` when the installed build is older than the install checkout or its upstream
("built from X, main is at Y: pull, `npm run build`, `orch install`"; `installBuild` in
`src/ops/install-build.ts`, reading the stamp `npm run build` writes to `dist/build-info.json`).
While a controller runs, the advice says to run `orch stop next` first (`buildForStatus` in
`src/ops/run.ts`), since rebuilding mid-run halts it. It comes from the shared header's runner
poll, every refresh interval, but the server asks Git for it at most once a minute
(`INSTALL_BUILD_TTL_MS`, 60 s, in `src/server/read-cache.ts`; a rebuild, which changes the stamp,
is read at once), so a pull shows up to a minute late. The open questions in the same response
reuse a found checkout for `CHECKOUT_LOOKUP_TTL_MS` (30 s). `orch status` has no cache. Local refs
only, nothing is fetched; no stamp, or a failed request, shows nothing. Every Git read a GET route
reuses, and for how long, is in decision
[2026-12-13-dashboard-read-caches](decisions/2026-12-13-dashboard-read-caches.md); no action,
gate, merge, or controller reads one.

**Home** (`#/`, `web/src/Home.tsx`) is the landing view. Its **Needs you** list comes from
`GET /api/home` (`home` in `src/server/home.ts`, read-only, polled like the other sections) and
names each item's repository. The list is `needsYou` in `src/ops/needs.ts`, the same read model
`orch status` prints as **Waiting on you** and `GET /api/runner` carries as `needs` (ticket 0755);
each item also carries its `ticket` key, the job's `prUrl`, `remaining` (a merged ticket's unticked
boxes), each choice's `recommended` flag and `command`, and each `finish` entry's `command`. In this
order, each job once: every unarchived `needs-human` job with its `needed` sentence and one link per
choice (`choiceLinks`; an unavailable choice has no link, and a link opens this dashboard's own
port; when the installed orch cannot parse the worktree's factory.json, `needed` says so first and
`accept-policy` is unavailable); every unarchived completed job with an open PR and an acceptance
item not accepted for its verified head (`awaiting acceptance`, linking to the job page at its
panel, `?panel=acceptance`; from the items' own state, with or without a controller stop; when an
item has evidence to decide, the text adds the panel's URL and `orch job accept <job> <item>` /
`orch job reject <job> <item> --note "<why>"`); every unarchived completed job whose PR is not
merged and whose blocker is the controller's `runner.stopped` with a code `personMergeStep` gives a
step for (for example `workflow-changed`), with that step; every unfinished job that may
`accept-policy` (`policyDrift`, which reads the job's plan from Git: reused for `JOB_READ_TTL_MS`,
10 s, until the job row changes); and every `in-progress` ticket no unfinished job works on, with
`awaiting integration`, `merged, not closed`, or `in progress` from its newest job, plus the
`finishOptions` entries when its PR merged with boxes left (a `?finish=` link per way to finish; a
step after the merge links to the ticket page); then every open question ticket waiting on the
person (`question`, linking to the ticket page, with what its brief needs). Empty, it reads "Nothing
needs you." The Factory status box and Installed build warning above it are the shared ones every
section except the Tour shows.
When `orch ui` starts, the server records the modification time of `web/dist/index.html`; while
the file is newer, `dashboardStale` is true and Home warns that this server is older than the web
build and that `orch ui` should be restarted (no file, no warning). Home also links README,
getting started, workflow, dashboard, and decisions on GitHub's `main`, each in a new tab with
`rel="noreferrer noopener"`; nothing is fetched for them. Above **Needs you**, a prominent
**Tour** button opens `#/tour`.

**Acceptance panel** (`web/src/Acceptance.tsx`). A job with acceptance items
([workflow.md](workflow.md#acceptance-items)) shows "Awaiting your acceptance" on its page and on
its ticket's page, from `acceptance` in `GET /api/jobs/<id>` and `GET /api/tickets/<id>`
(`acceptanceView` in `src/ops/acceptance.ts`); a job without items shows nothing. One card per
item: its state in words (pending, accepted or rejected by whom and when with the note, stale,
missing), whether the job proposed it, and the evidence in place. An image is shown at the card's
width with a button that opens it at full size, `light.*` and `dark.*` side by side, and its
`alt` is the item's instruction; a video is a native player with `transcript.md` rendered beside
it; Markdown is rendered by `Markdown.tsx`, and a document also shows its diff against the merge
base when the file existed there (`GET /api/jobs/<id>/acceptance/<item>/diff`, read when the card
is shown, never polled; the server reuses an item's diff, per registered head, for `JOB_READ_TTL_MS`, 10 s); a question shows the proposed answer and its evidence; any other file is
a download link. **Accept** and **Reject** each open a confirm and post `accept-item` or
`reject-item` with the item and the digest on screen (a reject needs a note; a question also
takes your own answer), through `dashboardAction` like every action. Above the cards, a summary
lists each item that can be decided now with the same two buttons (they open that card's confirm),
and each card's evidence scrolls inside a capped height, so the buttons stay near the top of the
page and near their item; a summary decision shows its result in that row. While any item is not
accepted, Merge is disabled and says "N items await acceptance". The Tickets queue shows such a
ticket as `awaiting acceptance` (`BoardRow.awaitingAcceptance`), and the status mail links to
`#/jobs/<id>?panel=acceptance`, which opens the job page scrolled to the panel, and lists each
unaccepted item with its text evidence: a document copy whenever its bytes are UTF-8 without a NUL
(so a `.html` or `.svg` copy, a download here, is text in the mail), and for the other kinds only
the files this panel shows as text, each cut to 40 lines and 2,000 characters
([workflow.md](workflow.md#status-mail)).

The bytes come from `GET /api/jobs/<id>/artifacts/acceptance/<item>/<file>`: only a registered
path, only from inside the job's artifact directory, only while the file still has the registered
hash, behind the Host guard and the foreign-Origin refusal, with `X-Content-Type-Options:
nosniff`, `Cache-Control: no-store`, and `Content-Security-Policy: default-src 'none'; sandbox`.
Images, video, Markdown, and plain text are sent inline (Markdown as `text/plain`); `.html`,
`.svg`, and every unknown type are attachments.

**Tour** (`#/tour/<slide-id>`, `web/src/Tour.tsx` and `web/src/tour/`) is a technical product
demonstration of orch for an engineering team, presented by the author or explored alone;
[tour.md](tour.md) is its source document (audience, slide registry, reference snapshot, update
rules);
[2026-12-06-tour-shows-real-evidence](decisions/2026-12-06-tour-shows-real-evidence.md),
[2026-12-06-tour-opening-reads-and-links](decisions/2026-12-06-tour-opening-reads-and-links.md),
[2026-12-07-tour-boundaries-and-use](decisions/2026-12-07-tour-boundaries-and-use.md),
[2026-12-08-tour-revision](decisions/2026-12-08-tour-revision.md) and
[2026-12-08-tour-what-you-can-do](decisions/2026-12-08-tour-what-you-can-do.md)
are the decisions behind it. Each slide has its own address: `#/tour` and an unknown id open the first
slide, every slide change is a history entry, so Back, Forward, a reload, and a link out and back
all land on the same slide. It moves with Previous and Next, the left and right arrow keys
(ignored in a text field, while Help is open, and with a modifier), and a grouped section
navigator ("Tour slides": the groups Why, How, In practice, Where it fits and Wrap-up, the current
slide marked, a progress bar). On a wide screen it is the full list beside the slide; below the
theme's `md` breakpoint and while presenting it is a compact strip in the page flow above the
slide, each group's name then one numbered link per slide (named "<n>. <title>"), always visible,
never over the slide. After every slide change, however it was made, focus goes to the new slide's
heading. **Present** hides the app bar and shows the navigator as the strip; **Exit presentation**
(the same button) and Escape leave it, Escape closing Help first, and leaving the Tour ends it; it
is not in the URL. Nothing in the Tour opens, expands, or hides content: no disclosure, accordion,
dialog, tooltip, or "show more"; a test walks every slide and fails on any such element.

`REGISTRY` in `web/src/tour/slides.ts` sets the order and the groups; the slides live one module
per topic under `web/src/tour/` (`why.tsx`, `how.tsx`, `landscape.tsx`, `boundaries.tsx`) with
the shared parts: the slide layout (`Slide.tsx`: headline, one-line takeaway, visual, optional
detail) and the eight semantic treatments of `semantics.tsx` (agent judgment, code-enforced gate,
executed evidence, passing outcome, blocking finding, human decision, inferred relationship,
unavailable or incomplete evidence), each an icon, a label, and a palette role. It has thirteen
slides, with three static diagrams (the local controller and what leaves the machine, the
lifecycle of a full job in four sections, what happens when something goes wrong), two bar charts,
and the phase sparklines of `alternatives`. Below the theme's `md` breakpoint a drawing keeps the
width at which its smallest label is still readable and scrolls sideways in its own frame (ticket
0403). Every unordered list item and every box of a diagram carries a decorative icon from
`web/src/tourIcons.tsx` (inline paths, hidden from assistive technology; no icon package). It is
reached from the button on Home, not from a Sections tab. It is not about this installation's live
state, so the Factory status box and the Installed build warning are not rendered on it and the
runner poll rests. Help stays. The Tour reads `/api` only through `web/src/tourReads.tsx`: one
read, `/api/jobs/job-16793858`, once, when `what-it-records` is first shown, with GET, never
polled. A link out of a slide goes into the dashboard's own sections, but for one pull request,
the landscape analysis, and the repository on GitHub.

- **`beyond-coding`**: three operating models side by side (AI-assisted coding, a task-to-PR
  agent, orch), each with what you hand off and what you still do; no measured figure.
- **`what-orch-is`**: one diagram of the local controller between tickets and policy and an
  isolated worktree, calling Claude Code as the worker, with GitHub for PR, CI and merge, a dashed
  way out to a human decision, and a drawn boundary between what is local and what is external;
  then what orch decides against what agents decide.
- **`using-orch`**: three steps (file the ticket, run `orch start`, inspect the result), where each
  part of a delivered ticket is with a link to its page (Tickets, Jobs), the escalation brief with
  a link to Home, and the diagram of what happens when something goes wrong. It links to no
  installation's own items.
- **`how-it-works`**: the lifecycle of a full job as one diagram in four sections (Specify, Build
  and verify, Review, Deliver), three ways back (changes requested, a blocking review finding, CI
  failed), one dashed way out to a person, a legend naming each kind of step, and one line on the
  fast and CI-authoritative variants. What orch requires at each step is a table in
  [tour.md](tour.md).
- **`more-than-a-prompt`**: agents, orch and people side by side, and three rules orch enforces.
- **`what-it-records`**: eleven questions about a merged change, each with where to look and an
  "example" link to one real change of the author's installation; the dashboard ones are shown
  only when `GET /api/jobs/job-16793858` answers, so another installation shows only the pull
  request on GitHub. One line says the record is unsigned and the model that ran is not
  independently confirmed.
- **`already-operating`**: "Not a demo": the author's own figures in plain words, with no tiles.
- **`delivery-data`**: bar charts of the reviewer objection rate of Haiku against Sonnet in four
  roles while both were drawn (a group under 20 reviews draws no bar) and of the builders'
  first-pass verification, one line each on what was decided, every role's current model pool,
  and the snapshot's date with a link to Agents.
- **`guarantees-end`**: what orch checks before merge, after merge, and what you still own, each
  a list in its own panel, then the current scope.
- **`landscape`** and **`alternatives`** (`web/src/tour/landscape.tsx`) state only what
  [landscape.md](landscape.md) states, and rank nothing: where each tool puts the delivery
  decision, then one panel per orchestration system with a sparkline of the phases it handles
  against orch's (qualitative, with one shared key), and a table of what each coordinates and how
  delivery is governed. On a narrow screen the wide tables reflow: each row becomes a block of its
  cells, each under its column's name.
- **`what-you-can-do`**: the commands and skills a person reaches for most (`/log-todo`, `/adopt`,
  `/review-local`, `orch do <ticket>`, `orch start`, `orch status`, `orch ui` with the dashboard
  buttons it offers, `orch init --check`, `orch doctor`), each with one line of what it gives, then
  how `/review-local` relates to a job's reviews: the same simplifier and reviewer agents, recorded
  and gating in a job, recording and gating nothing in a session.
- **`what-changes`**: what changes when delivery is handed off, where orch is today, a question
  for the team, and the repository on GitHub, in a new tab.

`e2e/dashboard.spec.ts` fails if two labels of a drawing touch or one leaves it, on the diagrams of
the second, third and fourth slides and the charts of the eighth, and if any slide is wider than
the page, at 1920x1080, 1440x900, 1280x720, 800 and 390 pixels wide. It also runs axe on every
slide in both themes, with motion removed, expecting no WCAG A or AA violation, walks every slide
for one `h2` and no skipped heading level, works Next, the navigator and presentation mode with Tab
and Enter, and follows every link of every slide expecting only GET requests. [tour.md](tour.md) has
the final review and the walkthrough.

The e2e spec also runs axe on the app bar and the Jobs page's Job filters row in both themes, with
every Summary chip scanned filled and outlined (`MuiChip` in `web/src/theme.ts`;
the row gives an outlined chip the text colour itself, since its chips sit on the page background).

**Repos** (`#/repos`, `web/src/Repos.tsx`) has one row per repository identity among ticket repos,
job repos, the user's `mergeRepos` and `jobCheckouts`, and paused repositories, from `GET /api/repos/overview` (`reposOverview` in
`src/server/home.ts`). It runs Git for every repository, so it loads when the section opens and
from its Refresh button, never on a poll; the server reuses each repository's checkout and
readiness for `REPO_READ_TTL_MS` (30 s), so a Refresh within that time shows them as they were.
Each row's controller comes from the shared runner poll. A row shows:

- its checkout: the newest ticket's or job's recorded path that still exists, is a Git
  repository, and resolves to the identity (`repoCheckout` in `src/ops/repo.ts`), else why there
  is none;
- when the user's `jobCheckouts` names a checkout for it, "Jobs are created from <path>", or
  why that entry is refused and no ticket job is created (`jobCheckoutRefusal` in
  `src/ops/repo.ts`, decision
  [2026-12-26-job-checkout-setting](decisions/2026-12-26-job-checkout-setting.md)); the row's
  `factory.json` readiness is then that checkout's, and not ready while the entry is refused
  (never the recorded checkout's), or unavailable when that checkout did not answer Git. `GET /api/runner` carries the same entries as
  `jobCheckouts`;
- its controller: the runner poll's entry whose `key` is one of the row's `slotKeys` (the slots
  `scopesOverlap` matches with the row's scope), with its ticket, job, and stop requests, else
  `idle`. While the whole-queue controller has an open slot, a leading **Every repository** row
  shows it;
- ready, in-progress, and blocked ticket counts (the server's `ready` and `blockedBy`);
- its open PRs (a recorded PR neither merged nor closed), with their phase and CI chips;
- `factory.json` readiness (`checkReadiness` on the checkout): status, detail, and next step; a
  `ready` row shows only the chip, except a checkout that is only behind origin, which also says
  so (decision
  [2026-12-21-behind-origin-checkout-is-ready](decisions/2026-12-21-behind-origin-checkout-is-ready.md));
- an **Auto-merge** switch (`mergeAuthorized`);
- verify flakes over the last 7 days: `verification.flaky` events of its jobs out of the
  verification runs completed then, as "n of m runs", or "Unavailable" with no runs.

**Stop next** and **Stop** show on a running controller. Both post
`{ action: 'stop', which: 'next'|'now', slot }` to `POST /api/controllers/stop` (`stopController`
in `src/ops/actions.ts`). The server takes the slot only from the keys `runnerSlots` lists,
refuses (422) a slot with no live controller now, files `requestStop`, and returns at once: no
wait, no discard of an interrupted session, no signal. Stop asks first: the Claude session is
ended and the job kept as it is for `orch resume`. The next runner poll shows the request.
**Start** (no open overlapping slot and no whole-queue controller, a ready ticket, and a
checkout) and **Resume** (an interrupted slot with a checkout; the whole-queue slot needs none)
copy `orch start --repo <checkout>` or `orch resume --repo <checkout>` (`orch resume` for the
whole queue), the path double-quoted when it holds whitespace, and show "Run this in a terminal".
They send no request. A row without a checkout shows the reason instead.

The **Auto-merge** switch posts `{ repo: <identity>, enabled }` to `POST /api/repos/merge`
(`setRepositoryMerge` in `src/ops/actions.ts`). Turning it on asks first: the controller and
`orch job merge` may then merge this repository's verified PRs without a click, and every merge
check still applies. Turning it off posts at once. The server picks the checkout by the same rule
and runs `setMergeAuthorization` on it (the `orch factory config merge` operation, other keys
kept), after `setMergeForRepository` in `src/ops/merge.ts` checks that the checkout still
resolves to that identity; otherwise it refuses and writes nothing. With no checkout, disabling
removes the identity from `mergeRepos` and enabling is refused, so the switch is disabled with
the reason.

**Pause** and **Resume**, in each row's Actions, post `{ repo: <identity>, paused }` to
`POST /api/repos/pause` (`setRepositoryPause` in `src/ops/actions.ts`, the `orch repo pause|resume`
operation by identity, never a path; a malformed body is 400, an identity nothing knows 404).
Pause asks first and says that jobs in progress continue: it blocks the repository's open tickets
(the Tickets page shows the reason "repository paused" with its other block reasons) and stops,
cancels, and signals nothing (decision
[2026-12-09-pause-stops-only-new-work](decisions/2026-12-09-pause-stops-only-new-work.md)). Resume
posts at once. While its request is in flight the button stays enabled and focused and reads
"Pausing…" or "Resuming…" with `aria-busy="true"`; a status line above the table, one per request
in flight, names it until that request's result or error replaces it. A paused row carries a
"paused" chip, and a paused repository always has a row, so
it can be resumed after its last ticket and job are gone.

A repository's detail (`#/repos/<encoded identity>`) lists its tickets (`/api/tickets?repo=`),
its jobs (`/api/jobs?repo=`), and its runs aggregate (`GET /api/runs?repo=<identity>`, the Runs
rules restricted to its jobs), each with a link to the matching section. An unknown identity says
so.

**Runs** leads with the **headline metrics** of `orch metrics` (`headline` on `GET /api/runs`):
unattended rate, interventions by cause (one line per cause, by count, the `runner-stopped:*` causes
under one heading), time to merge (median and P90), repeat build rate,
verification wait (median and P90), and verification failure rate, all from
`metrics(store, { repo, since, until })`. Two selects above the table filter it: **Repository**
(`/api/repos`, or all repositories) sends `repo`, and **Period** (all history, last 7 days, last 30
days) sends `since`, taken at each request; the route also accepts `until`, and refuses a bad
instant with 400 as `GET /api/metrics` does. The period applies to the headline and the incident tables only, by when a job
finished; the repository applies to the whole view. The two rates `metrics()` has only as counts
(repeat build visits over build visits, failed verification runs over runs) are divided on the
server; the client computes no metric (it only counts jobs for the two selects' option labels:
under all history the repository's jobs, as Total jobs, and under a period those that finished in
it, from `jobs` on the response, every repository's jobs with their finish times whatever `repo`
is). A rate shows its counts, a duration whose samples were not
all recorded shows "n of m" after it, and a value with nothing to measure reads "Unavailable".
Each label's tooltip, on hover or focus, is its definition from the response, the same sentence as
in [metrics.md](metrics.md#headline-metrics-dashboard).
The adjusted unattended rate sits beside the unattended rate, and three tables follow the headline:
incidents by class, incidents by cause (each job id a link to `#/jobs/<id>`), and the incident
trend by finish week, all narrowed by the same repository and period
([metrics.md](metrics.md#attribution-readings)).

Below the headline, the older tables are unchanged. The view (`GET /api/runs`, `runs` in
`src/server/api.ts`) aggregates every job in every repository,
archived ones included, from rows already stored; nothing is estimated, and a value that cannot be
measured is null and reads "Unavailable". `total` is every job; `completed` and `cancelled` count
those statuses; `active` counts `pending`, `running`, `blocked`, `interrupted`, and `failed`.
`completionRate` is completed / (completed + cancelled). These five come from the `orch metrics`
read model (`metrics(store, { repo })` in `src/ops/metrics.ts`, [metrics.md](metrics.md)). Average and median duration cover
completed jobs only, from `createdAt` to the finish the board's Elapsed uses (`completedAt`, else
the newest `job.completed` or `job.cancelled` event); completed jobs with no known finish are
counted in `durationUnknown`. `completedPerHour` is completed jobs divided by the hours from the
earliest `createdAt` of any job to the latest finish of a completed job, over the whole history.

Below them, **Trust and cost** compares `full` and `fast` jobs (`trust.full`, `trust.fast`), and
**Merged tickets** (`tickets`) lists every ticket the factory merged, newest merge first, both over
the whole history. A merged job has `prState = 'merged'`; a merged ticket has at least one merged
job with its `ticketId`, and its merged job is the one with the newest finish (ties by job id),
which also gives the ticket's mode, `rounds` (`jobs.round`), and `ciRepairs` (`jobs.ciRepairs`).
Per mode, `finishedJobs` counts completed and cancelled jobs; `escalationRate` is finished jobs
with a `job.blocked` event / finished jobs; `firstPassRate` is merged jobs with `round <= 1` and no
`job.reworked` or `job.blocked` event / merged jobs (ticket or not). Each rate is null with no
denominator. `jobs.round` also rises on base-integration rework, so the first-pass rate is
conservative. A ticket's `escalated` is true when any of its jobs has `job.blocked`, and
`jobCount` counts all its jobs. Cost sums every job of the ticket that has a recorded value, the
cancelled ones included: Elapsed is the sum of each job's `createdAt` to finish (as above), Agent
time the sum of its `runner.session` `seconds`, and tokens the sum of its recorded sessions, with
`tokenJobs` the jobs that had any; a ticket with no recorded value reads Unavailable, never zero.
The Merged tickets table shows tokens as the Usage section's weight, in its Weight column, and
reads "No merged tickets yet." when there are none. The mode's medians and
maxima of rounds, CI repairs, Elapsed, Agent time, and tokens are over its merged tickets with a
value, and null (Unavailable) when none has one; the token median is plain total tokens (input +
output + cache read + cache creation), not weighted. The caption counts the merged tickets with
recorded tokens.

**Agents** (`GET /api/agents`, `agents` in `src/server/api.ts`) opens with a read-only **Models**
table: each role's configured pool as `orch factory config` resolves it (`poolFor`), with the
config file's path; models are edited in that file. It then shows two tables, Reviewers and
Stages; every role in `ROLES` (`src/core/roles.ts`) is in exactly one, in `ROLES` order. Only
finished runs count, so in every row Runs is the sum of its outcome columns. Average and Median
take measured runs only (a duration above zero); a caption under a table names the roles with runs
without a duration and how many. **Reviewers** (Role, Runs, Pass, Changes with its share of Runs,
Average, Median) has every `review` role, one run per `reviews` row with a verdict, timed
`completedAt - createdAt`, plus `spec-challenger`, one run per registered `spec-review-N.md`
artifact (`SPEC_REVIEW_PATH` in `src/core/artifact-rules.ts`) whose `VERDICT` marker gives Pass or
Changes; each pass is timed from the latest `spec.md` registration (`artifact.registered` or
`artifact.replaced` event) at or before it and, for N > 1, after `spec-review-(N-1).md`, to its
own registration; a pass with no such start is unmeasured. **Stages** (Role, Runs,
Completed, Failed, Escalated, Sent back, Cancelled, Interrupted, Average, Median) has
`spec-writer`, `builder` (full jobs), `fast-builder` (fast jobs), `simplifier`, and `approver`, one
run per `stage.started` of their stage paired with its end by the same rule as `orch job usage`;
the end `stage.completed`, `stage.failed`, `job.blocked`, `job.reworked`, `job.cancelled`, or
`job.interrupted` picks the column. Stage time includes coordinator work.

Both tables end with **Total time** and **Tokens** (ticket 0083). Total time is the sum of the
measured durations Average and Median use (Unavailable when none is measured). Tokens is the
role's token total as the Usage tab's cost weight (`WEIGHTS` in `web/src/Usage.tsx`), over every
recorded session that carries a per-agent split (`token_usage.agents`, decision
[2026-11-28-agent-tokens-at-record-time](decisions/2026-11-28-agent-tokens-at-record-time.md)):
`recordSession` puts each subagent file's tokens under the role whose `agent` in `ROLES` is its
`agent-<id>.meta.json` `agentType`, the main transcript's under the coordinator, and anything else
(no, oversized, or unreadable meta, or an agent type no role names) under other, counting a
message once, in the file it was last read from. Rows recorded before the split stay unattributed:
they count in no role's Tokens, and until one session is attributed every Tokens cell reads
Unavailable. A caption gives the coordinator and other totals and "tokens attributed for N of M
recorded sessions". Stage Total time includes coordinator work while role Tokens do not (the
coordinator's share is shown only on its own), so the two columns are not a rate.

Below them the Agents tab compares models within each role (`byModel` and `notes`, decision
[2026-11-25-attributed-findings](decisions/2026-11-25-attributed-findings.md)); rows are keyed by
role, model (`not recorded` for a job without a `models.drawn` event), whether the model matched
its author's, and `fellBack`. The model is the one the role ran: its draw, or after a
`models.fallback` event the fallback (decision
[2026-11-26-per-model-limit-falls-back](decisions/2026-11-26-per-model-limit-falls-back.md)); rows
from a job with such an event are separate and their Model cell ends "(fell back)", so they can be
left out of a comparison. **Reviewers by model** counts reviews, objections (CHANGES) and their rate, rounds
where the reviewer was the only objector, and its attributed blocking findings: real catches
(fixed, and it passed the next round), fixed but changes again, unresolved (fixed, no next-round
verdict), false alarms (declined, overruled by an APPROVE, vanished), and escapes, with the median
review time. Escapes are over (job, reviewer) pairs where the reviewer passed: `of` is those pairs,
each on the row of the reviewer's latest PASS in the job, and `total` the pairs where a CI repair
followed the round it passed, or the job has a `confirmed` or `inferred` cause (`orch ticket
cause`) and it passed the last round. The cell reads `1 of 4 (CI repair 0, confirmed 1, inferred
0; suspected 2 not counted)`: each split counts pairs with at least one such cause, so they do not
sum to the total; `suspected` is shown, never counted, and `rejected` is ignored. Captions say open
findings and unattributed rounds are left out, that escapes come from recorded causes and inferred
is a blame candidate, and that tokens per model are not measured for reviewers (per-role Tokens
are). **Spec challenger by model** gives reviews, objections, and the Median of its measured
passes (timed as in Reviewers); **Same or different model as the author** gives reviews and
objections. **Builders by model**
(builder, fast-builder, spec-writer by the job's draw) gives jobs, first-pass verification, mean
review rounds, CI repairs, escalations, and whole-job tokens per job over jobs with recorded
sessions (Unavailable when none has). **Notes** come from `src/core/model-notes.ts`: counts only
below 20 reviews or jobs, else a two-proportion z-test (|z| >= 1.96 states the direction) or a token
ratio, each with its n and a confidence label (low < 50, medium < 200, high). Nothing acts on them.

**Usage** (`GET /api/usage?hours=<24|168|720>`, `tokenUsage` in `src/server/api.ts`, read model
in `src/server/token-usage.ts`) charts token use per UTC hour (labelled in local time) over the last
24 hours, 7 days, or 30 days, the current partial hour included; any other `hours` is a 400. It
reads the Claude Code transcripts of every job, archived included, with a claude-code
`session.attached` UUID: every such session, its main `<ref>.jsonl` and its
`subagents/agent-<id>.jsonl` files, found by `discoverSession` in `src/server/transcript.ts` (shared
with the Session tab) and read whole through `readConfined` only. Each assistant record's `usage`
gives four counts kept apart: input, output, cache read, cache creation. Sidechain records count in
subagent files and are skipped in the main file, as the Session tab does. Records are deduplicated
by `message.id` over one fixed order (jobs by id, sessions oldest attach first, main file then
subagent files by name, lines in order); the last line for an id is counted, in its job and hour. A
job's span runs from its first claude-code attach to now, or to `max(updatedAt, completedAt)` once
completed or cancelled. A job whose span misses the range is not read and not listed; a file last
modified before the range starts is not read and is not a gap. A main transcript not found or
refused, a refused `subagents/` directory or file, a file over `USAGE_FILE_BYTES`, past the
request's `USAGE_TOTAL_BYTES`, or beyond `USAGE_SUBAGENT_FILES`, makes the job _missing_: every
bucket overlapping its span lists the job id in `missing` and is drawn hatched and outlined with
its text label ("missing data for ..."), never as a plain zero; the job's row carries the reason
and the total's `complete` is false. The page shows the total per kind and overall, a stacked
bar chart (SVG, no chart library), and a per-job table linking each job. The client adds a cost
weight in plain-input-token equivalents, `input x 1 + cache creation x 1.25 + cache read x 0.1 +
output x 5` (`WEIGHTS` in `web/src/Usage.tsx`; approximate API price ratios, not a bill), shown
whole beside the counts in the total and per job. The chart plots weight per hour, each kind at
its weighted share, with a weight axis, local-time ticks, gridlines, and a readout of the hour's
weight and four counts on hover or keyboard focus. Sessions already
recorded in the `token_usage` table (one row per session ref, counts per UTC hour; decision
2026-11-24-recorded-token-usage) are summed from the database by their own hours and never read or
flagged; only unrecorded sessions are read live as above, and a stored job with no
`session.attached` (backfilled) is listed in any range holding one of its stored hours. A session is
recorded once, from all its files read in full: when the controller's child exits, when this view
reads a session of a completed or cancelled job live (the only write a GET makes; a failure is
ignored), and by `orch usage backfill`, which matches a transcript to a job only when its first
`cwd` is the job's worktree path and reports what it could not match. A session with any file
missing, refused, or over a cap is not recorded and stays live-read. Decision
2026-11-24-dashboard-token-usage-from-transcripts, partly superseded by
2026-11-24-recorded-token-usage.

**Health** (`GET /api/health?hours=<24|168|720>`, `health` in `src/server/health.ts`) is the same
UTC-hour buckets as Usage for a later chart; no view shows it yet. It returns `series` (id, label,
group, unit) and, per bucket and in `total`, one value per series, all derived from events and rows
already recorded, archived jobs included: **errors** (stage failures and escalations by stage,
escalations by reason, failed verification runs, failing CI, CI repairs, refused merges, and one
`stop.<code>` series per controller stop code seen in the range), **reviewers** (finished reviews
and CHANGES per reviewer, spec challenges, sent-back counts, median review rounds of finished
jobs), and **throughput** (verified ticket merges, completed jobs and their median duration, ended
CI waits and their median). Completed jobs, verified ticket merges, ended CI waits, and failed
verification runs use the per-sample definitions `orch metrics` uses (`finishedAt`,
`deliveredTicketMerge`, `ciWaitSamples`, `failedRun` in `src/ops/metrics.ts`); failed verification
runs are counted from `verification_runs` rows at their `completedAt`, not from events. A count is 0 in an empty hour; a median counts in the hour its span
ended, is `null` with no spans, and its total is the median over the whole range. Any other
`hours` is a 400. It writes nothing, and nothing decides from it.

**Job board** (all repositories): repository, title and id, stage, status, session, branch and
worktree, review round, reviews, elapsed time, start time, last update, PR link and CI rollup.
The PR link reads `#<n>` (or `PR` when the URL has no `/pull/<n>`), with the PR phase chip beside
it saying where the PR stands; a row without a PR shows `—`.
Started is the local date and time of the job's first stage start (`jobs.startedAt`, stamped once
by the first `start` transition, not at creation; `—` before then or for jobs older than the
column), and unstarted jobs sort after started ones when ascending. Elapsed is
wall-clock time from job creation until it completed or was cancelled (until now while active),
blocked and waiting time included; a finished job's value stops at its terminal transition
(`completedAt`, else its newest `job.completed` / `job.cancelled` event) and shows `Unknown` when
neither is recorded, and a span under a second shows `<1s`. When the rows
shown come from more than one repository, the caption under each title adds a short repository
label after the id (the identity's last segment, or a longer trailing path such as `acme/alpha`
when two repositories share a basename; hovering it shows the full identity), whether or not the
Repository column is shown; narrowing the board to one repository drops it. The Reviews
column is one rollup chip for the current round: `n/n pass` (green) when every reviewer passed,
`p/n, k pending` (neutral) while some are pending and none requested changes, `c changes` (amber)
when any did, and nothing before the round has reviews; hovering or focusing it lists each reviewer
and its verdict. Beside it, `n blocking` (red) shows the blocking-finding count from the current
round's consolidation when it is above zero; there is no separate Blocking column. Both are
current-round only: while a new round is open, earlier rounds' verdicts and blocking counts are
not shown on the board (they stay in the detail view's Reviews and Findings tabs). The Round column
reads `-` before the first review round and `N / M` from round 1 on (round N of at most M); its
tooltip says so in words ("Review round 2 of at most 3", "No review round yet (at most 3)"), and
the same words are the text assistive technology reads.

Header tooltips (on hover or focus of the sort button, as its description, so its name stays the
label) define Elapsed and Started as above, and four more: **Round** (review rounds used of the
most allowed, and the repairs line as CI repairs), **Reviews** (the current round's rollup and its
blocking count), **Updated** (when the job row last changed, not session activity), and **PR / CI**
(orch's recorded view, not GitHub's live state; from the dashboard only Merge or Refresh PR
refresh it).

The Stage column is the workflow position, shown as a **progress strip**: eight steps in order,
Spec, Build, Simplify, Review, Approve, PR, CI, Done, each drawn with a glyph for its state (`✓` done, `▶`
current, `■` stopped, `○` not started; colour, from the active light or dark scheme, is only a
second cue), followed by a short label such
as `Build`, `CI, needs human`, `Build, interrupted`, `Review, cancelled`, or `Done`. The strip is in
the Tab order; hovering or focusing it lists every step with its state, and its accessible name
states all eight. The model is computed on the server (`progressOf` in `src/server/status.ts`) from
the job row and the newest `job.blocked` event the board already loads, and shipped on each row as
`progress`. Exactly one step is current or stopped; steps before it are done and steps after it are
not started, even when an earlier pass reached them (a job reworked from CI back to Build shows
Spec done, Build current, the rest not started). A pending or running job (including a stale one)
is current at its stage; an interrupted, failed, or cancelled job is stopped at its stage; an
escalated job (`needs-human`, never itself a step) is stopped at the `from` stage of its newest
`job.blocked` event, else at its `returnStage`, so a CI escalation after the repair budget is spent
reads `CI, needs human` though it would return to build; when neither names a delivery stage no
step is marked and the label is `Needs human`. A completed job has all eight done; a cancelled job
never shows Done. The spec challenge (`spec-review-N.md`) is not a ninth step: `progress.specChallenge`
(`specChallengeState` in `src/core/workflow.ts`, from the artifact rows the board already loads)
is its verdict, `pending` while the current `spec.md` has no challenge at stage spec, else the
newest challenge's `changes` or `pass`, and `revised` when a challenge reviewed an earlier
`spec.md` or `spec-review-2.md` exists. It is null for a fast job, before `spec.md`, and for a job
past spec with no challenge. When it is set, the Spec step's tooltip line and accessible name add
it after the step's state (`Spec: done, spec challenge passed after a revision`, `Spec: current,
spec challenge pending`). Sorting the column orders by that workflow position. The status column is the
execution state, kept separate so a job stopped in
`build` never reads as done. Its states (each with a glyph and label, never colour alone):
`running` means the status is `running` and a session renewed its lease recently (a live lease, not
proof that a process is alive now); `stale` means the status is still `running` but the lease lapsed
without renewal, so the session may no longer be working or may only have missed a renewal;
`interrupted`, `failed`, `needs human`, `idle` (pending), `completed`, and `cancelled`, which is grey
and never styled like a success. A completed job's label says how it ended, from recorded fields
only (`outcomeOf` in `src/server/status.ts`, in this order): `completed: merged` when the recorded
`prState` is `merged` (orch's record, updated by Merge or Refresh PR, not GitHub's live state);
`completed: PR ready, checks passed` when it completed on GitHub's verdict and the PR is ready with
CI still passing; `completed: human close-out`; otherwise plain `completed` (a legacy job, a draft or
closed PR, or CI observed failing after completion), never a guess. Workflow completion is not a
merge: only the first label says the PR was merged. A lapsed lease never reads as `running`; each chip's tooltip, and
the detail view, carries the full meaning of its state. Under the chip, one line says why a stopped job stopped, derived from
persisted fields only (`src/server/status.ts`): the latest `job.blocked`, `stage.failed`,
`job.interrupted`, or `job.cancelled` event and its recorded reason, the `decision.md` marker, the
consolidation's BLOCKING count, and the newest verification run. When the state does not classify an
escalation the line says so (`Escalated from build`) rather than guessing. The line wraps to two
lines before its ellipsis and is dotted-underlined; hovering or focusing it (it is in the Tab order)
shows the full text, prefixed with the blocker label, in a tooltip. Jobs a session may resume
get a **Copy resume** control. A live job whose verification recently failed in a way that looks
flaky (`flake` on the row, from the newest `verification.flaky` event; see `docs/workflow.md`)
shows a **Likely flaky test** line naming the test, on the board and in the detail's status panel.
It is history, not state: it names its run and head, never blocks, and is hidden once the job
finishes or a newer run passes. When other live jobs fail the same test (`flake.sharedWith`), the
line reads **Likely machine-wide flaky test (also failing in ...)**, naming them. Filter by repository and by **Show**: `current` (the default, every
unarchived job), `active`, `needs human`, `running`, `stale`, `failed` (failed or interrupted),
`idle`, `finished`, `cancelled`, or `archived`, each labelled with its count; plus a free-text
**Filter** box matching title, id, repository, stage, status, session, or branch. The
summary chips (`n running`, `n stale`, `n need human`, `n failed`, `n idle`) are toggle buttons for
the matching Show option and carry its count; pressing the pressed chip again returns to `current`.
Counts are taken from the selected repository's jobs, before the text filter, and are left off until
the first response arrives; the board reads every repository's jobs and narrows to the chosen one
in the client, so Repository's options count each repository under the current Show. The page refreshes every few seconds while visible. The first load of
the board or a job's detail shows a progress bar; after that a thin `Refreshing` bar in a fixed slot
under the app bar shows while a poll is in flight. Archived jobs (see **Archive** below) are left
out of every filter except `archived`, which shows only them, each marked with an `archived` chip.
The chips and the Filter, Repository, and Show controls sit in a **Job filters** row
(`role="search"`) below the app bar and the Factory status, laid out like the Tickets page's
filter row; the app bar itself shows the same logo, sections, running dots, Help, and GitHub link on every section. The
row appears only on the board (`#/jobs`), the controls wrapping together as one group; a job's
detail page has no board to filter, so the row, summary chips included, is not rendered there, and
the filter values are kept for the return to the board.

The board is a plain MUI table (`web/src/JobBoard.tsx`, no data-grid package). Clicking a row, or
focusing it and pressing Enter, opens the job; the buttons, links, and chips inside a row act on
their own and never open it. Clicking a header
sorts by that column, ascending then descending (`aria-sort` says which; Reviews sorts by blocking
count). With no sort chosen the board orders by attention, in the client: needs human, last reported
running (stale), failed or interrupted, running, idle, then completed and cancelled, most recently
updated first within each group; `GET /api/jobs` keeps its own order (newest created first). The
server reuses the board's database reads while the database is unchanged (keyed by `Store.dataVersion`,
at most `BOARD_READ_MAX` filters; a write by any process is a miss at once) and computes liveness and
elapsed times on every request. The
**Columns** menu shows or hides every column except Job, Status, and Actions; Repository, Session,
and Branch / worktree start hidden. The choice is a per-browser view preference in `localStorage`
(`orch.board.hiddenColumns`), not job state. On a narrow display the board also hides columns by
width, in CSS on top of that choice (a column the menu hides stays hidden; one it shows may still
be hidden by width, and the menu does not say so): below 1024px it hides Repository, Session,
Branch / worktree, Elapsed, Started, Updated, Round, and Reviews, and below 900px also Stage. Job, Status,
PR / CI, and Actions are never hidden by width; the Status cell wraps, and below 1024px the PR /
CI cell wraps too and Job narrows, so they and every Archive, Copy resume, and PR control stay on screen at 800px.
The table still scrolls sideways if real content is wider. The Actions column holds **Archive** on each finished,
unarchived row and **Unarchive** on each archived row (so under Show: archived). Both are compact
text buttons, styled like Copy resume, with a tooltip saying what they do. Either opens a
plain Cancel / Archive (or Unarchive) confirm. Only finished jobs qualify; finishing releases a job,
but a session may have claimed it again (to observe CI), so the board always sends `force` to take
it over; the server decides as for any action, and the board reloads afterwards.
Nothing archives automatically. **Archive old finished jobs**, above the table, asks for N (a whole
number of at least 1, default 14) and makes one `POST /api/jobs/archive` with `{ days }`
(`archiveFinished` in `src/ops/actions.ts`): every unarchived completed or cancelled job that
finished more than N days ago (`completedAt`, else its newest `job.completed` or `job.cancelled`
event) goes through the same per-job Archive, so each records `job.archived`. The answer lists the
archived ids and the skipped ones with why (for example `finish unknown`).

**Job detail** (`#/jobs/<id>`) is polled from `GET /api/jobs/<id>`; its Git reads (the
worktree in the plan, base conflicts, the review check's status, the merge history) are reused
for `JOB_READ_TTL_MS` (10 s) until the job row changes, so a commit in the worktree shows within
ten seconds and an action's result at the next poll. It has twelve tabs, in this order (`TABS` in
`web/src/tabs.ts`):
Overview, Spec, Build, Reviews, Findings, Decision, Artifacts, Events, Session (the Claude Code
transcripts), Git, Verification, and PR. The Overview reads top-down as a summary: three outcome
lines, then the request (rendered as Markdown; one longer than eight lines shows its first eight
behind **Show all**), the tickets the job filed (`filedTickets`, each a link; nothing when there
are none), then Progress and the Timeline, then the agent's plan. **Reviews** is
`Round N of M` with the current round's rollup chip (the board's `reviewRollup`, from that round
only), the rework count (the timeline's `back` entries), and the newest consolidated round's
blocking count when above zero; `No review round yet` before round 1; absent for a fast job.
**Verification** is the latest run's status and tested HEAD (a commit link when known) with
`valid for HEAD` or `stale: <reason>` from `plan.verification`; when the plan has no run (the
worktree is gone, or there is no plan), the status and commit of the run that stands for the
verified head (`verifiedRun`, the merge receipt's rule: `ciHead`, else the newest passed run's
head); `Not verified yet` only with neither. **Human review**, only when the repository's policy
declares the `humanReview` command, is `required — <reason>` or `not required`: the answer
recorded for the verified head (`humanReview` on the job read model, from `humanReviewStatus` in
`src/ops/receipt.ts`; never computed in the browser), with the head it was recorded for when the
current head is another commit. The reason is the command's own output and is shown as plain
text. The Verification tab shows the same line with a link to the command's log, and when the
answer is `required` and the PR is ready with CI passing (`mergeWaits`), the status box says the
merge waits for a person and why. **Delivery**, only once a PR is recorded, is the PR
link, the PR phase chip, and the CI line verbatim. The **Timeline** sits behind a
`Timeline: N steps` control, open on a job in flight and closed at first on a completed or
cancelled one. Last, in muted text under **For the agent session**, come the plan's next
step and agents and the models drawn, only the roles of the job's mode (or the `Plan unavailable`
warning); a completed job has no such block. The status box's **Next:** line is absent on a
cancelled job and on a completed one whose PR is merged. Beyond the Overview
there are tabs for the spec, build summary, review history per round (the job's current round is
labelled `Round N (current)`; one collapsed panel per reviewer whose header shows the reviewer, verdict,
and summary; expand it for the full review text; each round with reviewers has **Expand all** and
**Collapse all** for its own panels, disabled when they would change nothing), consolidated
findings per round, the approval decision, registered artifacts (size, marker, hash), the event
log, Git state (branch, HEAD, ahead/behind base, commits, changed files, uncommitted files; once
the PR is recorded merged, "Merged into `<base>`" with the PR link and merged head, the commits
and files from the merged head's recorded verification, and only commits made since the merge as
outstanding, never the current ahead/behind), and the PR with its CI state. Buttons below the header open the worktree in VS Code
(`vscode://file/...`) and the PR on GitHub. The header is two lines. The first is the title, the
job id, the status chip, the same progress strip as the board (in place of a raw stage chip), and
the round as `Round: none` or `Round N / M` with the same tooltip (plus `archived` and
`refresh failed` when they apply). The second is delivery: the repository, the branch, the PR as
`PR #<n>` (or `PR` when the URL has no `/pull/<n>`), the PR phase chip (left out while it would
repeat the CI chip's `CI running` or `CI failing`), the compact CI chip when CI was observed or the
job was closed out, and `updated <ago>` with the exact time in its tooltip. A field without data is
left out, never shown as `—` or `none`, and long values wrap rather than clip. The branch tooltip
names the base (`into <base>`). The branch links to `<repo>/tree/<branch>` on GitHub (`links.branch`,
derived from a `github.com/<owner>/<name>` repository or the PR URL, with no network call) only once
it is known to be on the remote: a recorded PR or a `branch.pushed` event. Before that it is plain
text, with `not pushed yet` in its tooltip. The owner session and its lease (`lease until|lapsed
<ISO>`) are in the status chip's tooltip, and as an `Owner …` line in the status panel's Details
whenever an owner is recorded, live or lapsed. Details also always has a visible branch line,
`Branch <branch> into <base>` (with `, not pushed yet` when the header tooltip says so) or
`Base branch <base>` before a branch exists, so nothing in a header tooltip is reachable only by
hovering. The update time is a `<time datetime>` element. The Overview's
**Progress** section is: every step in order with the same state as the strip and the times the
timeline knows (`started …`, `completed …`, or `completed earlier …` for a step the current pass
has not redone), with the spec challenge as a sub-item under Spec when there is one (`Spec
challenge: pending`, `changes requested`, or `passed`, plus ` (spec revised)`, with the `▶`, `■`,
or `✓` glyph), then the **Timeline**. Times read relatively (`5m ago`), with the local date and
time, zone included, in the tooltip (the `When` component; its `<time datetime>` keeps the ISO
value). The timeline is built by `timelineOf` in `src/server/status.ts` from every event of the
types in `TIMELINE_TYPES`, uncapped: `stage.started`, `stage.completed` (with the review round
and whether it requested changes), `stage.failed`, `job.blocked`, `job.resumed`, `job.reworked`, `job.interrupted`, `job.cancelled`,
and `job.completed`, oldest first, each with its time and a plain label. A last allowed review
round that asked for changes with `BLOCKING: 0` reads `no blocking findings at the round limit,
on to Approve`. Going back (changes
requested, rework from PR or CI, resume to an earlier stage) is a new entry, never an edit to an
earlier one. An entry whose step has a tab (`STEP_TAB` in `web/src/tabs.ts`: Spec; Build and
Simplify to Build; Review to Reviews; Approve to Decision; PR, CI, and Done to PR) is a link-styled
button named `Open <tab> tab: <label>` that selects that tab, but only while the tab is available;
otherwise the entry is plain text. The Events tab alone loads the newest 500 events
(`eventsCapped` on the detail says when it hit that cap).
The tab labels say what each tab holds, one meaning per count, and the count is part of the tab's
accessible name: `Reviews (N rounds)` counts review rounds (never reviews), `Findings (N
blocking)` is the newest consolidated round's validated `BLOCKING` marker (plain `Findings` when
that round has none), `Artifacts (N)` counts registered artifacts, and `Events (N)` counts the
events loaded (`Events (500+)` at the cap). A tab whose empty state is useful stays reachable and
says so in its label: `Reviews (0 rounds)`, `Findings (empty)` before any consolidation,
`Artifacts (0)`, `Events (0)`, `Git (empty)` without a worktree or merge, and `Verification
(empty)` with neither verification state nor a recorded run; it is also set in italics. Spec, Build, Decision, and PR
cannot have content until `spec.md`, `build.md`, `decision.md`, or a PR URL or `pr.md` exists:
they are `aria-disabled`, and one line under the tab strip (`Not available yet: …`) gives each
one's reason, which is also the tab's accessible description. Activating one changes nothing,
and arrow keys skip it. The shown tab is the one last picked when it is available and Overview
otherwise, decided on every render, so a tab that becomes unavailable on a poll or another job
falls back to Overview and returns when it is available again. `web/src/tabs.ts` holds these
rules (`detailTabs`, `resolveTab`); deep links to tabs must use those two functions, never a rule
of their own.

The **Verification** tab shows the latest run expanded: its id, status, tested HEAD, and checks
table (check, command, status, exit, duration, log). Under a run's checks, **Failing tests** lists
the tests recorded for it (`verificationRuns[].failures`), each with its check and its class over
the last 30 days (`baseline`, `intermittent`, `regression-candidate`, `unknown`, as in
`orch verify history`); a label, not a verdict, and absent when the run recorded none. Every earlier run of the job
(`verificationRuns` on the detail, newest first) is listed below it collapsed; its summary shows
`#<id>`, the status, when it completed (relative, exact time in the tooltip) and how long it took
(or when it started, for a run that never completed), and the short sha it tested as text, since
the summary is a button and holds no link; opening it shows the tested commit as a commit
reference and its checks table with its log links. Only the
latest run carries a validity statement (`valid for HEAD` or `stale: <reason>`, from the plan);
an earlier run is history, so its status chip is never green and it says nothing about HEAD.
Without a worktree there is no plan state to judge a run against: the recorded runs are still
listed, the newest expanded, with no validity statement at all, and the tab says
`No worktree; nothing verified.` only when no run was recorded either. Durations read to the
second: `<1s` under a second, then `42s`, `9m 06s`, `1h 02m 03s`. A command's directory is named
(`in web`) only when it is not the worktree root.

The **Events** tab lists every loaded event, newest first, in a fixed-layout table that cannot
widen the page: Time (relative, with the local date and time and its zone in the tooltip), Type,
Actor (one line, cut with an ellipsis, the full value in its tooltip), and Summary. The summary is
one line built on the client by `eventDetail` in `web/src/format.ts` from the fields the event's
type records; the type is in its own column, so the cell does not repeat it (`eventSummary` is the
same line with the type in front, `ci.observed: passing @92e988a, poll 5`): `passing @92e988a,
poll 5` for a `ci.observed`, the stage and round for `stage.*`, from, to and reason for `job.*`,
the run and status for `verification.completed`, `round 1, security: changes` for a review, the
path for an artifact, the state for `pr.*`, the branch and head for `branch.pushed`, the provider
and short ref for `session.attached`, the outcome and code for `runner.*`; any other type lists
its short scalar fields, and an event with nothing to summarise reads `payload`. The summary is
the handle of a collapsed expander (a native `<details>`) holding the raw payload as
pretty-printed JSON, which scrolls sideways inside its own cell. A **Type** select above the
table offers `All types (N)` (the default, which hides nothing; N is every loaded event) and each
type present with its count (`stage.completed (4)`); choosing one shows only those rows. Nothing is dropped or merged: under
`All types` there is one row per loaded event.

The **Session** tab, after Events, shows what the job's Claude Code session and its subagents are
doing and have done, read directly from Claude Code's transcripts (decision
2026-11-20-session-tab-reads-transcripts; afk-viewer reads the same files but is not used). It is
labelled `Session (empty)`, in italics, while the job has no claude-code session attached, and is
never `aria-disabled`. **Tie rule:** a transcript belongs to a job only through a session UUID in
that job's own `session.attached` events with `provider: claude-code` (the `/factory` skill
records `$CLAUDE_CODE_SESSION_ID` after `start` or `resume`); the newest such attachment is read
even when a later `vscode-agents` attachment is the current session. The server
(`src/server/transcript.ts`, `GET /api/jobs/<id>/session-log`) finds `<uuid>.jsonl` one level
under `<claude home>/projects/` (`CLAUDE_CONFIG_DIR`, else `~/.claude`), taking the most recently
modified file when several directories hold it, and reads that session's subagents from the
`agent-<id>.jsonl` files (with their `agent-<id>.meta.json`) in `<that directory>/<uuid>/subagents/`.
Nothing else is read: no `cwd` or transcript-path matching, no query parameter or path suffix that
picks a file. Each file must resolve, by real path, inside the real `projects` directory (a
subagent file also inside its real `subagents/`) and be a regular file, so a junction or symlink
cannot lead out. That listing check only filters: each file is opened once, and the open handle
must then prove itself, a regular file whose path resolved after the open lies inside the same
root with the handle's device and inode (compared as bigints), before anything is read through
it; the open handle pins its inode, so a reused inode number cannot pass, and a path swapped
between the listing and the read is not followed. One race remains where the path is resolved by
name: a directory on the path swapped to a link out at the open, back to the real directory at
the path check, and out again at the identity check. It is closed on Linux, where the path checked
is the open handle's own (`/proc/self/fd/<fd>`), and remains on Windows and macOS, where Node has
no handle-to-path call; winning it needs write access to the user's own Claude projects directory,
whose owner can already read every transcript, so its impact is low. **Bounds** (exported
constants): each file is read only from its end, at most `TAIL_WINDOW_BYTES` (256 KB); at most
`TOTAL_READ_BYTES` (2 MB) per request, newest file first; the newest `MAX_SUBAGENT_FILES` (24)
subagent files, ordered by one `lstat` each and only those resolved, the rest counted;
`META_MAX_BYTES` (16 KB) per meta file, with its type and description cut at `META_TEXT_MAX` (200)
characters; `MAX_ENTRIES` (400) entries, `ENTRY_TEXT_MAX` (4000) characters each, and
`MAX_RESPONSE_BYTES` (1 MB) of JSON. Records become `user`, `assistant`, `tool` (the tool name and
its key input), `result`, and `error` entries; thinking blocks, attachments, queue operations,
snapshots, malformed lines, and sidechain records in the main file are skipped. The panel shows
the transcript's modified time and size; a Subagents list where each subagent is `finished` when
its meta file says so, `running` only when the meta file says `finished: false` and its transcript
changed in the last five minutes, `not finished` when the meta file says `finished: false` and the
transcript is older than that (for example a subagent inside one long tool call, such as a
verification run, which writes nothing until it returns), and `status unknown`, with a short
explanation, only when there is no meta file or it has no readable boolean `finished` field, each
with when it was last active; the merged timeline newest first (relative time with the local time and zone in a tooltip, and a
`main` or `<agent type>: <description>` label); "Earlier activity not shown" with the number of
entries shown when a file was cut or a cap was hit; and earlier claude-code sessions with their
`claude --resume <ref>` (not read). Long text collapses with Show more / Show less, a button with
`aria-expanded` whose accessible name also names its entry; content is plain text, never Markdown
or HTML. The tab refetches on the detail poll, only while it is shown. The empty states never ask
the reader to run a command (attaching needs the owning session's token): with no claude-code
session recorded, the tab says the job's session records itself when it starts or resumes through
`/factory` (naming the command it runs) and that jobs started before session logs have none; with
a session recorded but no transcript found, it names the session id and the directory searched,
and gives `claude --resume <ref>`; when a transcript has content but no record could be shown, it says
the file may be unreadable or in an unknown format. Transcripts hold secrets and file contents:
the route is loopback only, behind the same `Host` and `Sec-Fetch-Site` guards as the detail,
refuses a foreign `Origin`, and sends `no-store` and `nosniff`; anyone who can open the dashboard
can read the tail, as with the log routes.

A status panel above the controls reads as one summary line, one **Next:** line, and a
collapsed **Details** expander. The summary is the bold blocker label and one sentence: for a
`CI stopped` job the CI line (head and repair budget), otherwise the blocker summary with the
recorded reason, or the completion line or state description when nothing blocks. The next line
names what to do for that state: the CI guidance (also for completed jobs); for an approver
escalation, read the decision below and then Resume at the return stage or Request rework; for
exhausted review rounds, Request rework or cancel; for a failed verification, Request rework or
resume; for an unclassified escalation, no recommended control; for a failed, interrupted,
waiting, or lapsed job, resume from a Claude Code session in the checkout; while a session holds a
live lease or runs the job, continue from or wait for that session. A cancelled job has no next
line. A job the factory controller gave up (its newest `runner.stopped` event, while the job is
still at the stage and status it recorded, no newer blocker event exists, no live session or
escalation explains it, and a completed job is not merged) shows `Stopped by the controller`
with the recorded code and reason on the board and in the summary, and the recorded `next`
command as its next line; this is display only and decides nothing. When a session may resume
the job, a **Copy resume command** button for
`/factory resume <id>` sits beside those two lines. Details holds the rest: a `CI stopped` job's
recorded reason, the command with the checkout to run it in (the repository the job was started
from, with an "open in VS Code" link) and the worktree, the note that copying changes nothing
(only a Claude Code session opened in that checkout resumes the job), the per-state note and the
equivalent CLI, and the execution session. While any session holds a live lease the command is
withheld and Details names the holder, because `orch factory resume` would be refused without a
deliberate `--force`; the dashboard never forces ownership. At `needs-human` a block between the
status panel and the controls shows the approver's `DECISION` marker with the `Rationale` section
of `decision.md` verbatim (or "No approver decision recorded."), and the newest consolidated
round's blocking findings: "Round N: K blocking finding(s)" with that round's `[BLOCKING]` lines.
The `BLOCKING:` marker is authoritative, so a round recorded as 0 says "no blocking findings" even
when tagged lines remain in the file.

**References** in the detail are links where the destination is known (decision
2026-11-20-serve-recorded-logs). Every PR href is the read model's `links.pr`, the recorded PR URL
only when it is http(s); prose (the plan reason, the Next line, the CI line and guidance) links
only whole, punctuation-bounded occurrences of that URL, at most three per string. A commit SHA
links to `<links.repo>/commit/<sha>` only for a `github.com/<owner>/<repo>` identity and only when
the commit is known to be on the remote: the CI head, a `branch.pushed` head, the merged head and
commits, the entries of the branch's (or since-the-merge) list from the first such commit on, and
a base commit fetched from `origin/`. Anything else, including any commit on another host, stays
text. Verification and CI logs link to the artifact route. Links open a new tab with
`rel="noreferrer noopener"`; the header's CI chip stays text.

**CI state** is shown with the commit it was read for, never on its own: the board's chip reads
`CI <rollup> @<sha7>` and the detail's PR tab carries
the full head, when it was observed, whether it is still the worktree HEAD (an old green verdict
for a commit that is no longer HEAD is marked as not current), GitHub's reason
from the last `orch gh ci` reconciliation, each failed required check with its GitHub log link (an
href only over https) and a `Saved log <path>` link that opens the log saved under the artifact
directory, and one line of guidance. The CI chip says only what CI
is doing. Repairs are rounds, so the board's Round column carries a `repairs n/m` caption under
the round indicator once a repair happened or CI is failing; in the detail the budget is stated in
the CI line (`n of m repairs used`). The detail's status panel uses the CI line as its summary and the
guidance as its next line. The chip is informational (blue) while checks are pending, green when
passing, red when failing, and warning (amber) only when GitHub reported no checks for the PR head.
Everything comes from
persisted fields (`src/server/status.ts` `ciView`): the rollup columns, the newest `ci.observed`
event, and the `job.completed` event. A ci-stage escalation gets its own blocker (`CI stopped`)
naming the cause from the recorded reason code and outcome: repair budget spent, no checks for the
PR head, checks that never reached a verdict, a PR closed without merging, or a head that moved
outside the job, or a PR merged by a human whose head the delivery gate refused. A completed job
says how it completed: on GitHub's verdict, by a human merging the PR at the verified head before
CI finished (line "PR merged by a human before CI finished; CI was <status> for <sha7>.", chip
`merged before CI`, outcome `completed: merged`), by a human close-out (chip `human close-out`,
with the reason in the events), or, for jobs older than the ci stage, with no verdict recorded at
all. On the board, a completed row's CI chip is secondary (outlined) beside its status label, and
is hidden when the outcome is `merged` and CI is passing or the merge came before CI finished; the
detail's PR tab keeps the CI chip and line either way.

Below them the PR tab shows the body `detail()` supplied in `prBody`: the one published on GitHub
(`ci/pr-body.md`, with the merge receipt folded in a collapsed section) under "As published on
GitHub" when that file exists and the job's latest receipt event is not `receipt.failed`, else
the registered `pr.md` under "Draft: not yet published". The client only renders it.

**Controls** reuse `src/ops/actions.ts`, which runs the same validated transitions as the CLI as a
short-lived `dashboard` session and then releases the job. The detail API lists the actions the
workflow allows in the current state (`allowedActions`) and the client renders only those; the
server re-checks every request. Each control states its effect in one sentence, as a hover/focus
tooltip and again in its confirm dialog (Refresh PR has no dialog, only the tooltip): Resume says it moves the job without
fixing anything, Request rework and Request review round name the next review round (`round + 1`
of `maxRounds + 1`: a human resume grants that round by raising `maxRounds`), and Cancel says the job ends for good with its worktree and branch kept. `Resume at <stage>` (the `approve` action, labelled by the stage
it sends the job to) is the primary control only when the approver escalated (`decision.md` says
ESCALATE); for any other blocker it is demoted behind a warning, because resuming moves the job
without fixing anything. Request rework is primary only when the last allowed
review round still counted a blocking finding, which is where the workflow itself would go
back to `build`; for interruptions, verification failures, and unclassified escalations every
control stays neutral, since the right transition is a human call.

| Action                     | Allowed when                                                                                                                                                                                                                                             | Effect                                                                                                                                                                                                                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Resume at <stage>`        | stage `needs-human`                                                                                                                                                                                                                                      | `resume --to <stage>` (default: where it came from)                                                                                                                                                                                                                                      |
| Request review round       | round ≥ 1, not finished                                                                                                                                                                                                                                  | `escalate` + `resume --to review` (opens a new round)                                                                                                                                                                                                                                    |
| Request rework             | not finished                                                                                                                                                                                                                                             | `escalate` + `resume --to build`                                                                                                                                                                                                                                                         |
| Accept verification policy | worktree `factory.json` differs                                                                                                                                                                                                                          | snapshot it as the job's policy (`jobs.policy`)                                                                                                                                                                                                                                          |
| Accept delivery            | `needs-human` from `ci`, PR head observed, and GitHub reported no checks at all or the PR was merged by hand; a reason is required                                                                                                                       | `resume --to completed`, recorded as a human close-out                                                                                                                                                                                                                                   |
| Re-trigger CI              | `needs-human` from `ci`, PR head observed with no checks at all, PR neither closed nor merged (`cannotRetriggerCi`)                                                                                                                                      | closes and reopens the PR (`retriggerCi`, `ci.retriggered`), then `resume --to ci`; if GitHub refuses, the job stays in `needs-human`; a failed reopen records `prState` `closed` and the error says to reopen the PR on GitHub, then Resume at CI                                       |
| Cancel job                 | not finished                                                                                                                                                                                                                                             | `cancel`                                                                                                                                                                                                                                                                                 |
| A choice (`answer`)        | stage `needs-human` (the newest `job.blocked`'s choices, or the default ones); the button is enabled when the action the choice maps to is allowed                                                                                                       | that action, with reason `dashboard: answer "<label>"` plus the note; a notice for the next session unless the job finished                                                                                                                                                              |
| Edit spec (`edit-spec`)    | stage `needs-human`, `returnStage` `spec`, not finished; the detail carries `spec.md` inline                                                                                                                                                             | validates `content` as `spec.md`, writes it, `artifact add spec.md --replace`; the job stays in `needs-human`                                                                                                                                                                            |
| Archive                    | status `completed` or `cancelled`, not archived                                                                                                                                                                                                          | sets `jobs.archivedAt`; event `job.archived`                                                                                                                                                                                                                                             |
| Unarchive                  | status `completed` or `cancelled`, archived                                                                                                                                                                                                              | clears `jobs.archivedAt`; event `job.unarchived`                                                                                                                                                                                                                                         |
| Merge                      | completed on GitHub's verdict, `prState` `ready`, `ciStatus` `passing`, `ciHead` set                                                                                                                                                                     | `gh pr merge --merge --match-head-commit <ciHead>`                                                                                                                                                                                                                                       |
| Refresh PR                 | PR recorded and no merge recorded (no successful `pr.merged` event; `prState` `merged` alone does not count); the job is finished or in `needs-human`                                                                                                    | re-reads the PR (`refreshPr`): on a finished job a PR GitHub reports merged is recorded as a merge (`pr.merged` with `source: refresh-pr`, `recordMerge`) and closes the job's ticket when no checklist item is unchecked; anything else records `prState` (`pr.observed`). Never merges |
| Remove worktree            | status `cancelled`, or `completed` with `prState` `merged`; worktree recorded                                                                                                                                                                            | `orch worktree remove`: refused if dirty; branch kept                                                                                                                                                                                                                                    |
| Fix merge conflicts        | stage `approve`, `pr`, or `ci` (not finished), or `completed` with `prState` `draft`/`ready` and not superseded; and `git merge-tree` against the local base ref reports conflicting files, or the newest recorded GitHub observation says `CONFLICTING` | `approve`/`pr`/`ci`: `orch worktree integrate`, `rework` to `build` (no CI repair spent); completed: a `(re-land)` job, this one superseded                                                                                                                                              |

**Fix merge conflicts** integrates the base as the `dashboard` session; a conflicting merge is
aborted and recorded and the job goes back to `build` as pending, where a resumed builder resolves
it. orch resolves nothing and starts no session; in `approve` or `pr` a merge that came out clean
after the fetch needs fresh verification instead. In `ci` the rework spends no CI repair (a base
conflict is not a CI failure, so an exhausted job still goes to `build`), and a clean merge reworks
too, because only the `pr` stage may push the new head. A completed job cannot transition, so for
one whose open PR GitHub reports `CONFLICTING` the click re-reads the PR, requires `OPEN` and
`CONFLICTING`, creates a job titled `<title> (re-land)` (created only: no claim, worktree, or
session) whose description adds the re-land sentence, and records the old job as superseded by it.
When its worktree is created, its branch starts at the old job's branch head, and its builder
merges the base and resolves the conflicts in `build`.
Start it with `/factory <new id>` in a new session; once its PR merges, close the old PR with
`gh pr close <old url> --comment "Superseded by <new url>."`. GitHub's `mergeable` answer is
recorded on `pr.observed` and `ci.observed` (Refresh PR, `orch gh ci`), so it is only as fresh as
the last read; an observation without the field counts as unknown
(`docs/decisions/2026-11-19-dashboard-fixes-base-conflicts-as-rework.md`).

**Choices.** Every job waiting in `needs-human` offers concrete answers: the ones a session passed
with `orch job transition <id> escalate --choice "<kind>[:<stage>]=<label>"` (`docs/workflow.md`),
or the default ones the escalation's reason implies (`defaultChoices`, decision
2026-11-24-default-needs-human-choices), with the default primary in front when no recorded
choice continues the job; an older `job.blocked` that recorded none gets the defaults. The detail
view's `choices` lists them in order, each with the dashboard action it maps to (`resume:<stage>`
is Resume at that stage, `rework` Request rework, `review` Request review round,
`accept-delivery` Accept delivery, `accept-policy` Accept policy, `retrigger-ci` Re-trigger CI,
`cancel` Cancel) and whether
that action is in `actions`, plus `effect`, one line on what picking it does; `needed` is one plain
sentence of what is needed, naming the available choices. Both come from `needsHuman` in
`src/ops/actions.ts`, the one view the status mail, the controller's stop line and end-of-session
summary, and `orch status` also print, each choice with its link
`http://127.0.0.1:4777/#/jobs/<id>?choose=<n>` (`n` its index; a choice whose action is not allowed
is listed as not available, without a link). The job detail shows them first, under the header and
above the Status and Escalation sections, as a **Needs you** block: the sentence, then one button
per choice labelled with its label (plain text) beside its effect line; the first is the primary
(contained) button, the others outlined, and a button whose action is not allowed is disabled.
Opening a `?choose=<n>` link shows the page with choice n's confirm dialog open; it posts nothing,
and an out-of-range, unavailable, or no longer offered choice opens no dialog (decision
2026-11-26-choose-link-opens-a-confirm).
The same view carries the `brief` (`JobDetailView.brief`): the ticket's key and title, every box
of the ticket with its status (`met`, `not-met`, `cannot`, `not-assessed`) and evidence, and the
recorded reason. The block shows it between the sentence and the buttons, as `Asked:`, the boxes,
and `Why:`, and marks the first choice "(recommended)"; the text surfaces print the same fields
through `briefLines`. While the job's ticket is in progress, the choices end with the ticket
decisions (`close`, `split`, `split:hold`, `drop`, `question`), recorded or not; each maps to
Cancel, carries a `command` (`orch job answer <job> <n>`), and its confirm adds a sentence saying
what the ticket becomes (`effect`, which names the ticket). One whose ticket is no longer in
progress is listed as not available (decision
[2026-12-05-escalation-brief-and-ticket-dispositions](decisions/2026-12-05-escalation-brief-and-ticket-dispositions.md)).
Under the buttons one line, `afterAction`, says what happens after an answer: "the controller
continues it" only while a queue-mode `orch start` runs, its repository filter covers the job, and
its session passed the job's ticket over as an escalation (`controllerContinues` in
`src/ops/runner-state.ts`, the retake rule of `docs/workflow.md`); otherwise "run orch do
<ticket>", or the resume command for a job with no ticket. A button opens a confirm dialog with the mapped action's
effect sentence and an optional note. Confirm posts `{ action: 'answer', choice: <index>, reason?:
<note> }`: the server re-reads the choices inside the lease, refuses (422) an index out of range or
a job no longer offering that choice, and otherwise runs exactly the mapped action, with its own
refusals; the label stands in for the reason Accept delivery requires. When the job is still
unfinished afterwards the answer is posted as a notice (`Human answered "<label>": <note>`), which
the next `orch factory next` shows to whichever session continues the job, and the message says
the same as `afterAction`. No session is started. The
other controls stay available.

Accept delivery is the only control that completes a job by hand. It is listed by the same rule the
transition applies (`cannotAcceptDelivery` in `src/core/workflow.ts`), so it never appears while
checks are pending or failing, it is never the primary control, and it refuses an empty reason; the
`job.completed` event carries `acceptedByHuman: true` and the reason, and the dashboard shows the
job as completed by human close-out rather than as a passing build. It does not merge or mark the
PR ready.

**Merge** is a plain Cancel / Merge confirm naming the PR and the short head SHA, with the
repository's readiness grade as advice (`GET /api/jobs/<id>/readiness`, read from Git and GitHub
when the dialog opens and reused for `REPO_READ_TTL_MS`, 30 s, so a `gh` failure shows for at most
that long). It runs the same
operation as `orch job merge` (`mergeJob`, see [workflow.md](workflow.md#merging)), as a human's
decision: no repository opt-in is needed, and a conflict is refused here instead of re-landed (Fix
merge conflicts does that). The server reads the PR from GitHub again and merges only if it is the
job's own PR, open, not a draft, its head is still `ciHead`, and GitHub reports it `MERGEABLE`;
otherwise it refuses and nothing is called. After the merge it reads the PR once more and records
what GitHub confirms: the merge commit (shown on the Git tab next to the merged head) and, when the
job has a ticket with no unchecked checklist item, the ticket's completion. A merge GitHub refuses
(for example a repository that disallows merge commits) is recorded as `pr.merged` with
`ok: false` and gh's message, and `prState` stays `ready`. It never deletes the branch, bypasses
protection, or queues an auto-merge. The button is not offered for a superseded job
(`docs/decisions/2026-11-20-orch-job-merge.md`). **Refresh PR** re-reads the PR
and records what GitHub says, never the CI verdict, stage, or status, and it never merges or marks
a PR ready, so it needs no merge opt-in (`refreshPr` in `src/ops/merge.ts`, decision
[2026-12-04-refresh-pr-records-a-merge](decisions/2026-12-04-refresh-pr-records-a-merge.md)).
`orch gh pr status <id> --record` runs the same operation from the CLI.

- **A PR a person merged on GitHub, on a finished job** (completed or cancelled): the merge is
  recorded as Merge records one (`pr.merged` with the merged head, the merge commit, `verified`,
  and `source: refresh-pr`), and the job's ticket is closed in the same transaction, so tickets
  that depend on it are ready at once. The ticket's `ticket.completed` event carries
  `source: refresh-pr`, the job, PR URL and number, both heads, the merge commit, `verified`, and a
  note that Refresh PR found the PR merged on GitHub by a person. A verified merge removes the
  job's clean worktree, as Merge does.
- **Merged at another head than the verified one**, or on a job with no CI verdict of its own (a
  human close-out, a cancelled job): the ticket is still closed, because a person chose to merge
  and the commits are on the base. The record says `verified: false` with both heads on `pr.merged`
  and `ticket.completed`, the message says the merged head was not verified, and the worktree is
  kept. Only a merge found by a refresh is waived this way; `orch job merge`, `orch do`, and
  `orch start` still never close a ticket on an unverified merge.
- **Unticked checklist boxes**: the merge is recorded and the ticket keeps its status; one
  `ticket.job-merged` event lists the boxes and the message names them and
  `orch ticket done <id>`. No box is ticked for you.
- **A superseded job**: the merge is recorded, the ticket is not closed (its replacement owns it).
  A ticket another unfinished job is working on, or one already done, dropped, or duplicate, is
  left as it is.
- **Closed without merging**: `prState` `closed` (`pr.observed`) and nothing else. A replacement PR
  is not the job's PR and is never read.
- **A job waiting in `needs-human`**: only `prState` is recorded, since a ticket is never closed
  under an unfinished job. A merged PR makes Accept delivery available there; after Accept
  delivery, one more Refresh PR on the now completed job records the merge and closes the ticket.
- **GitHub says merged but names no merge commit yet**: nothing is recorded; refresh again.
- **Once a merge is recorded**, Refresh PR is no longer offered and a request is refused with
  "the PR is already merged", writing nothing. A finished job whose `prState` is `merged` with no
  recorded merge (left by an older Refresh PR, by Accept delivery, or by a merge during `ci`) is
  still refreshable: one click gives it the record.

Nothing polls GitHub: the board's periodic refresh re-reads the database only.

**PR phase.** The board's PR / CI column and the detail header's second line show a chip (glyph and label) for
where the PR stands, from recorded fields only (`prPhase` in `src/core/workflow.ts`): `no PR`,
`draft` (CI not passing yet), `CI running` (never for an `unconfirmed` outcome: the phase reads
`draft` and the CI chip reads `CI unconfirmed`), `CI failing`, `ready to merge` (completed on GitHub's
verdict, marked ready, CI passing), `ready marking failed` (completed on the verdict but the PR is
still a draft: run `gh pr ready`, then Refresh PR), `merged`, and `closed`. `ready to merge` is
orch's record; GitHub's live mergeability is checked only when Merge is clicked. On the board,
where Refresh PR is allowed (the row's `pr.refreshable`, from `cannotRefreshPr`), the chip is a
button that runs Refresh PR for that job without opening it; its result message (which boxes are
unticked, an unverified head) or a refusal shows under the chip.

**Archive** hides a finished job from the board's default views and nothing else: stage, status,
`completedAt`, the PR and CI columns, the worktree, the branch, and the artifacts stay as they are,
and `/api/jobs` still returns the row (with `archivedAt`). It is a column, so it is the same in
every browser and survives a reload. Only completed or cancelled jobs qualify, so a live, blocked,
interrupted, or failed job can never be hidden; the detail page of an archived job shows an
`archived` chip and offers **Unarchive**. Neither action returns a resume command.

A job whose session holds a live lease (and is not waiting in `needs-human`) is refused unless the
user confirms a forced takeover, which rotates the token. Every action records a reason in the
events and answers with the fact that no session is running the job plus the exact
`orch factory resume` command; the dashboard never pretends to wake a Claude session.

**Tickets** (`#/tickets`) is the global queue of [tickets.md](tickets.md), read and changed
through the same `/api/tickets` operations as `orch ticket`. Nothing about readiness, order,
lifecycle, or dependency cycles is decided in the browser: the page shows the `ready`,
`blockedBy`, and `activeJob` the server computed, and every write is one ticket action that the
server validates.

- **Factory status** is the shared header's box (above), on this and every section except the
  Tour: what
  `orch status` prints, from `GET /api/runner` (`runnerStatus`, read-only). The body is
  `{ controllers: ControllerStatus[], last, build, waiting, parked }`: `controllers` has one entry per
  open controller slot (one per repository, or the whole-queue one), live ones first, then by
  `startedAt`, each with `scope` (the repository as shown), `state` (`running` or
  `interrupted`), `pid`, `mode`, `repo`, `startedAt`, `stop`, `current`, `inFlight` (every ticket
  in flight in admission order, each shaped like `current`; one today, and `current` is then that
  one; with two, `current` is the one with the Claude child or next to get it), and `next`; `last` is
  the session that ended last over every slot, with its `scope`; `build` appears once; `waiting`
  is the union over every slot's session, once per job; `parked` is the same tickets whose job
  waits on other tickets now (`orch status` prints a `waiting on` line for each, no `needs you`);
  `questions` is every open question ticket of every repository as its ticket row (`waits`,
  `brief`, `questionOptions`), read from the ticket store whatever the slots hold (`orch status`
  prints them as "Questions waiting on you" and "Questions waiting on an event"); `needs` is
  Home's Needs you list (`needsYou`, above), which `orch status` prints as "Waiting on you". With no open slot `controllers` is `[]`
  and the strip shows one `idle` line. The strip shows one line per controller: whether it is
  `running` or `interrupted`; its mode (one ticket for `orch do`, or the queue of one repository
  or of every repository); the ticket key, job, stage, status, and repository in flight (links to
  ticket and job; only what `/api/runner` returns, so no ticket title); what it
  waits for (`agent`, `ci`, `merge`, or a person), once per ticket in flight when the record holds
  two, saying which has the Claude session; a requested stop (`now`, or after this ticket);
  what happens next, in one sentence; and how the last finished session ended, with its reason and
  its done-of-attempted counts. There is no control here; the controller is started, stopped, and
  resumed from the CLI only. The strip does not list Claude sessions: each child's outcome is a
  `runner.session` event, and a stop's reason a `runner.stopped` event, on the job's Events tab
  ([operations.md](operations.md#runner-events-on-the-job)).
- **The list** opens with the highest-priority ready ticket and the number ready ("No ticket is
  ready." when none is). That is the head of the queue, not a promise. A repository without the
  merge opt-in stops at a ready PR for your Merge. The list itself reads three routes per poll
  (`/api/tickets?view=all`, `?view=order`, `/api/jobs`), never `/api/runner`. It has Queue, ID, Title, Repository, Priority, Effort (h) (hours with one decimal; the stored days on hover), State, Area / Type,
  Created (the short local date-time, `1/2 12:48pm`; the full local date-time on hover, the ISO string on the `<time>` element), Job, and Blocked by. Queue is the ticket's position in `GET /api/tickets?view=order`, the server's proposed
  order of the open tickets; an open row's Up, Down, and Top buttons post the `move` action and
  read the queue again. They move within the global order, not the filtered rows, as
  `orch ticket move` does, so with a filter on a click may pass a hidden ticket. An open row's
  Queue cell is a number input (`Position of <key>`) holding its position: typing a number and
  pressing Enter posts one `move` with `position` and the row's revision, so the ticket lands
  there and the tickets in between shift by one; leaving the field without Enter puts the
  current position back and sends nothing. A refusal (out of range, past a dependency, stale
  revision) shows in the banner. **Show** picks `current` (the default: tickets in progress, then the
  open ones in queue order), `ready`, `blocked`, `in-progress`, `done`, `dropped`, `duplicate`,
  or `all`; Repository, Priority, Area, Type, and Origin (`person`, `agent`, `orch`; a ticket with
  no recorded origin shows only under Any) narrow it, and Search matches the key (`0085`),
  the id (`#85`), and the title. The filters are
  kept while a ticket or a job is open. Priority is a select in the row: changing it is an `edit`
  with the ticket's revision, after which the queue is read again, so the order shown is always
  the server's.
- **State** is derived, never stored. An open ticket is `ready` or `blocked`, and a blocked one
  lists the server's reasons in Blocked by, with the ticket or job each names as a link. A ticket
  in progress shows what its job is doing, from the job's own liveness on the board (`running`,
  `stale`, `idle`, `needs human`, `failed`, `interrupted`), `waiting on NNNN` while that job waits
  on other tickets (`waitingOn`, computed by the server; the job's blocker then reads `Waiting on
NNNN; no person needed`), or `awaiting CI` while that job is in the ci stage. With no unfinished job it is `awaiting integration` (the last job finished and
  its PR is not merged), `merged, not closed` (the PR merged but did not close the ticket: an
  unchecked checklist item or an unverified merge), or plain `in progress` (marked by hand).
  `done`, `dropped`, and `duplicate` are the lifecycle status. The Job column names the job the
  state was read from: its stage while it is unfinished, how it ended otherwise.
- Above the table, when an open question exists, the list names the questions in two groups as
  the server grouped them (`waits` on each row): **Questions waiting on you (n)**, each with what
  it needs, and **Questions waiting on an event (n)**, each with the event and who records its
  evidence. A question's Blocked by says the same (`waits on you: ...` or `waits for ...`).
- **New ticket** takes a title, repository, type, area, priority, effort, and a Markdown
  description, and opens the ticket it created. Creation needs a checkout path, so Repository
  offers the checkouts of existing tickets and jobs; the first ticket of a repository is filed
  with `orch ticket add` from inside it.

**Ticket detail** (`#/tickets/<id>`) shows the title, id, state, repository, status, priority,
type, area, effort, where it came from when the row records an origin (`filed by agent`, with
the role, the job as a link, the origin ticket as a link, the short commit, and the artifact that
raised it (`originArtifact`) as a link; or `person` or `orch`), and, when blocked, the
reasons. An open `question` shows a **Question** section from the ticket's `brief`, `waits`, and
`questionOptions` (computed by the server, `docs/tickets.md`): whether it waits on you or on an
event, what it asks and needs, why you're asked (a held agent filing's hold reason), each box
with its status and evidence, and one button per option, the recommended one marked, with the
option's `outcome` (what it leads to) beside it as the button's description. Each button opens a confirm and only its Confirm posts, the same
ticket action the option's command runs: **Answer: make it a `<type>`** posts `edit` with the
chosen type and the answer as `note`; **Tick the met boxes and close** posts `done` with
`tickMet` (its confirm names the boxes that stay unticked and are not moved); **Tick the met boxes and split the rest into a follow-up** posts `split` with
`tickMet`; **Drop** posts `drop`; **Mark a duplicate** asks for the ticket and posts `duplicate`.
`#/tickets/<id>?finish=retype|close-met|split-met|drop|duplicate` opens that confirm.
When an option succeeds, its button goes with the Question section, so a status line says what
happened ("Question 0021 closed as done.") and focus moves to the ticket's title. A question
with no brief says so and shows the `orch ticket brief` command; the dashboard has no form to
write one. A ticket whose PR merged while boxes stayed
unticked (`finish` in `GET /api/tickets/<id>`, never a rule of the page) shows a **Needs a
person** section: the unticked boxes, quoted, the merged job's Known gaps from its `build.md`,
and four buttons, each with what it leads to beside it and opening a confirm that says what it
will do. **Move to a follow-up and
close** lets the person choose the boxes, the repository, area, and priority of the follow-up,
and tick **Hold for a person**, which files it as a `question` the controller never picks up
(**Hold a follow-up for a person and close** opens the same confirm with that ticked); it posts
`split`. **They are done, close** posts `done` with `tickAll`. **Rework** posts `reopen`: the
ticket waits in the open queue for `orch start` or `orch do`, and nothing starts from the click.
Each post carries the revision on screen; a refusal (409) is shown, the ticket is read again,
and nothing is retried. `#/tickets/<id>?finish=split|close|rework`, the link the controller’s
stop line and the status mail print per option, shows the page with that confirm open and posts
nothing; any other value, or a ticket with nothing to finish, opens no dialog (decision
2026-11-27-finish-a-merged-ticket). The buttons are the server's `finishOptions` (the same list
the mail, Home, and the controller's next step use), each `split` option getting the Hold button
beside it. When every remaining box is marked as a step after the merge, the section lists each
`Do: <step>, then tick box N and close` line with its box, and the first button is
**Done: tick box N and close** (the `close` confirm). The merged job’s own page shows the same
boxes and known gaps, then the same options, each way to finish linking to its confirm on the
ticket page. **Edit** turns the title, priority, type,
area, effort, and the Markdown description into one form with Save and Cancel; Save sends a
single `edit` with only the fields that changed and the revision the form was opened at. The
description is rendered with the dashboard's Markdown subset; task items (`- [ ]`, `- [x]`) show
as read-only boxes and are changed by editing the Markdown. Start, Done, Drop, Mark duplicate,
and Reopen are offered by status and run the ticket's lifecycle action (Drop and Mark duplicate
ask first; Start marks the ticket in progress and starts no job); a transition the server refuses
is shown in its own words. Links lists what the ticket depends on, what it blocks, and what it is
related to, each a link; a ticket id and Add dependency or Add related adds one, and the
`Remove dependency on <key>` or `Remove related ticket <key>` button after a Depends on or Related
chip removes it, leaving focus in that row (Blocks chips have none: that link belongs to the other
ticket). Jobs lists every job that worked on the ticket with its stage, status, PR
state, and supersession, each linked to its job detail; a job's header links back to its ticket.
Causes (only when the ticket has any, in either direction) shows up to two tables from
`GET /api/tickets/<id>`, each only when it has rows. "Jobs this ticket corrects" lists the
`corrects` rows: the job, that job's ticket when it has one, the status, and the basis, with
Confirm and Reject (each posts `cause-set`; the one for the current status is not offered).
"Jobs of this ticket corrected by" lists the `correctedBy` rows, read-only: this ticket's job, the
ticket that corrected it, the status, and the basis. A `rejected` cause stays listed in both.
While a table holds an `inferred` cause, a line under its heading (the table's description) says
it is a blame candidate, not proof; on the "corrected by" side it adds that the correcting
ticket's page confirms or rejects it. orch recorded the cause when the bug ticket's fix merged,
from `git blame` of the non-test lines the fix deleted or modified, at most three jobs
(`docs/tickets.md`, Causes). The fix's job shows what was computed as a `cause.inferred` or
`cause.inference-failed` event.
Merge receipt (only once a job of the ticket completed, whatever the ticket's status) is
collapsed: under its one heading it shows `receipt.summary` (`receiptSummary`, without its
leading "Merge receipt:", its SHAs as code) from `GET /api/tickets/<id>` on a button that
exposes its expanded state, and opening it renders `receipt.markdown`, the newest completed
job's evidence summary (`src/ops/receipt.ts`), including the merge evidence once merged.
History is the ticket's events, oldest first.

**Factory map** sits on the ticket page after Links (when the ticket has a Links section) and
before Jobs, in its own section with its own heading. It
is a fixed state diagram of the ticket's newest job (`web/src/FlowGraph.tsx`, loaded lazily) from
`GET /api/tickets/<id>/flow[?at=<eventId>]`, which returns the job id, the event stops, the job's
`authority`, and the graph the pure `flowGraph` in `src/core/flow.ts` computed from the job's
events up to `at` (all of them by default). Each step is a card at a hand-placed grid position
(`flowGrid` in `web/src/theme.ts`): row 1 Spec writer, Spec challenger, Builder, Local
verification; row 2, right to left, Simplifier, Builder · apply findings, Push and PR, GitHub CI;
row 3 Select reviewers and Merge; row 4 the six reviewers in a "Reviewers" frame; row 5 You ·
resolve escalation, Review gate, Approver. A card shows its actor (Claude, orch, GitHub, You) in
small capitals with a top bar in that actor's colour, its title, what it does, what it produces,
and its newest pass (`r2 · committed`, `r1 · CHANGES`, or `not reached`); older passes are strips
under it, newest first: one shows at a time, the rest scroll in the band (and focus brings them
into view), and clicking one brings that pass forward in the same slot. Cards are
joined by labelled orthogonal lines with arrows (`spec.md`, `PASS`, `commit`, `fix`, `CI repair`,
`REWORK-BUILD` round the left, `approved → final PR` round the right, and the rest of `EDGES`).

The shape depends only on the authority and the mode: under `ci` the simplified change goes to
the PR and CI before review and comes back to them after the approver; under `local` it goes to
review first; a `fast` job shows only Builder, Local verification, Push and PR, GitHub CI, Merge,
and You at the same positions. No column stores the authority: the route reads it from the job's
whole event list (a start of pr after simplify is `ci`, of review `local`), else the job's
authorized policy, else the policy at its base branch, else `local` (decision
[2026-12-13-factory-map-zooms-with-react-flow](decisions/2026-12-13-factory-map-zooms-with-react-flow.md)).
Events only recolour the map: a card not reached is gray with a dashed border, a reached one
solid, the current one ringed in its actor's colour; a forward line not taken is gray and dashed,
a taken one dark, the last taken blue, and one taken more than once reads `×N`. Each of the five
send-back loops (CHANGES, fix, CI repair, REWORK-BUILD, escalate) has its own colour and dash in
every state, named in a legend under the map; its state is its width and opacity (faded when not
taken, widest when taken last) (decision
[2026-12-14-factory-map-lines-are-controls](decisions/2026-12-14-factory-map-lines-are-controls.md)). A reviewer the job did not run stays gray with its lines. A transition the
map draws no line for (approver or PR rework, an integration rework, an escalation from any stage
but review, a resume) only adds a pass to its target card.

Below the map: Play/Pause, previous event, an Event slider, next event, and **Now**, and the
caption `Step N of M · time · what happened` in the page's one live region; the slider holds an
earlier event until **Now**, and the map refreshes with the page's polling. Clicking a card shows
its actor, title, purpose, and every pass (round, result, start → end or now) under the map, with
links to the job's tabs, and moves focus to that heading. Every line is a button too (named
"From <step> to <step>: <label>, taken once" or "taken N times"; Enter or Space opens it): its details show the
handover and each time it was taken (the source step's round, local time, the event, and for a
send-back the result that sent it back), and a send-back links to the tabs holding its verdict
(Spec and Artifacts; Verification; PR and Verification; Reviews, Findings, and Events) once below
the passes; a review send-back's passes each also link to Reviews at that pass's round
("Reviews, round N"). Hovering, focusing, or picking a line highlights it and its two cards and dims the
rest; **Close details** clears the pick and returns focus to the control that opened it. The map
sits in a region named "Factory map" at the grid's own aspect ratio and opens fitted to the
region's width, down to the zoom floor, where a pass strip is 24 CSS px (WCAG 2.5.8): no zoom goes
below it. On a column narrower than the grid at that floor (about 670px), the map opens at the
floor with the grid's top-left corner at the region's, so Spec writer shows first, and the rest
pans; Fit to view does the same. React Flow supplies only the viewport (decision
[2026-12-13-factory-map-zooms-with-react-flow](decisions/2026-12-13-factory-map-zooms-with-react-flow.md)).
**Zoom in**, **Zoom out**, and **Fit to view** follow Now in the row under it; dragging pans, and a
pinch or Ctrl+wheel zooms. The map fits once, when it opens: polling, Play, and the slider never
move the viewport. Focusing a card's button or a line pans just enough to show it at the current
zoom. A ticket with no job says so above the empty map, every card not reached.

A step the job has not reached yet (its node `state` is `not-reached`) sits further back: its
card (`data-faded="true"`) draws every text, the actor, title, purpose, output, and pass, in the
opaque `flow.unreachedText` (at least 4.5:1 on the page and the reviewers' frame), and its border
and top bar in `flow.unreachedLine`. A line into such a step (`edge.to`), forward or send-back,
is faded too: stroke and arrowhead in `flow.unreachedLine` (at least 2:1, fainter than an untaken
forward line), its label in `flow.unreachedText`, and a loop keeps its dash; its name ends ", into
a step not reached yet". An untaken line into a reached step keeps its untaken look. The fade is
colour only, never an opacity on a card, its title button, or a line, so focus rings stay at full
strength; this narrows decision 2026-12-14-factory-map-lines-are-controls for lines into steps
not reached (the legend still shows each loop's own colour).

The current card says what it waits on, in place of its purpose and output lines, wrapping over their two lines, and as its button's description
(and in its details): `waiting` in the flow, composed by the server (`flowWaiting` in
`src/ops/tickets.ts`), first match wins: acceptance items a person can decide now ("Waiting on
you: 1 item awaits acceptance (a1 pending)"; an item still `missing` is the job's to produce and
is skipped), the controller's limit, outage, or checkout wait for this job ("Waiting for ...
until ..."), the tickets it is queued behind ("Queued behind 0012"), its blocker's summary, and
in CI the newest read of the checks at the CI head ("CI: 2 of 6 checks"). It is null when nothing
applies, at an earlier event, and once the job is finished.

What orch ran on the source repository is `repository` in the flow, read from recorded rows and
events up to `at`, apart from the agents' passes: Local verification lists each `orch verify` run
(id, head, status, the job's worktree), GitHub CI each read of the PR head's checks (head, each
check's name, status, conclusion) and the PR, Push and PR the branch, each push, and the PR, and
Merge the verified merge. A card with any of it shows a small mark ("repo 2", named for example
"orch ran 2 verification runs on the repository"), and its details list it under "On the
repository", each run linking to the job's Verification tab.

A ticket with more than one job shows "Job 1 of 2" above the map, newest first, with Previous job
and Next job (disabled at either end, still focusable); switching asks
`GET /api/tickets/<id>/flow?job=<jobId>` (a job of another ticket is refused with 400) and draws
that job from now. The job page's Overview shows the same map for its job, from
`GET /api/jobs/<id>/flow`, which the same `jobFlowOf` builds, so it matches the ticket route for
that job and a job without a ticket also gets its map.

A closed ticket (done, dropped, duplicate) leads with how it ended: one line directly under the
header, before the blockers, worded from `outcome` in `GET /api/tickets/<id>` (`TicketOutcome`
in `src/ops/tickets.ts`; null for an open or in-progress ticket, so they show no line). A done
ticket whose newest completed job has a recorded merge reads
"Merged as PR #360 (`75ef908`) 11h ago by job-e5c8d444 after 3 review rounds": the PR links to
GitHub in a new tab, the job to its page, the time is relative with the ISO time as its title,
and the rounds are the receipt's count (singular for one, left out for none). A recorded merge
wins over who closed the ticket afterwards. A done ticket without one reads
"Closed by a person", a dropped one "Dropped: <note>" (the closing event's note, or just
"Dropped"), a duplicate "Duplicate of <key>" linking to that ticket, each with the time of its
latest closing event. On a closed ticket Links shows only the rows that have entries, with no
add form, and is absent when there is none. The page branches on the ticket's status and the server's `outcome` only.

A write based on an outdated revision is refused by the server (409) and never applied over the
other change. An action then shows the refusal and the current ticket. An edit keeps the draft,
shows the current ticket beside it, and says nothing was saved; saving again applies the user's
own changed fields to the current revision. Polling replaces only what was read from the server:
an open draft is never touched by it.

**Security.** The server binds `127.0.0.1` only, checks the `Host` header against its own
loopback origins (DNS rebinding), rejects cross-site `Sec-Fetch-Site`, and for state-changing
requests requires a same-origin `Origin`, `Content-Type: application/json`, and a per-process
CSRF token obtained from `/api/session` (which a foreign origin cannot read). Every `/api/*`
response carries `Server-Timing: handler;dur=<ms>`, the time from the request to its response
headers and nothing else, so the browser's network tab shows it. Bodies are limited to
64 KB and validated field by field; unknown fields are rejected. Static files come only from
`web/dist`; `GET /api/jobs/<id>/artifacts/<path>` serves only that job's registered artifacts plus
the verification and CI logs orch recorded for it (a check's `outputPath`, a `ci.observed`
failure's `log`), matched exactly and shape-checked (`verification/<run>/<check>.log`,
`ci/<sha7>/<name>.log`), and every file is confined by real path to the job's real artifact
directory, so a junction or symlink cannot lead out (no arbitrary path reads; refusals are 400 for
a malformed path, 422 otherwise). Logs are sent as `text/plain` with `nosniff`. Job rows never
include the owner token; there is no shell-execution endpoint. Responses
carry a CSP, `nosniff`, and `no-store`.

**Development.** `npm run web:dev` starts Vite with hot reload on `127.0.0.1:5173`, proxying
`/api` to a running `orch ui`. `npm run build` compiles both the CLI and `web/dist`; the
dashboard build emits several chunks, so none passes Vite's 500 kB warning; a page whose chunk
fails to load (an open tab after a rebuild) shows an alert with a Reload button.
`npm run test:e2e` runs the Playwright suite against a seeded scratch database (first time:
`npx playwright install chromium`). Each run seeds its own `mkdtemp` home, starts `orch ui` on a
free port, and hands the URL and seeded ids to the workers through a state file under that home,
so two runs on one machine never share a port, a database, or a state file. `ORCH_E2E_PORT` pins
the port (a busy port is reported, never silently replaced by another server) and
`ORCH_E2E_KEEP=1` leaves the scratch home in place for inspection. The Tickets section is covered
by `web/src/Tickets.test.tsx` (against a stand-in for the ticket API), `tests/ticket-server.test.ts`
(the real routes, `/api/runner` included), and one Playwright walk through two seeded tickets.
