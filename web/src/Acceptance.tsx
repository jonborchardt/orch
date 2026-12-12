/**
 * The acceptance panel (ticket 0376): one card per acceptance item of a job, with its evidence
 * rendered in place and the person's Accept and Reject. Everything shown is the server's
 * `AcceptanceView`; the buttons post `accept-item` and `reject-item` with the digest on screen,
 * so the server refuses a decision on evidence that changed since. A summary above the cards
 * repeats each decidable item's buttons (ticket 0397); they open the card's own dialog.
 * Presentation only.
 */
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useEffect, useRef, useState } from 'react';

import type {
  AcceptanceDiff,
  AcceptanceFileView,
  AcceptanceItemView,
  AcceptanceView,
} from '../../src/server/types.ts';
import { Markdown } from './Markdown.tsx';
import { Notice, StatusRegion } from './Notice.tsx';
import { failureText, fetchAcceptanceDiff, fetchText, postAction } from './api.ts';
import { ago, type ChipColor } from './format.ts';
import { evidenceMaxHeight, fonts, textSize, weight } from './theme.ts';

type State = AcceptanceItemView['state'];

/** Each state as words (never colour alone), with the chip colour that goes with it. */
const STATE_TEXT: Record<State, { label: string; color: ChipColor; describe: string }> = {
  pending: { label: 'pending', color: 'warning', describe: 'Waits for your decision.' },
  accepted: { label: 'accepted', color: 'success', describe: 'Accepted for this evidence.' },
  rejected: { label: 'rejected', color: 'error', describe: 'Rejected; the job reworks it.' },
  stale: {
    label: 'stale',
    color: 'warning',
    describe: 'The evidence changed since it was accepted: look again.',
  },
  missing: {
    label: 'missing',
    color: 'default',
    describe: 'Not produced for the current head yet; there is nothing to decide.',
  },
};

const size = (bytes: number): string =>
  bytes < 1024
    ? `${String(bytes)} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} kB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** The text of one registered file, fetched when its card is shown; refetched when its bytes change. */
function useText(file: AcceptanceFileView | undefined): {
  text: string | null;
  error: string | null;
} {
  const [got, setGot] = useState<{ key: string; text: string | null; error: string | null }>({
    key: '',
    text: null,
    error: null,
  });
  const key = file === undefined ? '' : `${file.url}#${file.sha256 ?? ''}`;
  const url = file?.url;
  useEffect(() => {
    if (url === undefined) return;
    let live = true;
    fetchText(url).then(
      (text) => {
        if (live) setGot({ key, text, error: null });
      },
      (err: unknown) => {
        if (live) setGot({ key, text: null, error: failureText(err) });
      },
    );
    return () => {
      live = false;
    };
  }, [key, url]);
  return got.key === key ? got : { text: null, error: null };
}

function TextFile({ file, markdown }: { file: AcceptanceFileView; markdown: boolean }) {
  const { text, error } = useText(file);
  if (error !== null) return <Alert severity="error">{error}</Alert>;
  if (text === null) return <Typography color="text.secondary">Loading {file.name}…</Typography>;
  return markdown ? (
    <Markdown text={text} level={4} />
  ) : (
    <Box
      component="pre"
      tabIndex={0}
      role="region"
      aria-label={file.name}
      sx={{ m: 0, p: 1, overflowX: 'auto', fontSize: textSize.code, fontFamily: fonts.mono }}
    >
      {text}
    </Box>
  );
}

/** An image at the card's width; its button opens it at full size. */
function Shot({ file, alt }: { file: AcceptanceFileView; alt: string }) {
  const [zoom, setZoom] = useState(false);
  return (
    <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
      {file.variant !== null && (
        <Typography variant="body2" color="text.secondary">
          {file.variant}
        </Typography>
      )}
      <Button
        onClick={() => {
          setZoom(true);
        }}
        aria-label={`Zoom: ${alt}`}
        sx={{ p: 0, display: 'block', maxWidth: '100%' }}
      >
        <Box
          component="img"
          src={file.url}
          alt={alt}
          sx={{ maxWidth: '100%', display: 'block', border: 1, borderColor: 'divider' }}
        />
      </Button>
      <Dialog
        open={zoom}
        onClose={() => {
          setZoom(false);
        }}
        maxWidth={false}
        slotProps={{ paper: { 'aria-label': `Full size: ${alt}` } }}
      >
        <DialogContent sx={{ overflow: 'auto' }}>
          <Box component="img" src={file.url} alt={alt} sx={{ display: 'block' }} />
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              setZoom(false);
            }}
          >
            Close
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

