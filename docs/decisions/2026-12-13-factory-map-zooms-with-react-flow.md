# The factory map's fixed grid sits in a React Flow viewport for zoom, pan, and fit

Supersedes [2026-12-13-factory-map-is-a-fixed-grid](2026-12-13-factory-map-is-a-fixed-grid.md).

**Decision.** The ticket page's factory map (ticket 0504) keeps everything the fixed grid decided:
one card per step at a constant position (`flowGrid` in `web/src/theme.ts`, `placeOf` in
`web/src/FlowGraph.tsx`), orthogonal lines computed by `route` from those positions, a shape that
depends only on the job's authority and mode, events that only recolour it, and no automatic
layout (no ELK, no dagre). What changes is the frame: `@xyflow/react` (React Flow, MIT, a root
`devDependency` in its own lazy `flow` chunk) draws the grid. `placeOf` gives each node's
position and size, a custom `card` node wraps the same `Card`, a custom `route` edge draws the
same points, arrow, label, and colours, and one non-interactive `grid` node spans the whole grid,
draws the reviewers' frame, and gives the fit its bounds. Nodes are not draggable, connectable,
selectable, or focusable; focus stays on each card's own button, and focusing one pans the
viewport just enough to show it at the current zoom. React Flow's keyboard announcements are off
(`disableKeyboardA11y`), so the caption stays the map's one live region, and its lines are hidden
from assistive technology, which reads them in words beside the map.

The viewport keeps the grid's aspect ratio (1288 / 1168), so the column's width decides the fit.
It fits once, when the map opens (`onInit`); polling, Play, and the scrubber change the cards and
lines but never the viewport. Zoom in, Zoom out, and Fit to view are buttons under the map;
dragging pans, and a pinch or Ctrl+wheel zooms while a plain wheel still scrolls the page.

The zoom range has a floor (ticket 0507): `minZoom` is the zoom at which a pass strip is 24 CSS
px (`24 / flowGrid.strip`), so no zoom a person can reach (the fit, Zoom out, a pinch) puts a strip
below WCAG 2.2's 2.5.8 target size. Neither exception applies: the strips touch, so their 24px
circles overlap (spacing), and nothing else brings a pass forward (the details panel lists passes
as text, not controls). So that the floor still fits the ticket page's column, a strip is the
band's full 48 flow px (`strip: 48, strips: 1`): one older pass shows, the rest scroll in the band,
and every line and lane stays where it was. Where the width fit would go below the floor, the fit
when the map opens and Fit to view put the map at the floor with the grid's top-left corner at the
region's. The cost: on a column narrower than about 670px (a phone) the map no longer fits whole;
it opens at spec and pans. Two 24px strips with a floor of 1 would lose the fit below 1288px, and
a taller band would need re-routing, so both were rejected.

**Why.** At 1288px the plain grid scrolled sideways in the ticket page's column (about 1070px)
and could not be zoomed to read a strip or to see the whole map at once. A viewport is what React
Flow does well; nothing it decides moves a card, so the reasons the fixed grid gave (nothing laid
out at run time, nothing moving while the page is open) still hold. The earlier objections are
answered in the code: the fit runs once instead of on every render, node sizes are known
constants so nothing waits on measuring, and cards stay real buttons in the tab order.

**Rejected.** Refitting whenever the container resizes, which would reset a person's zoom; a
hand-written pan and zoom on the plain grid, which would re-implement wheel, pinch, drag, and
clamping for one view.
