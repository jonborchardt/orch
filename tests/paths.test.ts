import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  displayPath,
  displayPaths,
  findProjectRoot,
  installRoot,
  packageInfo,
  preMigrationBackupPath,
  runtimePaths,
} from '../src/core/paths.ts';

describe('runtimePaths', () => {
  it('honours ORCH_HOME override on any platform', () => {
    const p = runtimePaths({ ORCH_HOME: '/x/orch' }, 'linux', '/home/u');
    expect(p).toEqual({
      config: '/x/orch',
      data: '/x/orch',
      logs: join('/x/orch', 'logs'),
      tmp: join('/x/orch', 'tmp'),
    });
  });

  it('uses APPDATA / LOCALAPPDATA on Windows', () => {
    const p = runtimePaths(
      { APPDATA: 'C:\\U\\Roaming', LOCALAPPDATA: 'C:\\U\\Local' },
      'win32',
      'C:\\U',
    );
    expect(p.config).toBe(join('C:\\U\\Roaming', 'orch'));
    expect(p.data).toBe(join('C:\\U\\Local', 'orch'));
    expect(p.logs).toBe(join('C:\\U\\Local', 'orch', 'logs'));
  });

  it('falls back to home-relative dirs on Windows without env', () => {
    const p = runtimePaths({}, 'win32', 'C:\\U');
    expect(p.data).toBe(join('C:\\U', 'AppData', 'Local', 'orch'));
  });

  it('uses Application Support on macOS', () => {
    const p = runtimePaths({}, 'darwin', '/Users/u');
    expect(p.config).toBe(join('/Users/u', 'Library', 'Application Support', 'orch'));
    expect(p.data).toBe(p.config);
  });

  it('uses XDG dirs on Linux', () => {
    expect(runtimePaths({}, 'linux', '/home/u').config).toBe(join('/home/u', '.config', 'orch'));
    expect(runtimePaths({ XDG_DATA_HOME: '/d' }, 'linux', '/home/u').data).toBe(join('/d', 'orch'));
  });
});

describe('preMigrationBackupPath', () => {
  it('is a per-process, timestamped file under backups/ with no character Windows refuses', () => {
    const paths = runtimePaths({ ORCH_HOME: '/x/orch' }, 'linux', '/home/u');
    expect(preMigrationBackupPath(paths, new Date('2026-12-05T08:09:10.123Z'), 42)).toBe(
      join('/x/orch', 'backups', 'pre-migration-2026-12-05T08-09-10-123Z-42.tar.gz'),
    );
  });
});

describe('install metadata', () => {
  it('reads package.json from the install root', () => {
    expect(packageInfo().name).toBe('orch');
    expect(installRoot()).toMatch(/[\\/]$/);
  });
});

describe('findProjectRoot', () => {
  it('finds this repository from a subdirectory', () => {
    expect(findProjectRoot(join(installRoot(), 'src'))).toBeDefined();
  });

  it('returns undefined outside a repository', () => {
    expect(findProjectRoot(tmpdir())).toBeUndefined();
  });
});

describe('displayPath', () => {
  it('prints Windows paths with forward slashes', () => {
    expect(displayPath('E:\\github2\\resume', 'win32')).toBe('E:/github2/resume');
    expect(displayPath('\\\\host\\share\\x', 'win32')).toBe('//host/share/x');
    expect(displayPath('E:/github2/resume', 'win32')).toBe('E:/github2/resume');
  });

  it('leaves a path unchanged elsewhere, where a backslash is a file-name character', () => {
    expect(displayPath('/home/a\\b', 'linux')).toBe('/home/a\\b');
    expect(displayPath('/Users/a\\b', 'darwin')).toBe('/Users/a\\b');
  });
});

describe('displayPaths', () => {
  const input = {
    repoPath: 'E:\\github2\\resume',
    'C:\\key': 'C:\\x',
    unc: '\\\\host\\share\\x',
    list: ['D:\\a\\b', 'plain', { worktree: 'D:\\wt\\job' }],
    prose: 'see E:\\x\\y for details',
    multiLine: 'E:\\x\\y\nsecond line',
    relative: 'a\\b',
    n: 3,
    ok: true,
    none: null,
  };

  it('converts whole-path strings in nested data on Windows and nothing else', () => {
    const before = structuredClone(input);
    expect(displayPaths(input, 'win32')).toEqual({
      repoPath: 'E:/github2/resume',
      'C:\\key': 'C:/x',
      unc: '//host/share/x',
      list: ['D:/a/b', 'plain', { worktree: 'D:/wt/job' }],
      prose: 'see E:\\x\\y for details',
      multiLine: 'E:\\x\\y\nsecond line',
      relative: 'a\\b',
      n: 3,
      ok: true,
      none: null,
    });
    expect(input).toEqual(before);
  });

  it('is the identity elsewhere', () => {
    expect(displayPaths(input, 'linux')).toEqual(input);
  });

  it('serializes as the walk it replaced did (ticket 0491), own __proto__ keys included', () => {
    const PATH = /^(?:[A-Za-z]:[\\/]|\\\\)[^\r\n]*$/;
    const old = (v: unknown): unknown => {
      if (typeof v === 'string') return PATH.test(v) ? displayPath(v, 'win32') : v;
      if (Array.isArray(v)) return v.map(old);
      if (typeof v !== 'object' || v === null) return v;
      const proto: unknown = Object.getPrototypeOf(v);
      if (proto === Object.prototype || proto === null) {
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, old(x)]));
      }
      return v;
    };
    const parsed: unknown = JSON.parse(
      '{"2":"C:\\\\two","b":{"__proto__":{"p":"D:\\\\p"},"x":["E:\\\\x",1]},"a":"F:\\\\a"}',
    );
    const at = new Date(0);
    for (const v of [input, parsed, { at, nested: [{ at, m: new Map([[1, 2]]) }] }]) {
      const got = displayPaths(v, 'win32');
      expect(JSON.stringify(got)).toBe(JSON.stringify(old(v)));
      expect(got).toEqual(old(v));
    }
    const got = displayPaths(parsed, 'win32') as { b: object };
    expect(Object.keys(got.b)).toEqual(['__proto__', 'x']);
    expect(Object.getPrototypeOf(got.b)).toBe(Object.prototype);
  });
});
