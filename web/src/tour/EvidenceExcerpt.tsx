/**
 * An evidence excerpt (ticket 0390): a short quoted excerpt shown on the slide (rendered by
 * `Markdown`), where it comes from, and, when given, an "Open in dashboard" link. Nothing is
 * hidden behind a control. The link is a plain hash link, so the slide's address stays in history
 * and Back returns to it; a job target is built with `jobHref`.
 */
import { Box, Link } from '@mui/material';

import { Markdown } from '../Markdown.tsx';
import { jobHref, type TabName } from '../tabs.ts';
import { SourceNote } from './SourceNote.tsx';

export function EvidenceExcerpt({
  excerpt,
  source,
  target,
}: {
  /** Markdown. */
  excerpt: string;
  source: string;
  /** A dashboard hash (`#/runs`), or a job and its tab. */
  target?: `#/${string}` | { job: string; tab?: TabName };
}) {
  const href =
    target === undefined || typeof target === 'string' ? target : jobHref(target.job, target.tab);
  return (
    <Box component="figure" sx={{ m: 0, pl: 2, borderLeft: 4, borderColor: 'divider' }}>
      {/* A command wraps instead of scrolling, so all of it is readable at any width. */}
      <Box
        component="blockquote"
        sx={{ m: 0, '& pre': { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }}
      >
        <Markdown text={excerpt} />
      </Box>
      <SourceNote>{source}</SourceNote>
      {href !== undefined && (
        <Link href={href} sx={{ display: 'inline-block', mt: 1 }}>
          Open in dashboard
        </Link>
      )}
    </Box>
  );
}
