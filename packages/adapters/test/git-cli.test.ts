import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createGitCliAdapter } from '../src/index';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(repoDir: string, args: string[]): string {
  return execFileSync('git', ['-C', repoDir, ...args], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
}

function createFixtureGitRepo(): { repoDir: string; head: string } {
  const repoDir = makeTempDir('wewant-memory-git-');
  git(repoDir, ['init', '-b', 'main']);
  git(repoDir, ['config', 'user.name', 'Fixture']);
  git(repoDir, ['config', 'user.email', 'fixture@example.invalid']);
  git(repoDir, ['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(repoDir, 'README.md'), '# fixture\n', 'utf8');
  git(repoDir, ['add', 'README.md']);
  git(repoDir, ['commit', '-m', 'fixture commit']);
  return { repoDir, head: git(repoDir, ['rev-parse', 'HEAD']) };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Git CLI adapter', () => {
  it('在夹具 Git 仓中解析当前 HEAD 提交且不访问网络', async () => {
    const { repoDir, head } = createFixtureGitRepo();
    const gitPort = createGitCliAdapter();

    await expect(gitPort.resolveHead(repoDir)).resolves.toBe(head);
    expect(head).toMatch(/^[0-9a-f]{40}$/);
  });

  it('对非 Git 目录明确报错', async () => {
    const plainDir = makeTempDir('wewant-memory-not-git-');
    const gitPort = createGitCliAdapter();

    await expect(gitPort.resolveHead(plainDir)).rejects.toThrow();
  });
});
