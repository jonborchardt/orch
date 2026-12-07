/**
 * The Tour's semantic treatments (ticket 0390): one look for each kind of claim a slide makes, so
 * meaning never rests on colour alone. Each has an icon from `tourIcons.tsx`, a text label, and a
 * palette role of `theme.ts` (`default` is the text colour). The role colours the icon and the
 * border; the label is always the text colour, which meets 4.5:1 where a role colour may not.
 */
import { Chip } from '@mui/material';

import { Icon, type IconName } from '../tourIcons.tsx';

export const TREATMENTS = {
  agentJudgment: { label: 'Agent judgment', icon: 'sparkle', color: 'secondary' },
  codeGate: { label: 'Code-enforced gate', icon: 'lock', color: 'primary' },
  executedEvidence: { label: 'Executed evidence', icon: 'terminal', color: 'info' },
  passing: { label: 'Passing outcome', icon: 'checkCircle', color: 'success' },
  blocking: { label: 'Blocking finding', icon: 'ban', color: 'error' },
  humanDecision: { label: 'Human decision', icon: 'person', color: 'warning' },
  inferred: { label: 'Inferred relationship', icon: 'question', color: 'default' },
  unavailable: { label: 'Unavailable or incomplete evidence', icon: 'hourglass', color: 'default' },
} as const satisfies Record<
  string,
  {
    label: string;
    icon: IconName;
    color: 'default' | 'primary' | 'secondary' | 'error' | 'info' | 'success' | 'warning';
  }
>;

export type TreatmentKind = keyof typeof TREATMENTS;

/** A treatment's icon and label; `label` replaces the default text, never the icon. */
export function Treatment({ kind, label }: { kind: TreatmentKind; label?: string }) {
  const t = TREATMENTS[kind];
  return (
    <Chip
      variant="outlined"
      color={t.color}
      icon={<Icon name={t.icon} />}
      label={label ?? t.label}
      data-treatment={kind}
      sx={{
        color: 'text.primary',
        '& > svg': { color: t.color === 'default' ? 'inherit' : `${t.color}.main` },
      }}
    />
  );
}
