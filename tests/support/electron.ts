import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { inheritedEnv } from './runtime';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
export const appDir = join(repoRoot, 'packages', 'app');
const appRequire = createRequire(join(appDir, 'package.json'));
export const electronExecutablePath = appRequire('electron') as string;

export async function launchElectronApp(runtimeDir: string): Promise<ElectronApplication> {
  return electron.launch({
    executablePath: electronExecutablePath,
    args: [appDir],
    env: inheritedEnv({ WEWANT_MEMORY_RUNTIME_DIR: runtimeDir }),
    timeout: 30_000,
  });
}
