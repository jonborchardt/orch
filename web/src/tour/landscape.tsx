/** The Landscape group: the slide carried over from ticket 0348 until ticket 0390's series replaces it. */
import { across, Cards, Diagram, Lead, Point, Points, TALL, type BoxSpec } from './diagram.tsx';
import type { TourSlide } from './slides.ts';

// --- How it differs ---

/** One box per kind of tool, with what stops a wrong merge there (docs/landscape.md). */
const KIND_BOXES: Omit<BoxSpec, 'x' | 'y' | 'w' | 'h'>[] = [
  {
    icon: 'cloud',
    title: 'Cloud agents',
    lines: ['branch protection, and a person', 'reviewing the pull request'],
  },
  { icon: 'sparkle', title: "Claude Code's own features", lines: ['human review'] },
  { icon: 'layout', title: 'Worktree GUIs', lines: ['human review'] },
  { icon: 'doc', title: 'Spec frameworks', lines: ['human review'] },
  {
    icon: 'chat',
    title: 'Review bots',
    lines: ['nothing by themselves: a person', 'acts on their comments'],
  },
  {
    icon: 'merge',
    title: 'Merge queues',
    lines: ['the queue tests the merged result,', 'but writes no code'],
  },
];
/** Two to a row, three rows. */
const KINDS = [0, 1, 2].flatMap((row) =>
  across(
    { x: 5, y: 5 + row * (TALL + 8), w: 390, h: TALL, pitch: 400 },
    KIND_BOXES.slice(row * 2, row * 2 + 2),
  ),
);
const ORCH: BoxSpec = {
  x: 5,
  y: 5 + 3 * (TALL + 8),
  w: 790,
  h: 66,
  icon: 'lock',
  title: 'orch',
  lines: [
    'enforced in code: it runs the checks itself, pins them to one commit, and merges only that commit',
  ],
};

function Differs() {
  return (
    <Diagram
      name="What stops a wrong merge, by kind of tool"
      desc={`${[...KINDS, ORCH].map((b) => `${b.title ?? ''}: ${(b.lines ?? []).join(' ')}`).join('; ')}.`}
      height={ORCH.y + ORCH.h + 5}
    >
      <Cards boxes={[...KINDS, ORCH]} />
    </Diagram>
  );
}

export const LANDSCAPE: TourSlide[] = [
  {
    id: 'differs',
    title: 'How it differs from other AI coding tools',
    body: (
      <>
        <Lead>
          Many tools write code with AI agents. Where they differ most is what stops a wrong change
          from being merged. Branch protection is a GitHub rule that blocks a merge until checks
          pass and a person approves; review bots comment on a pull request; merge queues test each
          change on the latest base before merging it.
        </Lead>
        <Differs />
        <Points>
          <Point icon="scale">
            The finding: other tools buy autonomy by leaving assurance to branch protection and
            human review. orch enforces it in code.
          </Point>
          <Point icon="cloud">
            Cloud agents, for example Copilot coding agent, Devin and Cursor, run one task up to a
            pull request; branch protection and a person reviewing it decide the merge.
          </Point>
          <Point icon="ban">
            What orch gives up for that: one person, one machine, about one ticket at a time, Claude
            Code and GitHub only.
          </Point>
          <Point icon="magnifier">
            Source: survey of about 45 tools, 2026-11-24; claimed, not verified, for other tools.
          </Point>
        </Points>
      </>
    ),
  },
];
