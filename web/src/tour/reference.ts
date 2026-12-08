/**
 * The reference installation's model comparison (tickets 0390, 0395): a dated snapshot of the
 * author's own orch installation, taken once with read-only commands and never read from this
 * installation; the Tour shows it labelled as the author's snapshot. It holds the four reviewer
 * roles that drew Sonnet or Haiku, the builder's two models, and each role's pool.
 * `docs/tour.md` ("Model comparison") holds the walk that printed the reviewer counts and the
 * removal, and what `/api/agents` answered for the builders. To update it, rerun every command at
 * one moment and replace the figures and `takenAt` together, here and in `docs/tour.md`.
 */
export const MODELS = {
  /** When the commands ran, UTC. */
  takenAt: '2026-12-08 18:44 UTC',
  roles: ['code-quality', 'ui-design', 'ux', 'accessibility'],
  /** The span in which these roles' reviews carry both models, UTC. */
  window: { from: '2026-11-26 10:06 UTC', to: '2026-11-28 23:14 UTC' },
  /** Reviews with a verdict in the window; an objection is a `changes` verdict. */
  reviewers: [
    { model: 'Sonnet', objections: 3, reviews: 151 },
    { model: 'Haiku', objections: 29, reviews: 162 },
  ],
  /** The last draw of Sonnet for these roles, and the first draw after it, UTC. */
  removed: { lastDraw: '2026-11-28 21:36 UTC', nextDraw: '2026-11-28 22:59 UTC' },
  /** Haiku's reviews of these roles from the last Sonnet draw to the snapshot. */
  haikuSince: { objections: 106, reviews: 552 },
  /**
   * The builder role per model, whole record: jobs drawn, and the share of those with a finished
   * verification run whose first one passed, as `/api/agents` printed it. `passed` of `verified`
   * is that rate as counts: the only fraction with `verified` at most `jobs` that equals it.
   */
  builders: [
    { model: 'Opus', jobs: 102, firstPass: 0.8725490196078431, passed: 89, verified: 102 },
    { model: 'Fable', jobs: 112, firstPass: 0.8715596330275229, passed: 95, verified: 109 },
  ],
  /** Each role's model pool as `orch factory config` printed it on 2026-12-08. */
  pools: [
    ['spec-writer', 'Opus, Fable'],
    ['spec-challenger', 'Sonnet, Opus'],
    ['builder', 'Opus, Fable'],
    ['fast-builder', 'Opus'],
    ['simplifier', 'Sonnet, Haiku'],
    ['security', 'Opus'],
    ['correctness', 'Sonnet, Opus'],
    ['code-quality', 'Haiku'],
    ['ui-design', 'Haiku'],
    ['ux', 'Haiku'],
    ['accessibility', 'Haiku'],
    ['approver', 'Opus'],
  ],
} as const;
