# The factory map is a fixed, hand-placed grid in plain HTML and SVG

Supersedes [2026-12-13-ticket-flow-graph-uses-react-flow](2026-12-13-ticket-flow-graph-uses-react-flow.md).

Superseded by [2026-12-13-factory-map-zooms-with-react-flow](2026-12-13-factory-map-zooms-with-react-flow.md),
which keeps the fixed grid and puts it in a React Flow viewport for zoom.

**Decision.** The ticket page's factory map (ticket 0502) is a fixed state diagram: one card per
step at a constant position (`flowGrid` in `web/src/theme.ts`, the cells in
`web/src/FlowGraph.tsx`), joined by orthogonal SVG lines whose points are computed from those
positions. The shape depends only on the job's authority and mode (`flowShape` in
`src/core/flow.ts`); a job's events only recolour it (gray and dashed until reached, a ring on the
current card, taken and last-taken lines, `×N` counts). `@xyflow/react` is removed.

Every edge comes from a closed list (`EDGES`), each carrying its source: a `NEXT_STEPS` row, which
`tests/flow.test.ts` runs through `transition` under the shape's authority and mode, or a fixed
sequence inside one stage. A recorded transition with no drawn edge (approver or PR rework, an
integration rework, an escalation from any stage but review, a resume) lights its target card and
counts on no edge.

No column stores a job's authority, so `ticketFlow` decides it once per request from the job's
whole event list (a start of pr after simplify means `ci`, of review `local`), else the job's
authorized policy, else the policy at its base branch, else `local`. A scrub never swaps the shape.

**Why.** Nothing is laid out at run time, so nothing moves while the page is open, which a graph
library's fit-to-view and node measuring fought. Cards are real buttons in a normally scrolling
container, so focus, scrolling, and names need no library workarounds (React Flow hid unmeasured
nodes and made unselectable ones inert). The positions are a dozen constants, and the routes a
switch over a closed edge list.

**Rejected.** Keeping React Flow to place a fixed grid (its viewport fights normal scrolling and
the accessibility checks); an automatic layout (ELK), which would move cards between jobs and
shapes.
