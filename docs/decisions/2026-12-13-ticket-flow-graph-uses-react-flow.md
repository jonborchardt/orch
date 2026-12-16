# The ticket page's factory map uses React Flow, as a web devDependency

Superseded by [2026-12-13-factory-map-is-a-fixed-grid](2026-12-13-factory-map-is-a-fixed-grid.md).

**Decision.** The ticket page's factory map (ticket 0494) draws its graph with
[`@xyflow/react`](https://reactflow.dev) (React Flow, MIT). It is a `devDependency` in the root
`package.json`, next to React, MUI, and Vite: it is bundled into `web/dist` by `vite build` and is
never a runtime dependency of the `orch` CLI, which still depends on `drizzle-orm` alone. The map
is loaded lazily (`React.lazy` in `web/src/TicketDetail.tsx`), so the main bundle does not grow.

The graph itself is computed on the server: `flowGraph` in `src/core/flow.ts` is pure and reads a
job's mode, its events, and its artifact rows; `GET /api/tickets/<id>/flow[?at=<eventId>]`
(`ticketFlow` in `src/ops/tickets.ts`) serves it, because `web/` may not import `src/core/`. The
library only lays out and draws what that route returned; it decides nothing. The next-step hints
are a table (`NEXT_STEPS`) that `tests/flow.test.ts` runs through `transition`.

**Why a library.** The map needs nodes that hold React content (a stack of pass cards that are
buttons), edges between arbitrary nodes with labels (loop edges back over the path, dashed ghost
hints), pan and fit-to-view, and the room to grow (zoom, layout, more overlays) that the follow-up
tickets ask for. React Flow does all of that with React components as nodes and our own MUI
theme values on them.

**Rejected.**

- A hand-written SVG, like the Usage chart or the Flow list's glyphs: fine for a fixed strip, but
  edges between any two stations, label placement, panning, and fit-to-view would be a small
  graph library of our own to maintain.
- Mermaid or Graphviz (rendered text diagrams): nodes cannot be interactive React components,
  and both are larger and theme poorly with the dashboard's light and dark schemes.
- Cytoscape.js, D3: canvas or imperative APIs outside React, more code to bridge the theme and
  focus handling, and more weight for the same result.
- Extending the existing Flow list (`TicketFlow` in `web/src/Progress.tsx`): it is a one-line
  ordered list by design; passes, stacks, loops, and a scrubber are a different view.
