/**
 * The Tour's slides in order, by group (ticket 0390). Each slide has its own address,
 * `#/tour/<id>`. `REGISTRY` sets the order and the groups; the slides themselves live in one module
 * per topic (Why and How, ticket 0392; Landscape, ticket 0394; Boundaries and use, ticket 0395, with
 * what-you-can-do, ticket 0424), so
 * `SLIDES` and `REGISTRY` list the same ids. `docs/tour.md` holds the registry with its questions.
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

/**
 * The target slides of the redesign, in presentation order (ticket 0390's slide registry). A
 * group is a run of consecutive slides; the slides live in their topic's module.
 */
export const REGISTRY: { group: string; id: string; question: string }[] = [
  {
    group: 'Why',
    id: 'beyond-coding',
    question: 'What changes when we delegate delivery rather than code generation?',
  },
  { group: 'Why', id: 'what-orch-is', question: 'What does orch actually do?' },
  { group: 'How', id: 'using-orch', question: 'What does the developer actually do?' },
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
  {
    group: 'In practice',
    id: 'already-operating',
    question: 'Is this a prototype, or has it delivered software?',
  },
  {
    group: 'In practice',
    id: 'delivery-data',
    question: 'What can we learn when the engineering process is observable?',
  },
  {
    group: 'Where it fits',
    id: 'guarantees-end',
    question: 'What does orch not prove or provide?',
  },
  { group: 'Where it fits', id: 'landscape', question: 'What category of system is orch?' },
  {
    group: 'Where it fits',
    id: 'alternatives',
    question: 'How does orch differ from orchestrators I already know?',
  },
  { group: 'Wrap-up', id: 'what-you-can-do', question: 'What can I try today?' },
  { group: 'Wrap-up', id: 'what-changes', question: 'Why should an engineering leader care?' },
];

/** Every slide by id, from the topic modules. */
const BY_ID = new Map([...WHY, ...HOW, ...LANDSCAPE, ...BOUNDARIES].map((s) => [s.id, s]));

/** The groups in order, each its registry slides in registry order. */
export const GROUPS: { name: string; slides: TourSlide[] }[] = [
  ...new Set(REGISTRY.map((r) => r.group)),
].map((name) => ({
  name,
  slides: REGISTRY.filter((r) => r.group === name).map((r) => {
    const slide = BY_ID.get(r.id);
    if (slide === undefined) throw new Error(`no slide "${r.id}"`);
    return slide;
  }),
}));

export const SLIDES: TourSlide[] = GROUPS.flatMap((g) => g.slides);
