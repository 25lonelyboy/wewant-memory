import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GitPort } from '@wewant-memory/core';

const execFileAsync = promisify(execFile);

export function createGitCliAdapter(): GitPort {
  return {
    async resolveHead(repoDir: string): Promise<string> {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', repoDir, 'rev-parse', '--verify', 'HEAD'],
        { encoding: 'utf8', windowsHide: true },
      );
      return stdout.trim();
    },
  };
}
