# The Tour

The Tour (`#/tour` in `orch ui`) is a technical product demonstration of orch. This file is its
source document: who it is for, which slides it is meant to have, where its reference figures come
from, and how to keep it true. The code is `web/src/Tour.tsx` (the shell) and `web/src/tour/`
(slides, components, and the reference snapshot); the decisions behind it are
[2026-12-06-tour-shows-real-evidence](decisions/2026-12-06-tour-shows-real-evidence.md),
[2026-12-06-tour-opening-reads-and-links](decisions/2026-12-06-tour-opening-reads-and-links.md),
[2026-12-07-tour-boundaries-and-use](decisions/2026-12-07-tour-boundaries-and-use.md),
[2026-12-08-tour-revision](decisions/2026-12-08-tour-revision.md), which supersedes parts of the
other three, [2026-12-08-tour-what-you-can-do](decisions/2026-12-08-tour-what-you-can-do.md),
which adds the thirteenth slide, and
[2026-12-12-tour-names-the-repository-review-check](decisions/2026-12-12-tour-names-the-repository-review-check.md),
which names the repository's review check on three slides.

## Audience and narrative intent

The reader is an engineering team and its leads: people who know Git, pull requests, CI and AI
coding agents, may know Beads, Gas Town or Claude Code, and have never used orch. The Tour works
both as a walkthrough the author presents (presentation mode hides the app bar) and as something a
reader explores alone (every slide has its own address and a navigator).

The narrative: **Delegate the work. Enforce the process. Preserve the evidence. Inspect the
outcome.**

A slide shows real, dated examples labelled as the author's installation, links into the
dashboard's own sections, and shows no live figure of this installation. `already-operating`
states the author's own figures in plain words; `what-it-records` links each question to one real
change (ticket 0355, `job-16793858`, pull request 281), shown only where that job exists;
`using-orch` links only to pages (Tickets, Jobs, Home), never to one installation's items;
`delivery-data` shows the model comparison below, with the snapshot's date.

## Slide registry

The slides, in presentation order, grouped as the navigator groups them. Each slide's address is
`#/tour/<id>`. `REGISTRY` in `web/src/tour/slides.ts` sets the order and the groups (a group is a
run of consecutive slides); the slides live in one module per topic: `why.tsx` and `how.tsx`
(ticket 0392), `landscape.tsx` (ticket 0394) and `boundaries.tsx` (ticket 0395, which also holds
`what-you-can-do`, ticket 0424). No slide carried
over from ticket 0348 is left, and `assurance-alternatives` was removed: its point about merge
queues is on `guarantees-end`.

| Group         | id                   | Primary question                                                       |
| ------------- | -------------------- | ---------------------------------------------------------------------- |
| Why           | `beyond-coding`      | What changes when we delegate delivery rather than code generation?    |
| Why           | `what-orch-is`       | What does orch actually do?                                            |
| How           | `using-orch`         | What does the developer actually do?                                   |
| How           | `how-it-works`       | What happens after I give orch a ticket?                               |
| How           | `more-than-a-prompt` | What happens if an agent tries to proceed without sufficient evidence? |
| How           | `what-it-records`    | If I want to know why something happened, what can I inspect?          |
| In practice   | `already-operating`  | Is this a prototype, or has it delivered software?                     |
| In practice   | `delivery-data`      | What can we learn when the engineering process is observable?          |
| Where it fits | `guarantees-end`     | What does orch not prove or provide?                                   |
| Where it fits | `landscape`          | What category of system is orch?                                       |
| Where it fits | `alternatives`       | How does orch differ from orchestrators I already know?                |
| Wrap-up       | `what-you-can-do`    | What can I try today?                                                  |
| Wrap-up       | `what-changes`       | Why should an engineering leader care?                                 |

## Reference snapshot

The model comparison of `delivery-data` (`MODELS` in `web/src/tour/reference.ts`) was taken in one
sitting at **2026-12-08 18:44 UTC** against the author's own orch installation, with read-only
commands only. The figures of `already-operating` are the author's own, typed on the slide and not
read from this snapshot; no test checks them against a record.

### Model comparison

The `delivery-data` figures (`MODELS` in `web/src/tour/reference.ts`, the same `takenAt`) come from
the same sitting. No read model counts reviews over a window, so the reviewer figures come from a
second walk (`node models.mjs`; it spawns only `orch job list --json`, `orch job show <id> --json`
and `orch job events <id> --limit 100000 --json`, and writes nothing). A review counts once it has
a verdict and an objection is a `changes` verdict, as `/api/agents` counts them. The window is the
span in which the four roles' reviews carry both models; the removal is bracketed by the last draw
of Sonnet for those roles (`models.drawn` events) and the next draw.

