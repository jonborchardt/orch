/**
 * A compact metric tile (tickets 0390, 0392): the figure with its denominator and share, then a
 * short label and, when given, its period. The tile computes nothing beyond the share of the two
 * counts it was given, rounded down so that a share short of all never reads 100%.
 */
import { Box, Typography } from '@mui/material';

export function MetricTile({
  label,
  value,
  denominator,
  period,
}: {
  label: string;
  value: number;
  /** Absent: a count with no denominator. */
  denominator?: number | undefined;
  period?: string | undefined;
}) {
  return (
    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }} data-metric={label}>
      <Typography variant="h4" component="p" sx={{ my: 1 }}>
        {value.toLocaleString() +
          (denominator === undefined
            ? ''
            : ` of ${denominator.toLocaleString()} (${String(Math.floor((value / denominator) * 100))}%)`)}
      </Typography>
      <Typography variant="subtitle1" component="p">
        {label}
      </Typography>
      {period !== undefined && (
        <Typography variant="body2" color="text.secondary">
          {period}
        </Typography>
      )}
    </Box>
  );
}
