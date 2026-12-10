/** Git invocation with argument arrays. `git` throws ToolError with stderr; `tryGit` returns undefined. */
import { ToolError } from '../core/errors.ts';
import { spawnTool } from '../core/exec.ts';
import { displayPath } from '../core/paths.ts';

export function git(cwd: string, ...args: string[]): string {
  const r = spawnTool('git', args, { cwd });
  if (r.status !== 0) {
    const detail = (r.stderr || r.stdout).trim();
    throw new ToolError(`git ${args[0] ?? ''} failed in ${displayPath(cwd)}: ${detail}`);
  }
  return r.stdout.trim();
}

/** An error's text on one line without a final period, so a caller can put it inside a sentence. */
export function sentencePart(text: string): string {
  return text.trim().replace(/\s+/g, ' ').replace(/\.$/, '');
}

export function tryGit(cwd: string, ...args: string[]): string | undefined {
  try {
    return git(cwd, ...args);
  } catch {
    return undefined;
  }
}