```js
import { execSync } from 'node:child_process';

const run = (cmd) => JSON.parse(execSync(cmd, { encoding: 'utf8', maxBuffer: 1 << 30 }));
const ROLES = ['code-quality', 'ui-design', 'ux', 'accessibility'];
const jobs = run('orch job list --json');
const reviews = [];
const draws = [];
for (const job of jobs) {
  // A review counts once it has a verdict; an objection is a `changes` verdict (as /api/agents).
  for (const r of run(`orch job show ${job.id} --json`).reviews) {
    if (ROLES.includes(r.reviewer) && r.verdict !== null) reviews.push(r);
  }
  for (const e of run(`orch job events ${job.id} --limit 100000 --json`)) {
    if (e.type !== 'models.drawn') continue;
    const models = ROLES.map((role) => e.payload?.roles?.[role]?.model);
    draws.push({ at: e.createdAt, sonnet: models.includes('sonnet') });
  }
}
const of = (model, from, to) => {
  const rs = reviews.filter((r) => r.model === model && r.createdAt >= from && r.createdAt <= to);
  return { objections: rs.filter((r) => r.verdict === 'changes').length, reviews: rs.length };
};
const times = (model) =>
  reviews
    .filter((r) => r.model === model)
    .map((r) => r.createdAt)
    .sort();
const [sonnet, haiku] = [times('sonnet'), times('haiku')];
// The window: the span in which these roles' reviews carry both models.
const from = [sonnet[0], haiku[0]].sort()[1];
const to = [sonnet.at(-1), haiku.at(-1)].sort()[0];
draws.sort((a, b) => (a.at < b.at ? -1 : 1));
const lastSonnetDraw = draws.filter((d) => d.sonnet).at(-1)?.at;
const firstDrawAfter = draws.find((d) => d.at > lastSonnetDraw)?.at;
console.log(
  JSON.stringify({
    jobs: jobs.length,
    window: { from, to },
    sonnet: of('sonnet', from, to),
    haiku: of('haiku', from, to),
    lastSonnetDraw,
    firstDrawAfter,
    haikuSince: of('haiku', lastSonnetDraw, '9999'),
  }),
);
```

It printed
`{"jobs":363,"window":{"from":"2026-11-26T10:06:01.442Z","to":"2026-11-28T23:14:14.819Z"},"sonnet":{"objections":3,"reviews":151},"haiku":{"objections":29,"reviews":162},"lastSonnetDraw":"2026-11-28T21:35:59.379Z","firstDrawAfter":"2026-11-28T22:58:39.537Z","haikuSince":{"objections":106,"reviews":552}}`.
The two figures overlap from the last Sonnet draw (21:36 UTC) to the window's end (23:14 UTC):
Haiku reviews of those 98 minutes are in both, since a job drawn before the removal could still
be reviewed by Sonnet after it.

The builders come from `GET /api/agents` of a dashboard started for the read on a free port
(`orch ui --port 4791`, then `curl -s http://127.0.0.1:4791/api/agents`, then the dashboard
stopped), its `byModel.builders` rows of role `builder`:

```text
{"role":"builder","model":"fable","sameAsAuthor":null,"fellBack":false,"jobs":112,"firstPassRate":0.8715596330275229}
{"role":"builder","model":null,"sameAsAuthor":null,"fellBack":false,"jobs":146,"firstPassRate":0.8308823529411765}
{"role":"builder","model":"opus","sameAsAuthor":null,"fellBack":false,"jobs":102,"firstPassRate":0.8725490196078431}
{"role":"builder","model":"opus","sameAsAuthor":null,"fellBack":true,"jobs":2,"firstPassRate":1}
```

The slide compares the two drawn models without a fallback; the 146 jobs with no recorded model
(before draws were recorded) and the 2 Opus jobs that fell back to it are left out. The read model
gives the rate and the jobs drawn, not the count of jobs with a finished verification run behind
the rate; that count is the one fraction with a denominator no larger than the jobs drawn that
equals the rate (89 of 102 for Opus, 95 of 109 for Fable), and the chart draws it.

The case still holds in this sitting: both reviewer groups have at least 20 reviews (the
`MIN_SAMPLE` of `src/core/model-notes.ts`), and the two-proportion z of 3 of 151 against 29 of 162
is about -4.6, past 1.96. The preview's "79 real catches" is not shown: no windowed source for it
came out of this sitting.

