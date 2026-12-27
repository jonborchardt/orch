/**
 * The source-controlled skill and agents must agree with the code: every role has an agent file
 * with valid frontmatter and the same default model, the reference templates satisfy the artifact
 * rules, and `orch install` links them all into an isolated Claude directory.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { FACTORY_HELP } from '../src/cli/factory.ts';
import { JOB_HELP } from '../src/cli/job.ts';
import { runInstall } from '../src/cli/install.ts';
import { TICKET_HELP } from '../src/cli/ticket.ts';
import {
  ACCESSIBILITY_HEADING,
  checkArtifact,
  needsAccessibilitySection,
} from '../src/core/artifact-rules.ts';
import { installRoot } from '../src/core/paths.ts';
import { CAUSES, INTERVENTION_CLASSES } from '../src/core/intervention.ts';
import { COVERAGE_HEADING, coverageReasons } from '../src/core/sensitive.ts';
import { MODELS, ROLES } from '../src/core/roles.ts';
import { BOX_STATUSES, CHOICE_KINDS } from '../src/core/workflow.ts';
import { tempDir } from './helpers.ts';

const root = installRoot();
const agentsDir = join(root, 'agents');
const skillDir = join(root, 'skills', 'factory');

function frontmatter(file: string): Record<string, string> {
  const text = readFileSync(file, 'utf8');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!m) throw new Error(`${file} has no frontmatter`);
  const out: Record<string, string> = {};
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('agents', () => {
  it('every role has an agent file whose frontmatter matches the roles table', () => {
    for (const role of ROLES) {
      const file = join(agentsDir, `${role.agent}.md`);
      expect(existsSync(file), file).toBe(true);
      const fm = frontmatter(file);
      expect(fm['name']).toBe(role.agent);
      expect(fm['model']).toBe(role.model);
      expect(MODELS).toContain(fm['model']);
      expect(fm['description']?.length ?? 0).toBeGreaterThan(40);
      expect(fm['tools']).toBeTruthy();
    }
    const files = readdirSync(agentsDir).filter((f) => f.endsWith('.md'));
    expect(files.sort()).toEqual(ROLES.map((r) => `${r.agent}.md`).sort());
  });

  it('reviewers and the approver cannot edit code; the builder can', () => {
    const tools = (agent: string) =>
      (frontmatter(join(agentsDir, `${agent}.md`))['tools'] ?? '').split(/,\s*/);
    for (const r of ROLES.filter((x) => x.kind === 'review')) {
      expect(tools(r.agent)).not.toContain('Edit');
      expect(tools(r.agent)).toContain('Write'); // its own review artifact
      const text = readFileSync(join(agentsDir, `${r.agent}.md`), 'utf8');
      expect(text).toContain('VERDICT');
      // Validation runs saw reviewers answer inline instead of writing the file when the harness
      // discouraged report files; every agent that writes an artifact says the file is the deliverable.
      expect(text).toContain('The review file is the deliverable');
    }
    expect(tools('factory-approver')).not.toContain('Edit');
    expect(tools('factory-approver')).toContain('Write'); // decision.md only
    expect(readFileSync(join(agentsDir, 'factory-approver.md'), 'utf8')).toContain(
      'The decision file is the deliverable',
    );
    const specWriter = readFileSync(join(agentsDir, 'factory-spec-writer.md'), 'utf8');
    expect(specWriter).toContain('The spec file is the deliverable');
    // job-0bda70aa turned "document next as an alias of status" into the reverse.
    expect(specWriter).toContain('never invert');
    const challenger = readFileSync(join(agentsDir, 'factory-spec-challenger.md'), 'utf8');
    expect(tools('factory-spec-challenger')).not.toContain('Edit');
    expect(tools('factory-spec-challenger')).toContain('Write'); // spec-review-N.md only
    expect(challenger).toContain('VERDICT');
    expect(challenger).toContain('The review file is the deliverable');
    // The simplifier only reports over-engineering; the builder applies what makes sense.
    expect(ROLES.find((x) => x.name === 'simplifier')?.agent).toBe('factory-simplifier');
    expect(tools('factory-simplifier')).not.toContain('Edit');
    expect(tools('factory-simplifier')).toContain('Write'); // round-N/simplify-review.md only
    expect(readFileSync(join(agentsDir, 'factory-simplifier.md'), 'utf8')).toContain(
      'The review file is the deliverable',
    );
    expect(readFileSync(join(agentsDir, 'factory-builder.md'), 'utf8')).toContain('simplify.md');
    expect(tools('factory-builder')).toContain('Edit');
    expect(tools('factory-spec-writer')).not.toContain('Edit');
  });

  it('a scope gap is rework, not a human decision (todo 0073)', () => {
    // Whitespace-normalized, so rewrapping the prose does not break the contract.
    const read = (agent: string) =>
      readFileSync(join(agentsDir, `${agent}.md`), 'utf8').replace(/\s+/g, ' ');
    const approver = read('factory-approver');
    expect(approver).toContain('REWORK-BUILD');
    expect(approver).toContain('REWORK-SPEC');
    for (const r of ROLES.filter((x) => x.kind === 'review')) {
      expect(read(r.agent), r.agent).toContain('A scope gap is BLOCKING, whatever your ownership');
    }
    // Ticket 0278: every reviewer and the approver write the Test coverage changes section.
    for (const agent of [
      ...ROLES.filter((x) => x.kind === 'review').map((x) => x.agent),
      'factory-approver',
    ]) {
      expect(read(agent), agent).toContain(`## ${COVERAGE_HEADING}`);
      expect(read(agent), agent).toContain('plan.sensitive.coverage');
    }
    expect(read('factory-spec-challenger')).toContain(
      'A spec that drops part of the request gets CHANGES unless the request itself or a human said to leave it out',
    );
    const skill = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
    expect(skill).toContain('orch job transition <id> rework');
    expect(skill).toContain('REWORK-SPEC');
  });

  it('reviewers report every blocker at once and stop widening from round 3 (ticket 0043)', () => {
    const norm = (s: string) => s.replace(/\s+/g, ' ');
    const anchors = [
      'complete batch',
      'From round 3 on',
      'a clear regression',
      'high-risk user-visible failure',
      'orch ticket add --from-job',
      'a vulnerability the diff introduces counts as a clear regression',
    ];
    for (const r of ROLES.filter((x) => x.kind === 'review')) {
      const text = norm(readFileSync(join(agentsDir, `${r.agent}.md`), 'utf8'));
      for (const a of anchors) expect(text, r.agent).toContain(a);
    }
    const skill = norm(readFileSync(join(skillDir, 'SKILL.md'), 'utf8'));
    for (const a of anchors) expect(skill).toContain(a);
    expect(skill).toContain('earlier `round-*/consolidated.md`');
  });

  it('every filing agent asks for a ## What with an example, a change and a reason (ticket 0510)', () => {
    const norm = (s: string) => s.replace(/\s+/g, ' ');
    const anchors = [
      'needs a `## What` that says what was seen, with an example',
      'the change you propose and why it is needed',
      '`--asks` carries an example',
    ];
    const files = [
      ...ROLES.filter((x) => x.kind === 'review' || x.kind === 'simplify').map((x) =>
        join(agentsDir, `${x.agent}.md`),
      ),
      ...['factory-approver', 'factory-builder', 'factory-fast-builder'].map((a) =>
        join(agentsDir, `${a}.md`),
      ),
      join(skillDir, 'SKILL.md'),
    ];
    expect(files).toHaveLength(11);
    for (const file of files) {
      const text = norm(readFileSync(file, 'utf8'));
      for (const a of anchors) expect(text, file).toContain(a);
    }
  });

  it('round 2 reviews the response and a MAJOR finding names its consequence (ticket 0463)', () => {
    const norm = (s: string) => s.replace(/\s+/g, ' ');
    const read = (agent: string) => readFileSync(join(agentsDir, `${agent}.md`), 'utf8');
    const reviewers = ROLES.filter((x) => x.kind === 'review').map((x) => x.agent);
    // Everything between the frontmatter and `## Ownership` is shared, byte for byte.
    const shared = (agent: string) => {
      const text = read(agent);
      const end = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(text)?.[0].length ?? 0;
      return text.slice(end, text.indexOf('## Ownership'));
    };
    expect(reviewers).toHaveLength(6);
    for (const agent of reviewers) expect(shared(agent), agent).toBe(shared(reviewers[0] ?? ''));
    const baseRule = 'the file at the merge base';
    const anchors = [
      'review the response, not the whole change again',
      "a line that is in `git diff <previous head>..HEAD` and also in the job's own change (`git diff <baseRef>...HEAD`)",
      'except at most two BLOCKING ones the earlier round missed',
      'A scope gap stays BLOCKING in every round',
      "With no previous round's head (round 1, or no job), the whole change is in scope",
      'For each earlier finding marked fixed, check three things',
      'a line starting `If ignored:`',
      'Try to disprove each finding before reporting it',
      'An empty review is a good outcome',
      'Write each finding for someone who has not opened the code',
      baseRule,
    ];
    for (const agent of reviewers) {
      for (const a of anchors) expect(norm(read(agent)), agent).toContain(a);
    }
    expect(norm(read('factory-reviewer-correctness'))).toContain(
      'recomputes the expected value with the same logic as the code under test. Code that was only moved owes no new tests',
    );
    const quality = norm(read('factory-reviewer-code-quality'));
    for (const a of [
      "A lint rule the project's configuration switches off is a statement of convention",
      'including one the diff made stale, is MAJOR',
      '("changed from X", "per review"), are MINOR',
      'A comment that was only moved is not new',
    ])
      expect(quality).toContain(a);
    const simplifier = norm(read('factory-simplifier'));
    expect(simplifier).toContain('Code that was moved or renamed is not code this change wrote');
    expect(simplifier).toContain('For a `bug` ticket');
    expect(simplifier).toContain(baseRule);
    const fourParts = 'for a person who watched nothing';
    expect(norm(read('factory-approver'))).toContain(fourParts);
    const skill = norm(readFileSync(join(skillDir, 'SKILL.md'), 'utf8'));
    expect(skill).toContain(fourParts);
    expect(skill).toContain('the options, each with its trade-off, one recommended');
    expect(skill).toContain('`plan.previousHead`');
    // Ticket 0621: carried reviewers are recorded, never launched.
    expect(skill).toContain('Every round runs every reviewer in `plan.agents`.');
    expect(skill).toContain(
      'Record each reviewer in `plan.carried` with `orch job review record <id> --reviewer <name> --carry --token <t>` and launch none of them',
    );
    expect(skill).toContain(
      'as "the previous round\'s head": code unchanged since that head is out of scope',
    );
    const reference = norm(readFileSync(join(skillDir, 'reference.md'), 'utf8'));
    expect(reference).toContain('`plan.previousHead` as "the previous round\'s head"');
    expect(reference).toContain(
      "the job's ticket type (`type` from `orch ticket show <key> --json`, when the job has a ticket)",
    );
  });

  it('builders and reviewers carry the rules other factories learned from failures (ticket 0044)', () => {
    const norm = (s: string) => s.replace(/\s+/g, ' ');
    const read = (agent: string) => norm(readFileSync(join(agentsDir, `${agent}.md`), 'utf8'));
    const inFull =
      'not only the lines a search returned; a rule the ticket does not name still applies';
    const builders = [
      inFull,
      'a user-visible behaviour, a command or flag, a file format, a default, an error code, an environment variable, or an authority rule',
      'is a question for a person, never something to work around',
      'A test must not change a file another test reads',
      'stops when the test ends, including on failure',
      'build on those commits, do not redo them',
    ];
    for (const agent of ['factory-builder', 'factory-fast-builder']) {
      for (const a of builders) expect(read(agent), agent).toContain(a);
    }
    for (const r of ROLES.filter((x) => x.kind === 'review')) {
      const text = read(r.agent);
      expect(text, r.agent).toContain(inFull);
      expect(text, r.agent).toContain('git show --remerge-diff <commit>');
      expect(text, r.agent).toContain('fall back to `git diff-tree --cc <commit>`');
    }
    for (const agent of ['factory-reviewer-correctness', 'factory-reviewer-security']) {
      expect(read(agent), agent).toContain(
        'A deny-by-default rule is tested in its empty case (nothing configured or listed) as well as its explicit one',
      );
    }
    const skill = norm(readFileSync(join(skillDir, 'SKILL.md'), 'utf8'));
    expect(skill).toContain(
      'Report a stage as done only when the `orch` command that completes it returned success in this session',
    );
    const reference = readFileSync(join(skillDir, 'reference.md'), 'utf8');
    expect(reference.split('"build on them, do not redo them"').length - 1).toBe(2);
  });
});