/** A document's diff against the base, read when the card is shown; nothing for a new file. */
function DocumentDiff({ jobId, item }: { jobId: string; item: AcceptanceItemView }) {
  const [diff, setDiff] = useState<AcceptanceDiff | null>(null);
  const { id, digest } = item;
  // Read again when the item's bytes change (`digest`).
  useEffect(() => {
    let live = true;
    fetchAcceptanceDiff(jobId, id).then(
      (d) => {
        if (live) setDiff(d);
      },
      () => {
        if (live) setDiff(null);
      },
    );
    return () => {
      live = false;
    };
  }, [jobId, id, digest]);
  if (diff === null) return null;
  if (!diff.existed) {
    return (
      <Typography variant="body2" color="text.secondary" data-testid="acceptance-diff-new">
        {diff.target} is new: there is nothing on the base to compare with.
      </Typography>
    );
  }
  return (
    <Box>
      <Typography variant="subtitle2" component="h4">
        Changes to {diff.target} against the base
      </Typography>
      <Box
        component="pre"
        tabIndex={0}
        role="region"
        aria-label={`Diff of ${diff.target} against the base`}
        data-testid="acceptance-diff"
        sx={{ m: 0, p: 1, overflowX: 'auto', fontSize: textSize.code, fontFamily: fonts.mono }}
      >
        {diff.diff === '' ? 'No change against the base.' : diff.diff}
      </Box>
    </Box>
  );
}

/** One file as its type allows: an image, a player, rendered text, or a download link. */
function Evidence({ item }: { item: AcceptanceItemView }) {
  const images = item.files.filter((f) => f.show === 'image');
  const rest = item.files.filter((f) => f.show !== 'image');
  // `light` first, so a pair always reads light then dark.
  const ordered = [...images].sort((a, b) =>
    a.variant === 'light' ? -1 : b.variant === 'light' ? 1 : 0,
  );
  const altOf = (f: AcceptanceFileView) =>
    f.variant === null ? item.instruction : `${item.instruction} (${f.variant})`;
  return (
    <Stack spacing={1}>
      {ordered.length > 0 && (
        <Stack
          // A light and dark pair side by side; one above the other on a phone.
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          useFlexGap
          data-testid="acceptance-images"
        >
          {ordered.map((f) => (
            <Shot key={f.path} file={f} alt={altOf(f)} />
          ))}
        </Stack>
      )}
      {rest.map((f) =>
        f.show === 'video' ? (
          <Box
            key={f.path}
            component="video"
            controls
            preload="metadata"
            src={f.url}
            aria-label={item.instruction}
            sx={{ maxWidth: '100%' }}
          />
        ) : f.show === 'markdown' || f.show === 'text' ? (
          <Box key={f.path} data-file={f.name}>
            <Typography variant="subtitle2" component="h4">
              {f.name === 'transcript.md' ? 'Transcript of the recording' : f.name}
            </Typography>
            <TextFile file={f} markdown={f.show === 'markdown'} />
          </Box>
        ) : (
          <Typography key={f.path} variant="body2">
            <Link href={f.url} download={f.name}>
              Download {f.name}
            </Link>{' '}
            ({size(f.bytes)}; not shown in the page)
          </Typography>
        ),
      )}
    </Stack>
  );
}