| Figure                                 | Value                                        | Population                                                                     | Window                                       | Definition                                                                             | From                                     |
| -------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------- |
| Sonnet objection rate                  | 3 of 151 (2.0%)                              | Sonnet reviews with a verdict of code-quality, ui-design, ux and accessibility | 2026-11-26 10:06 UTC to 2026-11-28 23:14 UTC | Reviews with a `changes` verdict, out of reviews with a verdict                        | `sonnet` of the model walk               |
| Haiku objection rate                   | 29 of 162 (17.9%)                            | Haiku reviews with a verdict of the same four roles                            | 2026-11-26 10:06 UTC to 2026-11-28 23:14 UTC | As above                                                                               | `haiku` of the model walk                |
| Sonnet removed from the four pools     | 2026-11-28 21:36 UTC to 2026-11-28 22:59 UTC | `models.drawn` events of every job                                             | Whole record                                 | The last draw of Sonnet for any of the four roles, and the next draw                   | `lastSonnetDraw`, `firstDrawAfter`       |
| Haiku objection rate since the removal | 106 of 552 (19.2%)                           | Haiku reviews with a verdict of the four roles                                 | 2026-11-28 21:36 UTC to the sitting          | As above                                                                               | `haikuSince` of the model walk           |
| Builder first-pass verification, Opus  | 87.3% (102 jobs)                             | Jobs whose builder drew Opus, without a fallback                               | Whole record, to 2026-12-08                  | Jobs whose first finished verification run passed, over those jobs with a finished run | `firstPassRate`, `jobs` of `/api/agents` |
| Builder first-pass verification, Fable | 87.2% (112 jobs)                             | Jobs whose builder drew Fable                                                  | Whole record, to 2026-12-08                  | As above                                                                               | `firstPassRate`, `jobs` of `/api/agents` |

## Updating the Tour

- **No expandable content.** Nothing in the Tour opens, expands, or hides content: no disclosure,
  accordion, drawer, dialog, "show more", tooltip carrying content, or `title` attribute. What is
  worth saying is on the slide; the rest is cut (it may live in this file). A test walks every
  slide at a wide and a narrow width and while presenting, and fails on any such element.
- **Re-date the snapshot.** Rerun the model walk and the builders read of "Model comparison" in
  one sitting, then replace every figure and `takenAt` of `MODELS` in
  `web/src/tour/reference.ts` and this section together, and the pools from
  `orch factory config`. If a reviewer group falls under 20 reviews or the difference under |z|
  1.96, the slide says so instead of the claim. Never mix figures from two moments under one date.
- **The author's own figures.** `already-operating` states the author's figures in plain words;
  they are typed on the slide, and the author keeps them current.
- **One read, three links out.** The Tour makes one read, `GET /api/jobs/job-16793858`, once,
  when `what-it-records` first opens, only to learn whether this installation has the example job:
  where it does not (a 404 on every installation but the author's), the dashboard "example" links
  are not shown. The links out of the dashboard are `what-it-records`' pull request, the landscape
  analysis under `landscape` and `alternatives`, and `what-changes`' repository on GitHub, each in a
  new tab. `using-orch` links only to pages (Tickets, Jobs, Home). Add neither a read nor an
  external link without a decision record.
- **Validate every claim.** A statement on a slide is checked against `src/`, `docs/`, or the
  record before it ships; a rework budget or any other number is shown only when the code or the
  snapshot gives it.
- **Keep slide addresses stable.** A slide's id is its address; a new slide takes a registry id
  above, and a removed slide's id (`problem`, `orch-is`, `stage-flow`, `roles`, `records`, `gates`,
  `differs`, `day-to-day`, `results`, `non-goals`, `next`, `assurance-alternatives`) simply opens
  the first slide.

## Competitors and sources

