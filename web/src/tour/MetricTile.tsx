/**
 * A metric tile (ticket 0390): one figure with its denominator, the population it counts, its
 * window, and a one-line definition, all visible. A figure is shown only when every part of it was
 * given and its sample reaches `MIN_SAMPLE`; otherwise the tile shows the unavailable treatment and
 * no number. The tile computes nothing beyond the share of the two counts it was given, rounded
 * down so that a share short of all never reads 100%. The compact form (ticket 0392) is the figure
 * first, then a short label and, when given, its period, with no population or definition line.
 */
import { Box, Typography } from '@mui/material';

import { Treatment } from './semantics.tsx';

/** Below this many samples a chart, a week of one, or a tile shows no figure. */
export const MIN_SAMPLE = 5;

export function MetricTile({
  label,
  value,
  denominator,
  figure,
  population,
  period,
  definition,
  compact = false,
}: {
  label: string;
  /** null or absent: the reply had no such field. */
  value: number | null | undefined;
  /** Absent: a count with no denominator. null: a denominator the reply should have had. */
  denominator?: number | null | undefined;
  /** Text shown in place of the count, which is then only the sample size (a duration). */
  figure?: string | undefined;
  /** Not shown by the compact form. */
  population?: string;
  period?: string | undefined;
  /** One sentence of at most 140 characters; the full wording is in docs/tour.md. */
  definition?: string;
  compact?: boolean;
}) {
  const missing =
    value === null || value === undefined || denominator === null || Number.isNaN(value);
  const sample = missing ? 0 : (denominator ?? value);
  const heading = (
    <Typography variant="subtitle1" component={compact ? 'p' : 'h4'}>
      {label}
    </Typography>
  );
  return (
    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }} data-metric={label}>
      {!compact && heading}
      {missing || sample < MIN_SAMPLE ? (
        <Box sx={{ my: 1 }}>
          <Treatment
            kind="unavailable"
            label={
              missing
                ? 'Not recorded'
                : `Not enough data yet (${String(sample)} of ${String(MIN_SAMPLE)} needed)`
            }
          />
        </Box>
      ) : (
        <Typography variant="h4" component="p" sx={{ my: 1 }}>
          {figure ??
            value.toLocaleString() +
              (denominator === undefined
                ? ''
                : ` of ${denominator.toLocaleString()} (${String(Math.floor((value / denominator) * 100))}%)`)}
        </Typography>
      )}
      {compact ? (
        <>
          {heading}
          {period !== undefined && (
            <Typography variant="body2" color="text.secondary">
              {period}
            </Typography>
          )}
        </>
      ) : (
        <>
          <Typography variant="body2">Population: {population}</Typography>
          <Typography variant="body2">Window: {period}</Typography>
          <Typography variant="body2">Definition: {definition}</Typography>
        </>
      )}
    </Box>
  );
}
