/**
 * A metric tile (ticket 0390): one figure with its denominator, the population it counts, its
 * window, and a definition behind a disclosure. A figure is shown only when every part of it was
 * given and its sample reaches `MIN_SAMPLE`; otherwise the tile shows the unavailable treatment and
 * no number. The tile computes nothing beyond the share of the two counts it was given.
 */
import { Accordion, AccordionDetails, AccordionSummary, Box, Typography } from '@mui/material';

import { Icon } from '../tourIcons.tsx';
import { Treatment } from './semantics.tsx';

/** Below this many samples a chart, a week of one, or a tile shows no figure. */
export const MIN_SAMPLE = 5;

export function MetricTile({
  label,
  value,
  denominator,
  population,
  period,
  definition,
}: {
  label: string;
  /** null or absent: the reply had no such field. */
  value: number | null | undefined;
  /** Absent: a count with no denominator. null: a denominator the reply should have had. */
  denominator?: number | null | undefined;
  population: string;
  period: string;
  definition: string;
}) {
  const missing =
    value === null || value === undefined || denominator === null || Number.isNaN(value);
  const sample = missing ? 0 : (denominator ?? value);
  return (
    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }} data-metric={label}>
      <Typography variant="subtitle1" component="h4">
        {label}
      </Typography>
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
          {value.toLocaleString()}
          {denominator !== undefined &&
            ` of ${denominator.toLocaleString()} (${String(Math.round((value / denominator) * 100))}%)`}
        </Typography>
      )}
      <Typography variant="body2">Population: {population}</Typography>
      <Typography variant="body2">Window: {period}</Typography>
      <Accordion disableGutters elevation={0} slotProps={{ heading: { component: 'div' } }}>
        <AccordionSummary
          aria-label={`Definition of ${label}`}
          expandIcon={<Icon name="chevronDown" />}
          sx={{ px: 0 }}
        >
          Definition
        </AccordionSummary>
        <AccordionDetails sx={{ px: 0 }}>
          <Typography variant="body2">{definition}</Typography>
        </AccordionDetails>
      </Accordion>
    </Box>
  );
}
