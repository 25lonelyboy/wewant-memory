import { homedir } from 'node:os';
import { join } from 'node:path';

export const SHIM_RUNTIME_DIR_ENV = 'WEWANT_MEMORY_RUNTIME_DIR';

const DEFAULT_RUNTIME_DIR_NAME = 'wewant-memory';

export function resolveRuntimeDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const configured = env[SHIM_RUNTIME_DIR_ENV];
  if (configured !== undefined && configured.length > 0) {
    return configured;
  }
  const localAppData = env['LOCALAPPDATA'];
  const baseDir =
    localAppData !== undefined && localAppData.length > 0
      ? localAppData
      : join(homedir(), 'AppData', 'Local');
  return join(baseDir, DEFAULT_RUNTIME_DIR_NAME);
}
