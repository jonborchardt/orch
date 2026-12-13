import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { and, eq, inArray } from 'drizzle-orm';

import { acceptanceFile, isAcceptancePath, MAX_ACCEPTANCE_BYTES } from '../core/acceptance.ts';
import { checkArtifact } from '../core/artifact-rules.ts';
import { ValidationError } from '../core/errors.ts';
import { displayPath } from '../core/paths.ts';
import type { Db } from './client.ts';
import { artifacts, type Artifact } from './schema.ts';

export interface CheckedArtifact {
  /** Normalized relative path, forward slashes. */
  path: string;
  bytes: number;
  sha256: string;
  marker: string | null;
}

/**
 * The file must live inside the job artifact directory (no traversal, no absolute paths), be a
 * non-empty Markdown file, and satisfy the structure rule for its path (core/artifact-rules.ts).
 * The one exception is `acceptance/<item>/<file>` (core/acceptance.ts): any file type up to
 * `MAX_ACCEPTANCE_BYTES`, hashed over its bytes; `registerArtifact` checks it against its item.
 */
export function validateArtifact(artifactDir: string, relPath: string): CheckedArtifact {
  if (path.isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath)) {
    throw new ValidationError(
      `Artifact path must be relative to ${displayPath(artifactDir)}: ${relPath}`,
    );
  }
  const abs = path.resolve(artifactDir, relPath);
  const rel = path.relative(artifactDir, abs);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ValidationError(`Artifact must be inside ${displayPath(artifactDir)}: ${relPath}`);
  }
  const normalized = rel.split(path.sep).join('/');
  const acceptance = isAcceptancePath(normalized);
  if (acceptance && acceptanceFile(normalized) === null) {
    throw new ValidationError(
      `An acceptance artifact is acceptance/<item>/<file> (item a1, a2, ...): ${normalized}`,
    );
  }
  if (!acceptance && path.extname(abs) !== '.md') {
    throw new ValidationError(`Artifact must be a .md file: ${rel}`);
  }
  let st;
  try {
    st = statSync(abs);
  } catch {
    throw new ValidationError(`Artifact file not found: ${abs}`);
  }
  if (!st.isFile()) throw new ValidationError(`Artifact is not a file: ${abs}`);
  if (st.size === 0) throw new ValidationError(`Artifact is empty: ${abs}`);
  // Links (file or directory) that lead outside the artifact directory are not artifacts.
  const realDir = realpathSync.native(artifactDir);
  const realRel = path.relative(realDir, realpathSync.native(abs));
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
    throw new ValidationError(
      `Artifact must be inside ${displayPath(artifactDir)} (not a link out): ${rel}`,
    );
  }
  if (acceptance) {
    if (st.size > MAX_ACCEPTANCE_BYTES) {
      throw new ValidationError(
        `Acceptance artifact is larger than ${String(MAX_ACCEPTANCE_BYTES / (1024 * 1024))} MB: ${rel}`,
      );
    }
    const sha256 = createHash('sha256').update(readFileSync(abs)).digest('hex');
    return { path: normalized, bytes: st.size, sha256, marker: null };
  }
  const content = readFileSync(abs, 'utf8');
  const marker = checkArtifact(normalized, content);
  return {
    path: normalized,
    bytes: st.size,
    sha256: createHash('sha256').update(content).digest('hex'),
    marker,
  };
}

export function findArtifact(db: Db, jobId: string, relPath: string): Artifact | undefined {
  return db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.jobId, jobId), eq(artifacts.path, relPath)))
    .get();
}

/** Insert or refresh (same path registered twice is idempotent). */
export function upsertArtifact(tx: Db, row: Omit<Artifact, 'id'>): Artifact {
  return tx
    .insert(artifacts)
    .values(row)
    .onConflictDoUpdate({
      target: [artifacts.jobId, artifacts.path],
      set: {
        bytes: row.bytes,
        sha256: row.sha256,
        marker: row.marker,
        head: row.head,
        specSha256: row.specSha256,
        stage: row.stage,
        round: row.round,
        createdAt: row.createdAt,
      },
    })
    .returning()
    .get();
}

export function listArtifacts(db: Db, jobId: string): Artifact[] {
  return db.select().from(artifacts).where(eq(artifacts.jobId, jobId)).orderBy(artifacts.id).all();
}

/** Artifacts of several jobs in one query (the dashboard board), grouped by job id. */
export function artifactsByJob(db: Db, jobIds: readonly string[]): Map<string, Artifact[]> {
  const out = new Map<string, Artifact[]>(jobIds.map((id) => [id, []]));
  if (jobIds.length === 0) return out;
  // The jobId index returns each job's rows in index-key order, not id order; sorting each
  // job's few rows by id after the read is cheaper than an SQL ORDER BY over them all.
  const rows = db
    .select()
    .from(artifacts)
    .where(inArray(artifacts.jobId, [...jobIds]))
    .all();
  for (const a of rows) out.get(a.jobId)?.push(a);
  for (const list of out.values()) list.sort((a, b) => a.id - b.id);
  return out;
}
