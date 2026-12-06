import { Button, LinearProgress, Popover } from '@mui/material';
import { lazy, Suspense, useState } from 'react';

import { LoadError } from './LoadError.tsx';

// The `?` is on every screen; the glossary is its own chunk, fetched on the first open.
const HelpContent = lazy(() => import('./HelpContent.tsx'));

/** The app bar's `?`: a short glossary of orch's terms, the same on every section. */
export function Help({ refreshMs }: { refreshMs: number }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button
        aria-label="Help"
        color="inherit"
        size="small"
        sx={{ minWidth: 0 }}
        onClick={(e) => {
          setAnchor(e.currentTarget);
        }}
      >
        ?
      </Button>
      <Popover
        open={anchor !== null}
        anchorEl={anchor}
        onClose={() => {
          setAnchor(null);
        }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{
          paper: { role: 'dialog', 'aria-label': 'Help', sx: { p: 2, maxWidth: 480 } },
        }}
      >
        <LoadError>
          <Suspense fallback={<LinearProgress aria-label="Loading help" />}>
            <HelpContent refreshMs={refreshMs} />
          </Suspense>
        </LoadError>
      </Popover>
    </>
  );
}