/** "accepted by dashboard 5m ago", "rejected by ...: note", or what the state means. */
function stateLine(item: AcceptanceItemView): string {
  const d = item.decision;
  const base = STATE_TEXT[item.state].describe;
  if (d === null) return base;
  const who = `${d.decision === 'accept' ? 'Accepted' : 'Rejected'} by ${d.actor ?? 'unknown'} ${ago(d.at)}`;
  const note =
    (d.answer === null ? '' : `; own answer: ${d.answer}`) +
    (d.note === null ? '' : `; note: ${d.note}`);
  if (item.state === 'accepted' || item.state === 'rejected') return `${who}${note}.`;
  return `${base} Last decision: ${who.toLowerCase()}${note}.`;
}

type Decision = 'accept-item' | 'reject-item';
/**
 * Each card's "open my confirm dialog", by item id, so the summary's buttons reuse it. With
 * `report`, the result goes to the summary row that asked instead of the card.
 */
type Start = (a: Decision, report?: (message: string) => void) => void;
type Starters = Map<string, Start>;

/** Whether a person can decide the item now; the one rule for the card and the summary. */
const decidable = (view: AcceptanceView, item: AcceptanceItemView): boolean =>
  view.open && item.state !== 'missing' && item.digest !== null;

const titleIdOf = (view: AcceptanceView, item: AcceptanceItemView): string =>
  `acceptance-${view.jobId}-${item.id}`;

