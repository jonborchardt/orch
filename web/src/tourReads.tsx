/**
 * The Tour's only reads (tickets 0392 and 0395, decisions
 * 2026-12-06-tour-opening-reads-and-links and 2026-12-07-tour-boundaries-and-use):
 * `GET /api/metrics` for the live box of the `already-operating` slide, and
 * `GET /api/jobs/<EXAMPLE_JOB>` for the "example" links of `what-it-records` and `using-orch`.
 * Each is read once, when a slide that needs it is first shown, and never again: the answers live
 * in `TourReads`, which the shell mounts for as long as the Tour is open. No poll, no write.
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import type { Metrics } from '../../src/server/types.ts';
import { errorText, fetchDetail, fetchMetrics } from './api.ts';

/** The one real change the "example" links of `what-it-records` and `using-orch` point at. */
export const EXAMPLE_JOB = 'job-16793858';

const READS = {
  /** A reply missing a field reads as no data. */
  metrics: (): Promise<Partial<Metrics>> => fetchMetrics(),
  /** Only whether this installation has the job: true when the read answers. */
  job: (): Promise<boolean> => fetchDetail(EXAMPLE_JOB).then(() => true),
};
type Key = keyof typeof READS;
type Value<K extends Key> = Awaited<ReturnType<(typeof READS)[K]>>;
/** null: not answered yet. */
export type Read<T> = { value: T } | { error: string } | null;

const Reads = createContext<{
  answers: { [K in Key]?: Read<Value<K>> };
  start: (key: Key) => void;
}>({ answers: {}, start: () => undefined });

export function TourReads({ children }: { children: ReactNode }) {
  const [answers, setAnswers] = useState<{ [K in Key]?: Read<Value<K>> }>({});
  const started = useRef(new Set<Key>());
  const start = useCallback((key: Key) => {
    if (started.current.has(key)) return;
    started.current.add(key);
    READS[key]().then(
      (value) => {
        setAnswers((a) => ({ ...a, [key]: { value } }));
      },
      (err: unknown) => {
        setAnswers((a) => ({ ...a, [key]: { error: errorText(err) } }));
      },
    );
  }, []);
  return <Reads.Provider value={{ answers, start }}>{children}</Reads.Provider>;
}

function useRead<K extends Key>(key: K): Read<Value<K>> {
  const { answers, start } = useContext(Reads);
  useEffect(() => {
    start(key);
  }, [key, start]);
  return answers[key] ?? null;
}

/** This installation's metrics, read when the calling slide is first shown. */
export const useLiveMetrics = () => useRead('metrics');

/** Whether this installation has the example job; false until the read answers, and when it fails. */
export function useExampleJob(): boolean {
  const read = useRead('job');
  return read !== null && 'value' in read;
}
