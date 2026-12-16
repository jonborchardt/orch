# Brand

orch's visual identity, v1.0: a monochrome orchard mark. Three trees share a common boundary and
ground: independent agents operating within a controlled delivery system.

## Assets

The ten SVGs live in `web/public/brand/`, the one copy, as `orch-<lockup>-<light|dark>.svg`. Vite
copies them to `web/dist/brand/`, where `orch ui` serves them; `README.md` and this file link the
same files. They are copied from the identity sheet unchanged: never edit or redraw one. The
dashboard caches them for a year under their name, so a revised asset takes a new file name.

| Lockup       | Use                                                              | Minimum width |
| ------------ | ---------------------------------------------------------------- | ------------- |
| `horizontal` | navigation and documentation (the dashboard header, `README.md`) | 104 px        |
| `stacked`    | covers (the dashboard's Home page)                               | 64 px         |
| `icon`       | the standalone mark, for compact placements of 64 px or more     | 64 px         |
| `favicon`    | the solid-hill variant, for anything below 64 px (the tab icon)  | 16 px         |
| `app`        | app tiles; not wired, the dashboard has no web app manifest      |               |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/public/brand/orch-horizontal-dark.svg">
  <img alt="orch" src="../web/public/brand/orch-horizontal-light.svg" width="208">
</picture>

## Rules

- Colour: black `#000000` on light surfaces, white `#FFFFFF` on dark. App tiles use white or
  `#111111`. No gradients, shadows, or outlines.
- Always use the matching asset: `-light` on a light surface, `-dark` on a dark one. The SVGs are
  transparent, except the app tiles.
- Clear space: at least a quarter of the icon's diameter on every side.
- Never below the minimum width in the table; below 64 px use the favicon, not the icon.
- The wordmark is vector geometry: never retype the logo as live text. Where a name is needed for
  assistive technology, it is the image's or link's accessible name, `orch`.
- Supporting UI text uses a neutral sans-serif such as Inter. The dashboard keeps the theme's
  sans-serif stack (`fonts.sans`); do not add a font dependency for Inter.

## In the dashboard

- Sizes and any colour for the logo come from `web/src/theme.ts` (`logo`), under the dashboard's
  rule that components add no values of their own. `web/src/Logo.tsx` is the one component that
  renders a lockup.
- The header and Home follow the dashboard's theme mode (`theme.applyStyles('dark', ...)`), not
  only the OS setting. The favicon (`web/index.html`) and `README.md` use `prefers-color-scheme`,
  the first because a tab icon follows the browser, the second so GitHub shows the right one.
