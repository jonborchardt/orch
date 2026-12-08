/**
 * The Tour's slide layout (ticket 0390): the headline, a one-line takeaway, the primary visual,
 * and an optional detail region. The headline is the slide's one `h2`; the shell focuses it after
 * every slide change.
 */
import { Box, Typography } from '@mui/material';
import type { ReactNode, Ref } from 'react';

import { measure } from '../theme.ts';

export function Slide({
  headline,
  takeaway,
  visual,
  detail,
  headingRef,
}: {
  headline: string;
  takeaway?: string | undefined;
  visual: ReactNode;
  detail?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  return (
    <Box component="section" aria-labelledby="tour-section">
      <Typography
        id="tour-section"
        ref={headingRef}
        tabIndex={-1}
        variant="h4"
        component="h2"
        gutterBottom
        // As wide as its text, so the focus ring it takes after a slide change hugs the title; the
        // ring is the browser's own, shown for the keyboard only, in the theme's colour.
        sx={{
          width: 'fit-content',
          '&:focus-visible': { outlineColor: 'primary.main', outlineOffset: 4 },
        }}
      >
        {headline}
      </Typography>
      {takeaway !== undefined && (
        <Typography
          variant="subtitle1"
          component="p"
          color="text.secondary"
          sx={{ mb: 2, maxWidth: measure }}
        >
          {takeaway}
        </Typography>
      )}
      {visual}
      {detail !== undefined && (
        <Box data-region="detail" sx={{ mt: 3 }}>
          {detail}
        </Box>
      )}
    </Box>
  );
}
