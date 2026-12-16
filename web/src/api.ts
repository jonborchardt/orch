/** Typed fetch wrappers. State changes carry the CSRF token from /api/session. */
import type { BulkArchiveResult } from '../../src/ops/actions.ts';
import type {
  AcceptanceDiff,
  ActionRequest,
  ActionResponse,
  AgentsView,
  ApiError,
  Area,
  BoardRow,
  HomeView,
  JobDetailView,
  ReadinessView,
  RepoMergeBody,
  RepoPauseBody,
  ReposOverview,
  RunnerStatus,
  RunningView,
  RunsView,
  SessionInfo,
  SessionLogView,
  StopRequestBody,
  TicketDetail,
  TicketEvent,
  TicketFlow,
  TicketList,
  TicketView,
  UsageRange,
  UsageView,
} from '../../src/server/types.ts';

export class ApiFailure extends Error {
  readonly status: number;
  readonly type: string;

  constructor(status: number, type: string, message: string) {
    super(message);
    this.status = status;
    this.type = type;
  }
}

/** A rejection as one line of text: an Error's message, anything else as a string. */
export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A polled view's error: an `ApiFailure` as `type: message`, anything else as a string. */
export const failureText = (err: unknown) =>
  err instanceof ApiFailure ? `${err.type}: ${err.message}` : String(err);

async function parse<T>(res: Response): Promise<T> {
  if (res.ok) return (await res.json()) as T;
  let body: ApiError | undefined;
  try {
    body = (await res.json()) as ApiError;
  } catch {
    body = undefined;
  }
  throw new ApiFailure(
    res.status,
    body?.error.type ?? 'HttpError',
    body?.error.message ?? `${String(res.status)} ${res.statusText}`,
  );
}

async function getJson<T>(path: string): Promise<T> {
  return parse<T>(await fetch(path, { headers: { Accept: 'application/json' } }));
}

export const fetchBoard = (repo?: string) =>
  getJson<BoardRow[]>(`/api/jobs${repo ? `?repo=${encodeURIComponent(repo)}` : ''}`);
export const fetchRepos = () => getJson<string[]>('/api/repos');
export const fetchDetail = (id: string) => getJson<JobDetailView>(`/api/jobs/${id}`);
/** `since` (an ISO instant) narrows the headline metrics only. */
export const fetchRuns = (repo?: string, since?: string) => {
  const query = new URLSearchParams({ ...(repo ? { repo } : {}), ...(since ? { since } : {}) });
  return getJson<RunsView>(`/api/runs${query.size > 0 ? `?${query.toString()}` : ''}`);
};
export const fetchHome = () => getJson<HomeView>('/api/home');
export const fetchReposOverview = () => getJson<ReposOverview>('/api/repos/overview');
export const fetchAgents = () => getJson<AgentsView>('/api/agents');
export const fetchUsage = (hours: UsageRange) =>
  getJson<UsageView>(`/api/usage?hours=${String(hours)}`);
/** A document item's diff against the base, read when its card is shown. */
export const fetchAcceptanceDiff = (id: string, item: string) =>
  getJson<AcceptanceDiff>(`/api/jobs/${id}/acceptance/${encodeURIComponent(item)}/diff`);
/** The text of a registered acceptance file (Markdown or plain text), from its `url`. */
export async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new ApiFailure(res.status, 'HttpError', `${String(res.status)} ${url}`);
  return res.text();
}
export const fetchReadiness = (id: string) => getJson<ReadinessView>(`/api/jobs/${id}/readiness`);
export const fetchSessionLog = (id: string) =>
  getJson<SessionLogView>(`/api/jobs/${id}/session-log`);

let session: Promise<SessionInfo> | undefined;
export function fetchSession(): Promise<SessionInfo> {
  session ??= getJson<SessionInfo>('/api/session').catch((err: unknown) => {
    session = undefined;
    throw err;
  });
  return session;
}

/** A state-changing request: JSON body, the CSRF token, and one retry with a fresh token. */
async function post<T>(path: string, body: unknown, retry = true): Promise<T> {
  const { csrf } = await fetchSession();
  const res = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Orch-Csrf': csrf,
    },
    body: JSON.stringify(body),
  });
  try {
    return await parse<T>(res);
  } catch (err) {
    // The token is per `orch ui` process: a page left open across a restart holds a dead one.
    // The server refused before acting, so fetching the new token and resending once is safe.
    if (retry && err instanceof ApiFailure && err.message === 'Invalid CSRF token') {
      session = undefined;
      return post<T>(path, body, false);
    }
    throw err;
  }
}

export const postAction = (id: string, body: ActionRequest) =>
  post<ActionResponse>(`/api/jobs/${id}/actions`, body);

/** `order` is the server's proposed order of the open tickets; `all` is every ticket by id. */
export const fetchTickets = (view: 'all' | 'order', repo?: string) =>
  getJson<TicketList>(
    `/api/tickets?view=${view}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`,
  );
export const fetchTicket = (id: number) => getJson<TicketDetail>(`/api/tickets/${String(id)}`);
export const fetchTicketHistory = (id: number) =>
  getJson<TicketEvent[]>(`/api/tickets/${String(id)}/history`);
/** `?at=` and `?job=` of a factory map request; none for the newest job now. */
const flowQuery = (at: number | null, job: string | null = null) => {
  const q = new URLSearchParams();
  if (at !== null) q.set('at', String(at));
  if (job !== null) q.set('job', job);
  const s = q.toString();
  return s === '' ? '' : `?${s}`;
};
/** The ticket's newest job (or `job`) as a factory map, drawn at event `at` (null: now). */
export const fetchTicketFlow = (id: number, at: number | null, job: string | null = null) =>
  getJson<TicketFlow>(`/api/tickets/${String(id)}/flow${flowQuery(at, job)}`);
export const fetchJobFlow = (id: string, at: number | null) =>
  getJson<TicketFlow>(`/api/jobs/${encodeURIComponent(id)}/flow${flowQuery(at)}`);
export const fetchAreas = () => getJson<Area[]>('/api/tickets/areas');
export const fetchRunner = () => getJson<RunnerStatus>('/api/runner');
export const fetchRunning = () => getJson<RunningView>('/api/running');
/** `repo` is a path inside the repository; the server resolves and validates everything. */
export const createTicket = (body: Record<string, unknown>) =>
  post<TicketView>('/api/tickets', body);
/** One `orch ticket` mutation; `revision` makes the server refuse a ticket changed since. */
export const ticketAction = (
  id: number,
  body: { action: string; revision: number } & Record<string, unknown>,
) => post<TicketView>(`/api/tickets/${String(id)}/actions`, body);

/** Files the stop request for a live controller slot; the dashboard never starts or resumes one. */
export const postStop = (body: StopRequestBody) =>
  post<{ message: string }>('/api/controllers/stop', body);
export const postRepoMerge = (body: RepoMergeBody) =>
  post<{ repo: string; enabled: boolean; message: string }>('/api/repos/merge', body);
/** Pause or resume a repository; pausing stops only new work from starting. */
export const postRepoPause = (body: RepoPauseBody) =>
  post<{ repo: string; paused: boolean; message: string }>('/api/repos/pause', body);
export const postBulkArchive = (days: number) =>
  post<BulkArchiveResult>('/api/jobs/archive', { days });
