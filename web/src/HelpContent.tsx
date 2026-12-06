import { Box, Typography } from '@mui/material';
import type { ReactNode } from 'react';

import type { Liveness } from '../../src/server/types.ts';
import { STAGES, STATE } from './format.ts';

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box component="section" sx={{ mt: 1.5 }}>
      <Typography variant="subtitle1" component="h2">
        {title}
      </Typography>
      <Typography variant="body2" component="div">
        {children}
      </Typography>
    </Box>
  );
}

/** The glossary inside Help's popover, loaded on its first open. */
export default function HelpContent({ refreshMs }: { refreshMs: number }) {
  return (
    <>
      <Typography variant="body2" color="text.secondary">
        The dashboard re-reads the shared orch database every {String(refreshMs / 1000)}s.
      </Typography>
      <Group title="Stages">
        <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
          {Object.entries(STAGES).map(([id, label]) => (
            <li key={id}>{label}</li>
          ))}
        </Box>
        needs human is a pause in the stage a job stopped at, not a stage of its own.
      </Group>
      <Group title="Statuses">
        <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
          {(Object.entries(STATE) as [Liveness, (typeof STATE)[Liveness]][]).map(([k, s]) => (
            <li key={k}>
              {s.glyph} {s.label}: {s.describe}
            </li>
          ))}
        </Box>
      </Group>
      <Group title="Leases and stale">
        A session owns a job through a lease it renews while it works. A live lease is not proof
        that a process is alive right now. Stale means the lease lapsed without renewal while the
        job still reads running.
      </Group>
      <Group title="Review rounds and CI repairs">
        Round r of max counts review rounds: when the last allowed round still asks for changes, the
        job escalates to needs human. Repairs n of max counts CI failures sent back to build: when
        that budget is spent, the job escalates to needs human too.
      </Group>
      <Group title="What the dashboard does not do">
        <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
          <li>
            Start or resume the factory controller: Start and Resume copy the command to run in a
            terminal. Stop next and Stop only file the stop request orch stop files.
          </li>
          <li>Message or steer a Claude session.</li>
          <li>Skip a gate, or merge without verification.</li>
          <li>Decide for you: a needs-human job waits for a person.</li>
        </Box>
      </Group>
    </>
  );
}