describe('skill', () => {
  it('has frontmatter and drives the workflow through orch commands only', () => {
    const fm = frontmatter(join(skillDir, 'SKILL.md'));
    expect(fm['name']).toBe('factory');
    expect(fm['description']).toContain('/factory');
    const body = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
    for (const cmd of [
      'orch factory start',
      'orch factory list',
      'orch factory next',
      'orch factory resume',
      'orch factory cancel',
      'orch factory check-readonly',
      'orch job session attach',
      '--adopt',
      'orch job transition',
      'orch job review record',
      'orch job artifact add',
      'orch job limit <id> --model',
      'orch job wait <id> --on',
      'orch gh pr status',
      'orch gh ci',
    ]) {
      expect(body, cmd).toContain(cmd);
    }
    expect(body).not.toMatch(/sqlite3|INSERT INTO|UPDATE jobs/);
    expect(body).toContain('--force');
    expect(body).toContain('clearly died');
    expect(body.toLowerCase()).toContain('cannot restart');
    // Decision 2026-11-25-retire-dispatch-launch: the skill starts no session for a job.
    for (const gone of [
      'dispatch <targets>',
      '## 2b',
      'step 2b',
      'create_session',
      'launch.fallback',
      'orch factory dispatch',
      'never starts a Claude process',
    ]) {
      expect(body, gone).not.toContain(gone);
    }
    expect(body.replace(/\s+/g, ' ')).toContain(
      'Only the foreground factory controller (`orch start`, `orch do`, `orch resume`) starts a Claude process, through `launchClaude`',
    );
  });

  it('records the claude-code session before the vscode-agents one, for the Session tab', () => {
    const body = readFileSync(join(skillDir, 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
    const claude = body.indexOf(
      'orch job session attach <id> --provider claude-code --ref "$CLAUDE_CODE_SESSION_ID"',
    );
    expect(claude).toBeGreaterThan(-1);
    expect(body.indexOf('--provider vscode-agents --ref <openLink>')).toBeGreaterThan(claude);
  });

  it('defaults a single job to the interactive session and reads notices on every next', () => {
    const body = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
    for (const phrase of [
      'interactive session',
      'plan.notices',
      'plan.noticeAck',
      'Any local process can',
      'information only',
      'never authorizes `--force`, a release, a cancel',
    ]) {
      expect(body, phrase).toContain(phrase);
    }
  });

  it('reference templates satisfy the artifact rules the CLI enforces', () => {
    const text = readFileSync(join(skillDir, 'reference.md'), 'utf8');
    const template = (heading: string): string => {
      const start = text.indexOf(`\n## ${heading}`);
      expect(start, heading).toBeGreaterThan(0);
      const open = text.indexOf('```markdown', start);
      const close = text.indexOf('```', open + 11);
      return text.slice(open + 11, close);
    };
    expect(checkArtifact('spec.md', template('spec.md'))).toBeNull();
    expect(checkArtifact('spec-review-1.md', template('spec-review-N.md'))).toBe('pass');
    expect(checkArtifact('build.md', template('build.md'))).toBeNull();
    // The template carries the section a job whose plan runs the accessibility reviewer needs.
    expect(needsAccessibilitySection(template('build.md'), ['accessibility'])).toBe(false);
    expect(
      checkArtifact('round-1/simplify-review.md', template('round-N/simplify-review.md')),
    ).toBeNull();
    expect(checkArtifact('round-1/simplify.md', template('round-N/simplify.md'))).toBeNull();
    expect(checkArtifact('round-1/review-ux.md', template('round-N/review-<reviewer>.md'))).toBe(
      'pass',
    );
    expect(checkArtifact('round-1/consolidated.md', template('round-N/consolidated.md'))).toBe('1');
    expect(checkArtifact('decision.md', template('decision.md'))).toBe('approve');
    const fullPr = template('pr.md (also used as the PR body)');
    expect(checkArtifact('pr.md', fullPr)).toBeNull();
    // Ticket 0466: what the change does, then how to read it; one line per criterion.
    for (const h of [
      '## What this PR does',
      '## Read it in this order',
      '## Validation',
      '## Known limitations',
      'Not in this PR:',
      'Tested:',
      'Skippable:',
      'never a range',
      '- [x] AC1',
      '- [x] AC2',
      '- [ ] AC3',
    ]) {
      expect(fullPr, h).toContain(h);
    }
    expect(fullPr).not.toContain('## Summary');
    expect(fullPr.indexOf('## Read it in this order')).toBeGreaterThan(
      fullPr.indexOf('## What this PR does'),
    );
    const fastPr = template('pr.md (fast job)');
    expect(checkArtifact('pr.md', fastPr)).toBeNull();
    for (const h of ['## Summary', '## Changed files', '## Validation', '## Known limitations']) {
      expect(fastPr, h).toContain(h);
    }
    for (const t of [fullPr, fastPr]) {
      expect(t).not.toMatch(/^# /m);
      expect(t).not.toMatch(/Factory job|artifact directory/);
    }
    // build.md's Validation lists each targeted check as run with its result, or as not run.
    expect(template('build.md')).toContain('not run');
    // Ticket 0278: the review, consolidated, and decision templates carry a Test coverage changes
    // section whose example entry satisfies the gate's own entry rule.
    for (const h of ['round-N/review-<reviewer>.md', 'round-N/consolidated.md', 'decision.md']) {
      const body = template(h);
      expect(body, h).toContain(`## ${COVERAGE_HEADING}`);
      const example = /^- (.+?: disabled test: .+?;) — /m.exec(body)?.[1] ?? '';
      expect(coverageReasons([example], body)[0]?.reason, h).toBeTruthy();
    }
  });

  it('the fast builder is the one fast-job agent and escalates instead of widening scope', () => {
    expect(ROLES.filter((r) => r.kind === 'fast-build').map((r) => r.agent)).toEqual([
      'factory-fast-builder',
    ]);
    const text = readFileSync(join(agentsDir, 'factory-fast-builder.md'), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    for (const phrase of [
      'Never widen scope',
      'ESCALATE: <reason>',
      'orch verify <jobId> --token <token>',
      'orch ticket edit <key> --body-file -',
      'not run',
      'The file is the deliverable',
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    const skill = readFileSync(join(skillDir, 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
    expect(skill).toContain('factory-fast-builder');
    expect(skill).toContain('orch ticket reopen');
  });

  it('the builder makes the accessibility checks before the first review (ticket 0480)', () => {
    const text = readFileSync(join(agentsDir, 'factory-builder.md'), 'utf8').replace(/\s+/g, ' ');
    for (const phrase of [
      'plan.ui',
      'when the project has one',
      '4.5:1',
      '3:1',
      'distinct',
      'keyboard focus is after each action',
      'inside this build visit',
      'before `build.md` is written',
      `## ${ACCESSIBILITY_HEADING}`,
      'not applicable',
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    const reference = readFileSync(join(skillDir, 'reference.md'), 'utf8');
    expect(reference).toContain(`## ${ACCESSIBILITY_HEADING}`);
  });

  it('a bug without a deterministic red escalates naming the reclassification (ticket 0270)', () => {
    for (const file of [
      join(skillDir, 'SKILL.md'),
      join(agentsDir, 'factory-builder.md'),
      join(agentsDir, 'factory-fast-builder.md'),
    ]) {
      const text = readFileSync(file, 'utf8').replace(/\s+/g, ' ');
      expect(text, file).toContain('orch ticket edit <key> --type chore');
      expect(text, file).toContain('lucky red');
    }
  });

  it('no builder is told to run the affected set locally (ticket 0529)', () => {
    for (const agent of ['factory-builder.md', 'factory-fast-builder.md']) {
      expect(readFileSync(join(agentsDir, agent), 'utf8'), agent).not.toContain('--changed');
    }
  });

  it("an agent's filing is told the held feature and the five-ticket limit (ticket 0284)", () => {
    for (const file of [
      join(skillDir, 'SKILL.md'),
      join(agentsDir, 'factory-builder.md'),
      join(agentsDir, 'factory-fast-builder.md'),
      join(agentsDir, 'factory-approver.md'),
    ]) {
      const text = readFileSync(file, 'utf8').replace(/\s+/g, ' ');
      expect(text, file).toMatch(/`feature`.{0,120}held/);
      expect(text, file).toContain('five per job');
      expect(text, file).toContain('`bug` or `chore`');
    }
  });

  it('the skill names every choice kind and --box, and the agents the post-merge marker (ticket 0374)', () => {
    const read = (file: string) => readFileSync(file, 'utf8').replace(/\s+/g, ' ');
    const skill = read(join(skillDir, 'SKILL.md'));
    // Each kind as the skill writes it: `cancel`, `resume:<stage>`, `split:hold`.
    for (const kind of CHOICE_KINDS) expect(skill, kind).toMatch(new RegExp(`\`${kind}[\`:]`));
    for (const status of BOX_STATUSES) expect(skill, status).toContain(status);
    expect(skill).toContain('`--box` is optional');
    expect(skill).toContain('appear without being recorded');
    expect(skill).toContain('never only `resume:spec`');
    expect(JOB_HELP).toContain('--box');
    expect(JOB_HELP).toContain('answer <id> <n>');
    expect(read(join(agentsDir, 'factory-spec-writer.md'))).toContain(
      'cannot be met by a change to the repository',
    );
    for (const agent of ['factory-approver.md', 'factory-builder.md']) {
      const text = read(join(agentsDir, agent));
      expect(text, agent).toContain('`- [ ] <item> — post-merge step: <step>`');
      expect(text, agent).toContain('never for undone work');
    }
    // The fast builder does not mark: its escalate rule is unchanged.
    expect(read(join(agentsDir, 'factory-fast-builder.md'))).not.toContain('post-merge step');
  });

  it('the skill and docs/metrics.md name every cause code; the agents name the cause (ticket 0382)', () => {
    const read = (file: string) => readFileSync(file, 'utf8').replace(/\s+/g, ' ');
    const skill = read(join(skillDir, 'SKILL.md'));
    const metrics = read(join(root, 'docs', 'metrics.md'));
    for (const cause of CAUSES) {
      expect(skill, cause).toContain(`- \`${cause}\`:`);
      expect(metrics, cause).toContain(`| \`${cause}\``);
    }
    for (const cls of INTERVENTION_CLASSES) expect(metrics, cls).toContain(`\`${cls}\``);
    expect(skill).toContain('leave `--cause` out when none does');
    for (const agent of ['factory-builder.md', 'factory-fast-builder.md', 'factory-approver.md']) {
      expect(read(join(agentsDir, agent)), agent).toContain('`cause: <code>`');
    }
  });

  it('names the two causes of ticket 0594 where those stops happen', () => {
    const raw = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
    const norm = (s: string) => s.replace(/\s+/g, ' ');
    const paragraph = (anchor: string) =>
      norm(raw.split(/\r?\n\s*\r?\n/).find((p) => norm(p).includes(anchor)) ?? '');
    const bugTickets = norm(raw.split('### Bug tickets')[1]?.split('\n### ')[0] ?? '');
    expect(bugTickets).toContain('--cause regression-not-deterministic');
    expect(paragraph('offer `duplicate:<ticket>`')).toContain('--cause already-delivered');
    expect(paragraph('partly or wholly met already')).toContain('--cause already-delivered');
    for (const agent of ['factory-builder.md', 'factory-fast-builder.md']) {
      const text = norm(readFileSync(join(agentsDir, agent), 'utf8'));
      expect(text, agent).toContain('`cause: regression-not-deterministic`');
    }
  });

  it('retries a reviewer or the approver without its file once, then escalates (ticket 0693)', () => {
    const raw = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
    const norm = (s: string) => s.replace(/\s+/g, ' ');
    const retry = norm(
      raw.split(/\r?\n\s*\r?\n/).find((p) => norm(p).includes('applies to every review round')) ??
        '',
    );
    expect(retry).toContain('and to approve');
    expect(retry).toContain('launch that one agent again once');
    expect(retry).toContain('--cause artifact-write-denied');
    expect(retry).toContain('denied twice');
    expect(retry).toContain("Never write, copy, or paste another agent's file");
  });
});

describe('orch install with the real skill and agents', () => {
  it('links the factory skill and every agent into an isolated Claude directory', () => {
    const claude = tempDir('orch-claude-real-');
    dirs.push(claude);
    const dry = runInstall({ source: root, 'claude-dir': claude, 'dry-run': true });
    expect(dry.problems).toBe(false);
    expect(dry.entries.map((e) => `${e.kind}:${e.name}`).sort()).toEqual(
      [
        'skill:factory',
        'skill:log-todo',
        'skill:adopt',
        'skill:review-local',
        ...ROLES.map((r) => `agent:${r.agent}`),
      ].sort(),
    );
    const real = runInstall({ source: root, 'claude-dir': claude });
    expect(real.problems).toBe(false);
    expect(real.entries.every((e) => e.state === 'linked')).toBe(true);
    expect(readFileSync(join(claude, 'skills', 'factory', 'SKILL.md'), 'utf8')).toContain(
      'name: factory',
    );
    expect(existsSync(join(claude, 'skills', 'factory', 'reference.md'))).toBe(true);
    // The ticket skill is installed for every repository, from its project-skill location.
    expect(readFileSync(join(claude, 'skills', 'log-todo', 'SKILL.md'), 'utf8')).toContain(
      'name: log-todo',
    );
    expect(readFileSync(join(claude, 'skills', 'review-local', 'SKILL.md'), 'utf8')).toContain(
      'name: review-local',
    );
    expect(frontmatter(join(claude, 'agents', 'factory-builder.md'))['name']).toBe(
      'factory-builder',
    );
    // Repeating is a no-op and the links still resolve to this repository.
    const again = runInstall({ source: root, 'claude-dir': claude });
    expect(again.entries.map((e) => e.state)).toEqual(real.entries.map(() => 'linked'));
  });
});

describe('review-local runs the simplifier and reviewers without orch (ticket 0411)', () => {
  const file = join(root, 'skills', 'review-local', 'SKILL.md');
  const body = () => readFileSync(file, 'utf8');
  const agents = ROLES.filter((r) => r.kind === 'simplify' || r.kind === 'review');

  it('has frontmatter and names the simplifier and every reviewer with its short name', () => {
    const fm = frontmatter(file);
    expect(fm['name']).toBe('review-local');
    expect(fm['description']).toContain('/review-local');
    expect(agents.map((r) => r.agent)).toContain('factory-simplifier');
    for (const r of agents) {
      expect(body(), r.agent).toContain(`\`${r.agent}\``);
      expect(body(), r.name).toContain(`\`${r.name}\``);
    }
  });

  it('reads the diff and untracked files, commits nothing, and files no tickets', () => {
    const flat = body().replace(/\s+/g, ' ');
    for (const part of [
      'git diff HEAD',
      '--exclude-standard',
      '--once',
      'no rendered UI change',
      'Nothing is committed, staged for commit, pushed, or stashed.',
      'never filed as tickets',
    ]) {
      expect(flat, part).toContain(part);
    }
  });

  it('runs no orch command and names no path that exists only in the orch repository', () => {
    expect(body()).not.toMatch(/orch (job|ticket|factory|verify|gh|do|start|resume)\b/);
    expect(body()).not.toMatch(/docs\/|src\/|todo\//);
  });

  it('every agent it runs says how to work with no job', () => {
    const paragraph =
      'With no job (the prompt says "no job", from `/review-local`), the diff and the stated intent stand in for `spec.md` and `build.md`, the review is written to the path in the prompt, and follow-ups are listed in the review instead of `orch ticket add`.';
    for (const r of agents) {
      const text = readFileSync(join(agentsDir, `${r.agent}.md`), 'utf8');
      expect(text.replace(/\s+/g, ' '), r.agent).toContain(paragraph);
    }
  });
});

describe('the todo skills use the ticket commands that exist', () => {
  const skill = (name: string) =>
    readFileSync(join(root, '.claude', 'skills', name, 'SKILL.md'), 'utf8');

  it('every orch ticket command log-todo names is in orch ticket --help', () => {
    const used = new Set([...skill('log-todo').matchAll(/orch ticket ([a-z]+)/g)].map((m) => m[1]));
    expect(used.size).toBeGreaterThan(3);
    for (const cmd of used) {
      expect(TICKET_HELP, `log-todo uses orch ticket ${String(cmd)}`).toContain(
        `\n  ${String(cmd)} `,
      );
    }
  });

  it('log-todo no longer writes the Markdown register, and a manual job can link a ticket', () => {
    expect(skill('log-todo')).not.toMatch(/index\.mjs|INDEX\.md|todo\/NNNN/);
    expect(existsSync(join(root, '.claude', 'skills', 'log-todo', 'index.mjs'))).toBe(false);
    // The manual path starts a ticket's job with `orch factory start ... --ticket <id>`.
    expect(FACTORY_HELP).toContain('--ticket <id>');
  });

  it('log-todo names no path that exists only in the orch repository', () => {
    expect(skill('log-todo')).not.toMatch(/docs\/|src\/|todo\//);
  });

  it('adopt dry-runs first, asks before --yes, and calls only orch (ticket 0410)', () => {
    const adopt = skill('adopt');
    expect(frontmatter(join(root, '.claude', 'skills', 'adopt', 'SKILL.md'))['name']).toBe('adopt');
    const used = new Set([...adopt.matchAll(/orch ticket ([a-z]+)/g)].map((m) => m[1]));
    expect(used).toContain('adopt');
    for (const cmd of used) {
      expect(TICKET_HELP, `adopt uses orch ticket ${String(cmd)}`).toContain(`\n  ${String(cmd)} `);
    }
    expect(adopt).not.toMatch(/docs\/|src\/|todo\//);
    // Every command it shows is an orch command, and the one it shows has no --yes: that comes
    // only after the file list was shown and the person said yes.
    const blocks = [...adopt.matchAll(/```sh\n\s*(\S+)[^]*?```/g)];
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) {
      expect(b[1]).toBe('orch');
      expect(b[0]).not.toContain('--yes');
    }
    const flat = adopt.replace(/\s+/g, ' ');
    expect(flat.indexOf('without `--yes`')).toBeGreaterThan(-1);
    expect(flat.indexOf('without `--yes`')).toBeLessThan(flat.indexOf('with `--yes` added'));
    for (const part of [
      '`.env`',
      'private keys',
      '`credentials*`',
      'Never continue without a yes',
    ]) {
      expect(flat, part).toContain(part);
    }
    expect(flat).toContain('exactly as the `log-todo` skill does');
  });
});