function Card({
  view,
  item,
  onDone,
  starters,
  onStart,
}: {
  view: AcceptanceView;
  item: AcceptanceItemView;
  onDone: () => void;
  starters: Starters;
  /** A decision starts, from the card or the summary: the summary drops its last result. */
  onStart: () => void;
}) {
  const [open, setOpen] = useState<Decision | null>(null);
  const [note, setNote] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement | null>(null);
  const report = useRef<((message: string) => void) | undefined>(undefined);
  // After a decision the button that opened the dialog goes away with the item's old state, so
  // focus moves to the card's title instead of falling to the page. Runs after the dialog's own
  // focus restore (a child's effect).
  useEffect(() => {
    if (done !== null && open === null) title.current?.focus();
  }, [done, open]);
  const state = STATE_TEXT[item.state];
  const titleId = titleIdOf(view, item);
  const rejecting = open === 'reject-item';
  const question = item.kind === 'question';
  const start: Start = (a, to) => {
    report.current = to;
    onStart();
    setNote('');
    setAnswer('');
    setError(null);
    setDone(null);
    setOpen(a);
  };
  // No dependency list: `start` is a new closure each render, so the map always holds the latest.
  useEffect(() => {
    starters.set(item.id, start);
    return () => {
      starters.delete(item.id);
    };
  });
  const submit = async () => {
    if (open === null || item.digest === null) return;
    setBusy(true);
    setError(null);
    try {
      const r = await postAction(view.jobId, {
        action: open,
        item: item.id,
        digest: item.digest,
        ...(note.trim() ? { reason: note.trim() } : {}),
        ...(rejecting && answer.trim() ? { answer: answer.trim() } : {}),
      });
      if (report.current) report.current(r.message);
      else setDone(r.message);
      setOpen(null);
      onDone();
    } catch (err) {
      setError(failureText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Paper
      variant="outlined"
      component="article"
      aria-labelledby={titleId}
      data-item={item.id}
      data-state={item.state}
      sx={{ p: 1.5 }}
    >
      <Stack spacing={1}>
        <Stack
          direction="row"
          spacing={1}
          useFlexGap
          sx={{ alignItems: 'center', flexWrap: 'wrap' }}
        >
          {/* Filled: the theme's contrast text meets AA on every role, an outlined warning does not. */}
          <Chip label={state.label} color={state.color} />
          <Typography
            id={titleId}
            ref={title}
            tabIndex={-1}
            component="h3"
            sx={{ fontWeight: weight.semibold }}
          >
            {item.id}: {item.instruction}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {item.kind}
            {item.target === null ? '' : ` ${item.target}`}
            {item.source === 'agent' ? ' · proposed by the job' : ''}
          </Typography>
        </Stack>
        <Typography variant="body2" data-testid="acceptance-state" title={item.decision?.at}>
          {stateLine(item)}
        </Typography>
        {/* Capped, with its own scroll bar, so long evidence does not push the buttons away. */}
        <Stack
          spacing={1}
          tabIndex={0}
          role="region"
          aria-label={`Evidence for ${item.id}: ${item.instruction}`}
          sx={{ maxHeight: evidenceMaxHeight, overflowY: 'auto' }}
        >
          {item.files.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              Expected: {item.expected.join('; ')}
            </Typography>
          ) : (
            <Evidence item={item} />
          )}
          {item.diff && <DocumentDiff jobId={view.jobId} item={item} />}
        </Stack>
        {decidable(view, item) && (
          <Stack direction="row" spacing={1}>
            {item.state !== 'accepted' && (
              <Button
                variant="contained"
                color="success"
                disabled={busy}
                // Named with the item, as in the summary: a list of buttons reads "Accept a1".
                aria-label={`Accept ${item.id}`}
                aria-describedby={titleId}
                onClick={() => {
                  start('accept-item');
                }}
              >
                Accept
              </Button>
            )}
            {item.state !== 'rejected' && (
              <Button
                variant="outlined"
                color="error"
                disabled={busy}
                aria-label={`Reject ${item.id}`}
                aria-describedby={titleId}
                onClick={() => {
                  start('reject-item');
                }}
              >
                Reject
              </Button>
            )}
          </Stack>
        )}
        <StatusRegion>
          {done !== null && (
            <Notice
              severity="success"
              onClose={() => {
                setDone(null);
              }}
            >
              {done}
            </Notice>
          )}
        </StatusRegion>
      </Stack>
      <Dialog
        open={open !== null}
        onClose={() => {
          if (!busy) setOpen(null);
        }}
        aria-labelledby={`${titleId}-confirm`}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle id={`${titleId}-confirm`}>
          {rejecting ? 'Reject' : 'Accept'} {item.id}?
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <Typography data-testid="acceptance-effect">
              {rejecting
                ? 'Records your rejection and returns the job to build as pending, with your note as the rework reason. The new evidence waits for you again. No session is started.'
                : 'Records that you accept this evidence as it is shown now. The merge waits until every item is accepted; evidence that changes later asks you again.'}
            </Typography>
            <Typography variant="body2">{item.instruction}</Typography>
            {rejecting && question && (
              <TextField
                label="Your answer (optional; sent to the job as yours)"
                value={answer}
                onChange={(e) => {
                  setAnswer(e.target.value);
                }}
                multiline
                minRows={2}
                slotProps={{ htmlInput: { maxLength: 500 } }}
              />
            )}
            <TextField
              label={
                rejecting
                  ? question
                    ? 'Note (required unless you give your answer)'
                    : 'Note (required; what to change)'
                  : 'Note (optional; recorded with the decision)'
              }
              required={rejecting && !question}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
              }}
              multiline
              minRows={2}
              slotProps={{ htmlInput: { maxLength: 500 } }}
              autoFocus
            />
            {error !== null && <Alert severity="error">{error}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              setOpen(null);
            }}
            disabled={busy}
          >
            Close
          </Button>
          <Button
            variant="contained"
            color={rejecting ? 'error' : 'success'}
            disabled={busy || (rejecting && note.trim() === '' && answer.trim() === '')}
            onClick={() => {
              void submit();
            }}
          >
            {rejecting ? 'Reject' : 'Accept'}
          </Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
}

