import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ClockPort, EmbeddingPort, ModelPort } from '@wewant-memory/core';

export interface ManualClock extends ClockPort {
  set(iso: string): void;
}

export function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function createManualClock(initialIso: string): ManualClock {
  let current = new Date(initialIso);
  return {
    now: () => new Date(current.getTime()),
    set: (iso) => {
      current = new Date(iso);
    },
  };
}

function git(repoDir: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', repoDir, ...args], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
}

export function createFixtureGitRepo(parentDir: string): { repoDir: string; head: string } {
  const repoDir = join(parentDir, 'fixture-repo');
  git(parentDir, ['init', '-b', 'main', repoDir]);
  git(repoDir, ['config', 'user.name', 'Fixture']);
  git(repoDir, ['config', 'user.email', 'fixture@example.invalid']);
  git(repoDir, ['config', 'commit.gpgsign', 'false']);
  git(repoDir, ['config', 'core.autocrlf', 'false']);
  writeFileSync(join(repoDir, 'README.md'), '# fixture\n', 'utf8');
  git(repoDir, ['add', 'README.md']);
  git(repoDir, ['commit', '-m', 'fixture commit']);
  return { repoDir, head: git(repoDir, ['rev-parse', 'HEAD']) };
}

export function createFakeModel(): ModelPort {
  return {
    generateText: ({ prompt }) => Promise.resolve({ text: `fake:${prompt}` }),
  };
}

export function createFakeEmbedding(): EmbeddingPort {
  return {
    embed: ({ texts }) =>
      Promise.resolve({
        vectors: texts.map((text) => [text.length, 1, 0]),
      }),
  };
}
