# The factory map's lines are controls, and each loop has its own colour and dash

Amends [2026-12-13-factory-map-is-a-fixed-grid](2026-12-13-factory-map-is-a-fixed-grid.md).

**Decision.** Every line of the ticket page's factory map (ticket 0505) is a keyboard control: its
SVG `<g>` has `role="button"`, `tabIndex=0`, a name ("From <step> to <step>: <label>, taken N
times"), and opens with a click, Enter, or Space, showing the edge's passes under the map as a card
does. The `<svg>` is no longer `aria-hidden`; its decoration (the reviewers' frame, each line's
paths, arrowhead, and label) is, so no hidden element holds focus. The visually hidden list of
lines is gone: the controls carry the same words. A wide transparent stroke is the click target;
a focus ring in the palette's primary colour shows on keyboard focus.

A send-back loop's identity is its colour plus its dash (`FlowPalette` and `flowGrid.loopDash`
in `web/src/theme.ts`), the same whether it was taken or not; its state is stroke width and
opacity (faded at `flowGrid.untakenOpacity` when untaken, `flowGrid.stroke.last` when taken
last). So the 0502 decision's "gray and dashed until reached" and "hidden from assistive
technology" no longer hold for lines; a forward line keeps its gray dashed, dark, and blue looks.
Each edge's passes (`passes` on `FlowEdge`, from `flowGraph` in `src/core/flow.ts`) carry the
source pass's round, the taking event, and for a send-back the source pass's result.

**Why.** Five send-backs in one red could not be told apart, and a line could not be opened.
Colour paired with a dash keeps loops distinct for colour-blind readers; keeping state off the
colour means a loop never changes identity as the job moves. Making the drawn line itself the
control keeps one name per line instead of a parallel list that could drift.

**Rejected.** HTML buttons positioned over each line's label (a second geometry to keep in step
with the routes; kept as the fallback if a screen reader rejects SVG buttons); colour by state
for loops (a loop would look like a different loop once taken).
