# The factory map's lines are controls, and each loop has its own colour and dash

Amends [2026-12-13-factory-map-is-a-fixed-grid](2026-12-13-factory-map-is-a-fixed-grid.md) and
[2026-12-13-factory-map-zooms-with-react-flow](2026-12-13-factory-map-zooms-with-react-flow.md).

**Decision.** Every line of the ticket page's factory map (ticket 0505) is a keyboard control:
React Flow's element around the `route` edge is the button (`ariaRole: 'button'`, a name "From
<step> to <step>: <label as drawn>, taken N times", and through `domAttributes`, which React Flow
applies last, `tabIndex=0`, Enter and Space, focus and blur, and no `aria-roledescription` or
`aria-describedby`), while lines stay unselectable. A click (`onEdgeClick`), Enter, or Space shows
the edge's passes under the map as a card does; hover (`onEdgeMouseEnter`) or focus highlights it.
No line or ancestor is `aria-hidden` any more; the drawing inside each button (paths, arrowhead,
label) is. The visually hidden list of lines is gone: the controls carry the same words. A wide
transparent stroke is the click target; a focus ring in the palette's primary colour shows on
keyboard focus, and focusing a line pans its route into view as a focused card does.

A send-back loop's identity is its colour plus its dash (`FlowPalette` and `flowGrid.loopDash`
in `web/src/theme.ts`), the same whether it was taken or not; its state is stroke width and
opacity (faded at `flowGrid.untakenOpacity` when untaken, `flowGrid.stroke.last` when taken
last). So the earlier decisions' "gray and dashed until reached", lines "hidden from assistive
technology", and lines read "in words beside the map" no longer hold; a forward line keeps its
gray dashed, dark, and blue looks.
Each edge's passes (`passes` on `FlowEdge`, from `flowGraph` in `src/core/flow.ts`) carry the
source pass's round, the taking event, and for a send-back the source pass's result.

**Why.** Five send-backs in one red could not be told apart, and a line could not be opened.
Colour paired with a dash keeps loops distinct for colour-blind readers; keeping state off the
colour means a loop never changes identity as the job moves. Making the drawn line itself the
control keeps one name per line instead of a parallel list that could drift.

**Rejected.** HTML buttons positioned over each line's label (a second geometry to keep in step
with the routes; kept as the fallback if a screen reader rejects SVG buttons); colour by state
for loops (a loop would look like a different loop once taken).