The Tour's competitor slides present the named comparisons in
[landscape.md](landscape.md#named-comparisons): Beads, Gas Town, AO, and six other orchestration or
autonomous-delivery systems, then the adjacent task-to-PR agents and merge queues, each claim
labelled demonstrated, documented, claimed, unverified, or not applicable, with its source. A slide
states only what that section states, with its label, date, and qualifiers.

The rule for refreshing it:

- **When**: before the Tour's competitor content changes or ships in a release, when the section's
  date is more than a month old, or when a compared product announces a change to how it
  coordinates agents, verifies work, or merges.
- **How**: every claim is read again from a current primary source, the product's own repository
  cloned and pinned to a commit with `file:line`, or its official documentation, and gets a new
  read date and commit. Nothing is carried over from the previous reading, from the 2026-11-24
  survey, or from memory; a claim whose source cannot be reached becomes "unverified", never
  "cannot".
- **Then**: update the section's date, its sources list, and any statement in
  [overview.md](overview.md) or the README that the new reading contradicts, before the slides
  change.

## Final review

This section is ticket 0396's record and describes the thirteen-slide Tour as it stood then;
the 2026-12-08 revision replaced those slides with the ones in the registry above. The claims it
refuses are still refused by `web/src/Tour.test.tsx`.

Ticket 0396 read the whole Tour as one presentation, as a senior technical executive with 15
minutes would, against the owner's content preview. The seven questions that reader must be able
to answer, the slides that answer each, what was weak, and what changed:

| Question                                               | Answered by                                                                                      | Weak before                                                                                                                                                  | Changed                                                                                                                                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. What is orch?                                       | `what-orch-is`, set up by `beyond-coding`                                                        | The opening's "What this Tour will show" promised three things and left out the results and the limits, so slides 3 and 10 arrived unannounced               | The three lines now follow the preview: how orch delivers, what it enforces and has already delivered, how it differs and where its guarantees end                                                     |
| 2. Why is it different from systems I already know?    | `landscape`, `alternatives`, `assurance-alternatives`                                            | `alternatives` put a ten-row matrix first and nine paragraphs of up to 560 characters under it; `landscape` and `assurance-alternatives` restated a headline | Each system has one panel of at most two sentences (its strength, then how orch differs), Beads and Gas Town first, above the matrix; the two paragraphs that repeated their slide's headline are gone |
| 3. How does it deliver without continuous supervision? | `how-it-works`, `using-orch`                                                                     | Nothing: the lifecycle, its rework arrows and the failure diagram already answer it                                                                          | Unchanged                                                                                                                                                                                              |
| 4. What gives me confidence in its output?             | `more-than-a-prompt`, `how-it-works`, `assurance-alternatives` (the four merge assurances)       | Nothing on the slides; the step from the How group into the comparison was abrupt                                                                            | A one-line bridge ended `what-it-records` (removed 2026-12-08)                                                                                                                                         |
| 5. How far can I trace why and how a change was made?  | `what-it-records`, supported by `how-it-works`, `more-than-a-prompt`, `delivery-data`            | "Not captured" was one loose clause; it did not say what is kept of a rewritten artifact                                                                     | It names the model's private reasoning, superseded artifact text (only a fingerprint is kept), and which model actually ran; "Inferred" stays "not confirmed"                                          |
| 6. What actual evidence shows this works?              | `already-operating`, `delivery-data`, the "example" links of `what-it-records`                   | Nothing: the figures were dated, sourced and apart from this installation's (the live box and source notes were removed 2026-12-08)                          | Unchanged; a test failed if a reference figure was written into a slide instead of read from `reference.ts` (removed 2026-12-08)                                                                       |
| 7. Where do its guarantees end?                        | `guarantees-end`, the merge-queue line of `assurance-alternatives`, `what-it-records`' last line | The Landscape group ended on orch's trade and jumped to a new group                                                                                          | A one-line bridge ended `assurance-alternatives` (removed 2026-12-08)                                                                                                                                  |

**Transitions.** Two bridges were added, each one line that names what comes next without
restating it: "Next: where this sits among the systems you already know." (end of
`what-it-records`) and "Next: exactly where orch's own guarantees end." (end of
`assurance-alternatives`). No other bridge was added: within a group each headline already follows
from the one before. Both bridges were later removed at the owner's request (2026-12-08), along
with the tagline line on `what-orch-is`, the "This installation" box on `already-operating`, the
Landscape source notes and the `delivery-data` command excerpt.

**Repetition.** `landscape` lost the paragraph that restated its headline, and `assurance-alternatives` the one
that restated "auto-merge isn't the differentiator".

**Focus.** After every slide change, however it was made, the focus is on the new slide's
heading. Before, it stayed on Next or a navigator link when one of them was used. The heading's
ring is the browser's own, for the keyboard only, in the theme's primary colour.

**Density.** Five slides lost text that said something twice or that a room cannot read.

- `landscape` keeps one of ticket 0394's eight dimensions, the one its headline is about: what
  stops an inadequately verified change from merging, for nine operating models, each with its
  example. Every row is one line. Who
  coordinates, what enforces progression and what counts as delivery are in "Detail kept off the
  slides" below; the other four dimensions were cut earlier and their statements are in
  [landscape.md](landscape.md).
- The `alternatives` matrix keeps one column of landscape.md's Matrix, "What enforces delivery",
  and the panels above it say the rest.
- `assurance-alternatives` says the coding agents' merge paths in one paragraph, with what orch
  combines and the others' real advantages beside it, then the conclusion and the four merge
  assurances, one line each. What each agent does, the longer statements and
  the source tags are in "Detail kept off the slides" below; orch's trade is not repeated there,
  because the next slide's product boundaries say it.
- `how-it-works` is the lifecycle diagram, its legend and one line on the fast and
  CI-authoritative variants. The table of what orch requires at each step is in "Detail kept off
  the slides" below.
- `delivery-data` keeps the chart and the reference box and says the A/B rule in one line; the
  steps are in the Walkthrough below.

Every table is set in the slides' reading size, and a body paragraph is at most about 70
characters wide.

**Fit.** `how-it-works`, `landscape` and `assurance-alternatives` fit a 1280x720 window without
scrolling, beside the navigator and while presenting, and a 1440x900 and a 1920x1080 window while
presenting. Content was cut to get there; nothing is hidden or collapsed, and no type is smaller.
The opt-in `e2e/screenshots.spec.ts` measures it where the captures are taken, because the fit
depends on the machine's fonts: the slide ends inside the window, and while presenting the page is
no taller than the window. Beside the navigator at 1280x720 the page itself still scrolls, because
the navigator's thirteen titles are taller than the window. Five other slides still scroll at
1280x720 while presenting (`what-orch-is`, `what-it-records`, `alternatives`, `using-orch`,
`delivery-data`), and beside the navigator three more do (`beyond-coding`, `already-operating`,
`more-than-a-prompt`).

**Registry.** Unchanged: thirteen slides, the same ids and order. The owner's preview already has
this order, and no slide failed the review badly enough to merge or cut it.

**Factual check.** The discovery audit's twelve inaccurate claims, and where the Tour stands on
each. "Refused" means the phrase is in the list a test of `web/src/Tour.test.tsx` refuses anywhere
under `web/src`.

| Audit claim                                         | In the Tour                                                                                                                                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every ticket follows the same seven stages          | Qualified on `how-it-works`: "Not every ticket takes this path", with the CI-authoritative and fast variants. Refused                                                                                              |
| Nothing is sent anywhere                            | Qualified on `what-orch-is`: the code goes to Anthropic through Claude Code and the PR to GitHub; the diagram draws the boundary. Refused                                                                          |
| Every proof is pinned to the same commit            | Absent from the slides. "What orch requires at each step" below names what each step's evidence is bound to (the spec's content hash, a commit and tree, a commit that only clean base merges may follow). Refused |
| Every state change or refusal is recorded           | Qualified on `what-it-records` (four classes, one of them "Not captured") and `guarantees-end` (actions outside orch are not prevented). Refused                                                                   |
| Code decides whether work is correct                | Denied on `more-than-a-prompt`: "Code doesn't decide whether the software is correct". Refused                                                                                                                     |
| Reviewers are guaranteed to run independently       | Absent. `guarantees-end` lists "every agent judgment or review being right" as not guaranteed; `what-it-records` says which model actually ran is not captured. Refused                                            |
| Branch protection requires approval                 | Absent. `guarantees-end` puts branch protection under "Depends on the environment". Refused                                                                                                                        |
| Others cannot auto-merge                            | Denied on `assurance-alternatives` (removed 2026-12-08; `landscape` now names the host's auto-merge policy as what governs a task-to-PR agent's merge). Refused                                                    |
| The record is immutable or tamper-proof             | Denied on `what-it-records` ("not signed or tamper-proof") and `guarantees-end` ("cryptographic audit integrity" is not guaranteed). Refused                                                                       |
| orch guarantees correctness                         | Denied on `guarantees-end`: its headline, and "absence of defects" under "Not guaranteed". Refused                                                                                                                 |
| Parallelism caused a quality decline                | Absent: no slide relates concurrency to quality. Refused                                                                                                                                                           |
| Every intervention is an intentional human decision | Denied on `using-orch`: "Not every stop is a real decision", with preventable operational stops and stops not yet attributed. Refused                                                                              |

