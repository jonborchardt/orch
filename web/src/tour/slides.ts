/**
 * The Tour's slides in order, by group (ticket 0390). Each slide has its own address,
 * `#/tour/<id>`. The Why and How groups hold their registry slides (ticket 0392), and so does the
 * Landscape group (ticket 0394); the slides carried over from ticket 0348 in the last group keep
 * provisional ids until the ticket of the redesign series adds the slides of `REGISTRY` to its
 * module and removes the carried-over slides they supersede. `docs/tour.md` holds the registry
 * with its questions.
 */
import type { ReactNode } from 'react';

import { BOUNDARIES } from './boundaries.tsx';
import { HOW } from './how.tsx';
import { LANDSCAPE } from './landscape.tsx';
import { WHY } from './why.tsx';

export interface TourSlide {
  /** Kebab-case, unique, and the slide's address: `#/tour/<id>`. */
  id: string;
  title: string;
  /** One line under the headline, where the slide has one. */
  takeaway?: string | undefined;
  /** The primary visual and its prose. */
  body: ReactNode;
  /** Optional detail under the visual. */
  detail?: ReactNode;
}

export const GROUPS: { name: string; slides: TourSlide[] }[] = [
  { name: 'Why', slides: WHY },
  { name: 'How', slides: HOW },
  { name: 'Landscape', slides: LANDSCAPE },
  { name: 'Boundaries and use', slides: BOUNDARIES },
];

export const SLIDES: TourSlide[] = GROUPS.flatMap((g) => g.slides);

/** The target slides of the redesign, in order (ticket 0390's slide registry). */
export const REGISTRY: { group: string; id: string; question: string }[] = [
  {
    group: 'Why',
    id: 'beyond-coding',
    question: 'What changes when we delegate delivery rather than code generation?',
  },
  { group: 'Why', id: 'what-orch-is', question: 'What does orch actually do?' },
  {
    group: 'Why',
    id: 'already-operating',
    question: 'Is this a prototype, or has it delivered software?',
  },
  { group: 'How', id: 'how-it-works', question: 'What happens after I give orch a ticket?' },
  {
    group: 'How',
    id: 'more-than-a-prompt',
    question: 'What happens if an agent tries to proceed without sufficient evidence?',
  },
  {
    group: 'How',
    id: 'what-it-records',
    question: 'If I want to know why something happened, what can I inspect?',
  },
  { group: 'Landscape', id: 'landscape', question: 'What category of system is orch?' },
  {
    group: 'Landscape',
    id: 'alternatives',
    question: 'How does orch differ from orchestrators I already know?',
  },
  {
    group: 'Landscape',
    id: 'assurance-alternatives',
    question: 'How does it compare with coding agents and merge automation?',
  },
  {
    group: 'Boundaries and use',
    id: 'guarantees-end',
    question: 'What does orch not prove or provide?',
  },
  {
    group: 'Boundaries and use',
    id: 'using-orch',
    question: 'What does the developer actually do?',
  },
  {
    group: 'Boundaries and use',
    id: 'delivery-data',
    question: 'What can we learn when the engineering process is observable?',
  },
  {
    group: 'Boundaries and use',
    id: 'what-changes',
    question: 'Why should an engineering leader care?',
  },
];
