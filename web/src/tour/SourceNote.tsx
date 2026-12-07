/** Where a slide's claim or figure comes from, in one quiet line (ticket 0390). */
import { Typography } from '@mui/material';
import type { ReactNode } from 'react';

export function SourceNote({ children }: { children: ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
      Source: {children}
    </Typography>
  );
}