**Accessibility.** `e2e/dashboard.spec.ts` runs axe (`@axe-core/playwright`, the WCAG 2.0, 2.1 and
2.2 A and AA rules) on every slide in the light and the dark theme, scoped to `main`, and expects
no violation. It also scans the presentation layout and the `landscape` slide at a phone's width.

Axe reported one violation while this test was written, once, and not again: `color-contrast` on
`what-orch-is`. The run did not keep the element. A probe reproduced the rule on that slide: with
transitions slowed, axe read the Previous button at 2.03:1 and then 4.4:1 while it left its
disabled grey. The test reaches `what-orch-is` the same way, by a change of address from the first
slide, which is the one step on which Previous becomes enabled. At normal speed the probe did not
reproduce it, so a scan taken during that transition is the most likely cause, not a proven one;
the settled colours pass, and no colour was changed. The scan now runs with motion removed (the
page asks for reduced motion, every transition and animation is switched off for the scan, and it
still waits for any animation left), and the test prints each violation's element and axe's
reason. Before that change, 39 of 40 repeated runs passed with only the wait; the other errored on
a Playwright trace file before its scan finished, which is not an axe result. After it, 20 of 20
passed.

Headings, the keyboard path (focus moves to the new heading, which matches `:focus-visible`; no
test measures the ring's colour), the progress bar under reduced motion, named diagrams and "never
colour alone" have their own tests.

## Detail kept off the slides

Detail the slides do not show, for the presenter and for a reader who wants it: what each step of
`how-it-works` requires, more dimensions of the operating models `landscape` compares, and the
coding agents' merge paths beside the merge-queue point of `guarantees-end`.

### What orch requires at each step

`how-it-works` draws the steps. Before the work moves on from each, orch requires:

| Step           | orch requires before progress                                                                                                                                                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spec           | a passing challenge verdict bound to the spec's content hash                                                                                                                                                                                                                                            |
| Build          | a passing verification run orch executed itself, bound to the commit, its tree and the policy fingerprint                                                                                                                                                                                               |
| Simplify       | both reports registered against a clean commit with a valid verification run                                                                                                                                                                                                                            |
| Review         | every required verdict bound to one commit, which only clean base merges may follow; no blocking finding                                                                                                                                                                                                |
| Approve        | an approval bound to that commit, which only clean base merges may follow; verification still valid                                                                                                                                                                                                     |
| PR             | only clean base merges since the approval; the verification policy unchanged                                                                                                                                                                                                                            |
| CI             | the checks passed for the delivered head                                                                                                                                                                                                                                                                |
| Verified merge | the merged head is the verified commit; a second read confirms the merge; where the repository sets a review check (`humanReview` in `factory.json`), its answer for the verified commit is recorded and does not ask for a person (a missing answer blocks too), or the merge is the dashboard's Merge |

Not every ticket takes this path: CI-authoritative verification (orch's own repository) runs pr
and ci before review (with `preReviewChecks`, only the named fast checks must pass before review
and the full suite runs after approval), a fast job runs only build, pr and ci, UI reviewers join
by file pattern, and acceptance items wait for a person.

### Operating models: three more dimensions

`landscape` shows where each tool puts the delivery decision. Nine operating models on three more
dimensions, each through its example in [landscape.md](landscape.md); "not covered"
means that page states nothing, which says nothing about the tools.
The progression and delivery cells of four rows restate its "Operating-model cells, 2026-12-07"
section: cloud agents from GitHub Copilot coding agent, Devin and Cursor cloud agents (documented,
2026-12-07); worktree GUIs from Agent Orchestrator (AO), describing AO only (demonstrated,
2026-12-07); review bots from Claude Code Review and Claude Approvals, Cursor's approval agent,
Tessl Review and OpenHands' reviewer automation (documented, 2026-12-07); merge queues from GitHub
Merge Queue and Mergify (documented, 2026-12-07). No specification framework is named in
landscape.md, so none was read.

| Operating model                         | Example (basis)                                     | Who coordinates                                           | What enforces progression                                                                                 | What counts as delivery                                                            |
| --------------------------------------- | --------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Interactive coding assistants           | Claude Code's own features (documented, 2026-12-06) | the agent and the person in the session, or a lead agent  | the agent and the person; hooks can block a tool call                                                     | usually a PR ready for review                                                      |
| Autonomous task-to-PR agents            | cloud agents (claimed, 2026-11-24)                  | the agent, from a task prompt                             | the agent inside the task; around it, the host's rulesets and branch protections                          | a PR; with auto-merge on, the merge                                                |
| Worktree and agent-session managers     | worktree GUIs (claimed, 2026-11-24)                 | the person, choosing what each session does               | AO: code routes CI and review feedback to sessions and checks the merge; a prompt steers the orchestrator | AO: a PR merged when asked, only at the exact head named; a ready PR only notifies |
| Dependency-aware work trackers          | Beads (demonstrated, 2026-12-06)                    | any number of agents claim ready work                     | the dependency graph decides readiness; the agent decides the rest                                        | an issue closed, at the agent's call                                               |
| Multi-agent factories and orchestrators | Gas Town (demonstrated, 2026-12-06)                 | agents, from written procedures                           | agents following procedures                                                                               | a merged branch proved by a post-merge check                                       |
| Specification frameworks                | spec frameworks (claimed, 2026-11-24)               | a written procedure the agent follows                     | not covered                                                                                               | not covered                                                                        |
| Review and attestation systems          | review bots (claimed, 2026-11-24)                   | not applicable: they comment on PRs others open           | nothing in the reviewer itself; the host, where its check is required                                     | a review on the PR (an approval where allowed), not a merge                        |
| Merge and integration automation        | merge queues (documented, 2026-12-06)               | not applicable: they order merges, they do not write code | the queue's own rules: order, required checks on the combined changes, removal on failure                 | the PR merged into the base after checks passed on the combined changes            |
| orch                                    | this repository (demonstrated)                      | code: the controller and TypeScript transitions           | TypeScript transitions and gates                                                                          | a verified merge that closes the ticket                                            |

What stops an inadequately verified change from merging, for four of them: cloud agents, "the host's branch rules
(required checks, reviews if configured); several merge on green through the host's auto-merge"
(documented, 2026-12-06); Gas Town, "the merging agent's judgement; it may merge past a failure it
judges pre-existing"; review bots, "nothing by themselves unless made a required check; some
approve low-risk PRs by policy" (the approvals documented, 2026-12-06; the attestation
projects could not be identified on 2026-12-07 and were not read); orch, "mergeDecision: exact-head merge, current base, verified
evidence; the merged tree compared after it".

### Coding agents and the four merge assurances

The coding agents' merge paths and the four merge assurances, from [landscape.md](landscape.md),
read 2026-12-06:

- **Claude Code**: cloud threads open PRs; auto-fix and PR Steward push fixes for failing checks
  and review comments. Zero setup, first party, parallel cloud execution. It does not merge
  itself; the host merges. With GitHub auto-merge and a Claude Approvals policy that does not ask
  for a person, a change can merge without anyone acting (documented, [CC6] [CC10]).
- **GitHub Copilot coding agent**: works in a session on GitHub Actions or a cloud sandbox and
  opens a PR. Native to GitHub, with team scale and governance. Agent Merge fixes failed workflows
  and conflicts; combined with GitHub auto-merge, GitHub merges the PR as soon as all requirements
  are met (documented, [GH2]).
- **Devin**: works in its own VM, runs tests and opens PRs, under the repository's branch rules
  like any engineer. Stacked PRs land bottom-up through a stack merge or GitHub auto-merge, with
  Devin watching CI on every layer (documented, [DV2]).
- **Cursor cloud agents**: run in VMs in parallel, produce merge-ready PRs and fix CI failures on
  the PRs they create; an approval agent can approve low-risk PRs within a risk threshold
  (documented, [CU1] [CU2] [CU3]). Automatic merging by the agent itself was not found in the
  documentation read (unverified); not found does not mean it cannot.

1. **Pinning a delivered head to successful verification.** orch merges only the commit its
   verification and GitHub's checks passed on (demonstrated). AO and the OpenHands watchdog also
   pin the head (demonstrated).
2. **Requiring an up-to-date branch.** GitHub's up-to-date rule, strict required checks
   (documented, [GH3]). On such a repository orch's receipt says prevented.
3. **Verifying an integration candidate before merging.** A merge queue (GitHub Merge Queue,
   Mergify) builds the PR merged with the latest base and the PRs ahead of it, and runs the checks
   on that candidate before landing (documented, [GH4]).
4. **Comparing the resulting tree after merging.** orch's detected: without the up-to-date rule,
   orch compares the merged tree with the verified tree and records a mismatch as an unverified
   merge (demonstrated).

Among the nine systems compared on 2026-12-06, the closest to orch's combination on parts are
OpenHands software factory, Gas City and AO (each demonstrated); none read combines all nine.

## Walkthrough

The path, in registry order. Present from `#/tour` with **Present** on; the right arrow moves one
slide.

1. **`beyond-coding`** (1 min). Say: "Writing code got faster. Getting it safely merged still
   takes work. The question is what you hand off, and what you still do."
   - Follow-up, "Isn't this just a task-to-PR agent with auto-merge?": no. With a task-to-PR agent
     you still set the rules for review, verification and merge; orch runs that workflow, in code.
     Slides 10 and 11 compare the tools.
2. **`what-orch-is`** (1.5 min). Say: "orch is a local controller. It calls Claude Code as the
   worker, in an isolated worktree, and decides whether each step counts."
   - Follow-up, "What leaves my machine?": Claude Code sends code to Anthropic and GitHub handles
     PRs and CI. The controller and its record stay local; there is no hosted service and no
     telemetry.
   - Follow-up, "Does it merge by itself?": only where merging is enabled for that repository;
     otherwise it stops at a ready PR with CI passing. Where the repository's own review check
     asks for a person (or has no answer for the verified commit), orch merges it only
     through Merge on the dashboard, whatever the setting.
   - Live evidence: Repos (`#/repos`) shows each repository and whether merging is enabled.
3. **`using-orch`** (1.5 min). Say: "My part is three steps: file the ticket, run `orch start`,
   inspect the result. When a job stops, it tells me why and what I can do."
   - Follow-up, "Are all stops real decisions?": no. Some are operational interruptions that still
     need work to make them recoverable; the failure diagram shows which kinds are retried within a
     budget.
   - Live evidence: Tickets (`#/tickets`), Jobs (`#/jobs`) and Home (`#/`), linked from the slide.
4. **`how-it-works`** (1.5 min). Say: "A full job moves through four sections, and orch won't let
   it move on until each stage's evidence exists and is bound to the right commit."
   - Follow-up, "What if review keeps failing?": each rework loop has a budget; when it is spent
     the ticket stops for a person (the dashed arrow).
   - Follow-up, "Does every change go through all of this?": no. A fast job uses build, PR and CI,
     and with CI-authoritative verification the PR and CI run before review (with
     `preReviewChecks`, only the named fast checks must pass before review and the full suite
     runs after approval). UI reviewers join by file pattern, and acceptance items wait for a
     person.
   - Follow-up, "What exactly does orch check at a step?": the table "What orch requires at each
     step" above.
   - Live evidence: any job's page under Jobs (`#/jobs`): its stage timeline and tabs.
5. **`more-than-a-prompt`** (1.5 min). Say: "Agents make judgments. orch enforces three rules:
   verification must run, review applies to a commit, and policy changes need a person."
   - Follow-up, "Can it delete a failing test?": in a full job that is flagged for the reviewers,
     not refused. Code checks that the judgments exist, not that they are right.
   - Follow-up, "When does a person merge?": when the repository's review check holds the change
     for a person; the People panel says so, and the job stops for Merge on the dashboard.
   - Live evidence: a job's Verification tab: the command, exit code, commit and policy of each
     run.
6. **`what-it-records`** (1.5 min). Say: "Every question you might ask about a merged change has a
   place to look, from the ticket as written to the merge receipt."
   - Follow-up, "Is it an audit log?": no. It is local and can be cross-checked against Git and
     GitHub; it is unsigned, and the model that actually ran is not independently confirmed.
   - Live evidence: the "example" link on each row (on the author's installation), and the pull
     request link on every installation.
7. **`already-operating`** (0.5 min). Say what the slide says: real work on my own repositories,
   most of it merged with nobody touching it.
8. **`delivery-data`** (1 min). Say: "Haiku objected far more often than Sonnet, so I took Sonnet
   out of those reviewer pools. The builders were about equal, so both stayed."
   - Follow-up, "Does that prove Haiku is the better reviewer?": no. Objection rate measures how
     often reviewers raised issues; review quality is which findings held up.
   - Follow-up, "Does orch change its own models?": never. It draws and records; a person edits
     the pool.
   - Live evidence: Agents (`#/agents`).
9. **`guarantees-end`** (1 min). Say: "Here's where my claims stop. orch enforces the process;
   correctness depends on your checks."
   - Follow-up, "Why no merge queue support?": a merge queue tests integration earlier; orch
     compares the merged tree afterwards and records a mismatch.
   - Follow-up, "Can someone bypass it?": yes: a direct merge on GitHub follows GitHub's rules.
   - Follow-up, "Can a repository keep a person in the loop?": yes: a review check in
     `factory.json` (`humanReview`); when its answer for the verified commit asks for a person, or
     none is recorded, orch leaves the merge to Merge on the dashboard.
10. **`landscape`** (1 min). Say: "Each tool puts the delivery decision somewhere: in GitHub's
    rules, in a merge queue, in an agent. orch checks the evidence and the verified head."
    - Follow-up, "Who coordinates in each, and what counts as delivered?": the table "Operating
      models: three more dimensions" above.
11. **`alternatives`** (1.5 min). Say: "Read each sparkline left to right through the phases; the
    dashed line rises above orch's where the tool does more, often at build."
    - Follow-up, "Are the sparklines measured?": no. They are judgments from each paragraph,
      which restates docs/landscape.md.
    - Follow-up, "Did you run them?": no. Nothing was run or benchmarked; docs/landscape.md gives
      each tool's basis (demonstrated, documented, claimed).
    - Follow-up, "Does orch always merge unattended?": no. The design-choice line names the one
      exception: a repository's own review check can leave a change for a person's Merge on the
      dashboard.
    - Live evidence: `docs/landscape.md`, "Named comparisons", linked from the slide.
12. **`what-changes`** (1 min). Say the closing question: "Which parts of our delivery workflow
    would we be comfortable handing off, and what evidence would we need?"
    - Follow-up, "Who else uses it?": only me, on my own repositories. Broader use is still to be
      shown, and the slide says so.
