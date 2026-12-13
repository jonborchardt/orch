/**
 * The orch logo (docs/brand.md): the light and the dark asset of one lockup, of which the theme's
 * colour scheme shows one. The wordmark is the asset's geometry, never text. Decorative unless
 * `label` names it; sizes come from `logo` in theme.ts.
 */
import { Box } from '@mui/material';

import { logo } from './theme.ts';

export function Logo({ lockup, label }: { lockup: keyof typeof logo; label?: string }) {
  const { width, height } = logo[lockup];
  const named =
    label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label };
  return (
    <Box component="span" data-logo={lockup} sx={{ display: 'inline-flex' }} {...named}>
      {(['light', 'dark'] as const).map((scheme) => (
        <Box
          key={scheme}
          component="img"
          alt=""
          src={`brand/orch-${lockup}-${scheme}.svg`}
          width={width}
          height={height}
          sx={(t) => ({
            display: scheme === 'light' ? 'block' : 'none',
            ...t.applyStyles('dark', { display: scheme === 'dark' ? 'block' : 'none' }),
          })}
        />
      ))}
    </Box>
  );
}
