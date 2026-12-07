/**
 * An evidence disclosure (ticket 0390): a button that opens a dialog with a short excerpt
 * (rendered by `Markdown`), where it comes from, and, when given, an "Open in dashboard" link. The
 * link is a plain hash link, so the slide's address stays in history and Back returns to it; a job
 * target is built with `jobHref`.
 */
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
} from '@mui/material';
import { useId, useState } from 'react';

import { Markdown } from '../Markdown.tsx';
import { jobHref, type TabName } from '../tabs.ts';
import { SourceNote } from './SourceNote.tsx';

/** A dashboard hash (`#/runs`), or a job and its tab. */
export type DashboardTarget = `#/${string}` | { job: string; tab?: TabName };

export function EvidenceDisclosure({
  label,
  title,
  excerpt,
  source,
  target,
}: {
  /** The opening button's text. */
  label: string;
  title: string;
  /** Markdown. */
  excerpt: string;
  source: string;
  target?: DashboardTarget;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const href =
    target === undefined || typeof target === 'string' ? target : jobHref(target.job, target.tab);
  const close = () => {
    setOpen(false);
  };
  return (
    <>
      <Button
        variant="outlined"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <Dialog open={open} onClose={close} aria-labelledby={`${id}-title`} maxWidth="md" fullWidth>
        <DialogTitle id={`${id}-title`}>{title}</DialogTitle>
        <DialogContent>
          {/* A command wraps instead of scrolling, so all of it is readable without a pointer. */}
          <Box sx={{ '& pre': { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }}>
            <Markdown text={excerpt} />
          </Box>
          <SourceNote>{source}</SourceNote>
          {href !== undefined && (
            <Link href={href} sx={{ display: 'inline-block', mt: 1 }}>
              Open in dashboard
            </Link>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={close}>Close</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