/** "Awaiting your acceptance": the job's items, one card each. Renders nothing without items. */
export function AcceptancePanel({
  view,
  onDone,
  focus = false,
}: {
  view: AcceptanceView | null;
  onDone: () => void;
  /** `?panel=acceptance`: scroll the panel into view once it is rendered. */
  focus?: boolean;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const [starters] = useState<Starters>(() => new Map());
  // The result of a decision made from a summary row, shown and focused in that row: the card
  // may be far down the page.
  const [quickDone, setQuickDone] = useState<{ id: string; message: string } | null>(null);
  const quickStatus = useRef<HTMLDivElement | null>(null);
  // Runs after the dialog's own focus restore (a descendant's effect).
  useEffect(() => {
    if (quickDone !== null) quickStatus.current?.focus();
  }, [quickDone]);
  const shown = view !== null && view.items.length > 0;
  useEffect(() => {
    if (!focus || !shown) return;
    // Partial: jsdom has no scrollIntoView.
    const el: Partial<HTMLElement> | null = ref.current;
    el?.scrollIntoView?.({ block: 'start' });
    el?.focus?.();
  }, [focus, shown]);
  if (!shown) return null;
  const quick = view.items.filter((item) => decidable(view, item));
  return (
    <Paper
      variant="outlined"
      component="section"
      ref={ref}
      tabIndex={-1}
      id="acceptance"
      aria-labelledby="acceptance-title"
      data-testid="acceptance"
      // Below the sticky app bar when `?panel=acceptance` scrolls here.
      sx={{ mt: 2, p: 1.5, scrollMarginTop: (t) => t.spacing(9) }}
    >
      <Typography id="acceptance-title" variant="subtitle1" component="h2">
        {view.awaiting > 0 ? 'Awaiting your acceptance' : 'Acceptance'}
      </Typography>
      <Typography variant="body2" data-testid="acceptance-summary">
        {view.waiting === null
          ? 'Every item is accepted; the merge no longer waits for them.'
          : `${view.waiting}. The merge is refused until each is accepted.`}{' '}
        Job <Link href={`#/jobs/${view.jobId}`}>{view.jobId}</Link>
        {view.head === null ? '' : `, evidence for ${view.head.slice(0, 7)}`}.
        {view.open ? '' : ' This job is finished; nothing more is decided here.'}
      </Typography>
      {quick.length > 0 && (
        // The same Accept and Reject as each card below, so they are near the top of the page.
        <Stack
          component="ul"
          spacing={0.5}
          aria-label="Decide here"
          data-testid="acceptance-quick"
          sx={{ mt: 1, mb: 0, p: 0, listStyle: 'none' }}
        >
          {quick.map((item) => {
            const rowId = `${titleIdOf(view, item)}-quick`;
            const button = (action: Decision, label: string) => (
              <Button
                size="small"
                variant={action === 'accept-item' ? 'contained' : 'outlined'}
                color={action === 'accept-item' ? 'success' : 'error'}
                // Named with the item: a list of buttons would otherwise read "Accept, Accept".
                aria-label={`${label} ${item.id}`}
                aria-describedby={rowId}
                onClick={() => {
                  starters.get(item.id)?.(action, (message) => {
                    setQuickDone({ id: item.id, message });
                  });
                }}
              >
                {label}
              </Button>
            );
            return (
              <Stack
                key={item.id}
                component="li"
                direction="row"
                spacing={1}
                useFlexGap
                data-quick={item.id}
                sx={{ alignItems: 'center', flexWrap: 'wrap' }}
              >
                <Chip
                  size="small"
                  label={STATE_TEXT[item.state].label}
                  color={STATE_TEXT[item.state].color}
                />
                <Typography id={rowId} variant="body2" sx={{ flex: '1 1 12rem', minWidth: 0 }}>
                  {item.id}: {item.instruction}
                </Typography>
                {item.state !== 'accepted' && button('accept-item', 'Accept')}
                {item.state !== 'rejected' && button('reject-item', 'Reject')}
                {/* The region takes the focus: it is the element that is always there. */}
                <StatusRegion
                  ref={quickDone?.id === item.id ? quickStatus : undefined}
                  tabIndex={-1}
                  sx={{ flexBasis: '100%' }}
                >
                  {quickDone?.id === item.id && (
                    <Notice
                      severity="success"
                      onClose={() => {
                        setQuickDone(null);
                      }}
                    >
                      {quickDone.message}
                    </Notice>
                  )}
                </StatusRegion>
              </Stack>
            );
          })}
        </Stack>
      )}
      <Stack spacing={1.5} sx={{ mt: 1 }}>
        {view.items.map((item) => (
          <Card
            key={item.id}
            view={view}
            item={item}
            onDone={onDone}
            starters={starters}
            onStart={() => {
              setQuickDone(null);
            }}
          />
        ))}
      </Stack>
    </Paper>
  );
}
