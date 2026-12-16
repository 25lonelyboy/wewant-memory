import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SHIM_RUNTIME_DIR_ENV, resolveRuntimeDir } from '../src/shim/runtime-dir';

describe('resolveRuntimeDir', () => {
  it('prefers the explicit runtime dir env var', () => {
    const configured = join('C:', 'temp', 'custom-runtime');
    expect(
      resolveRuntimeDir({
        [SHIM_RUNTIME_DIR_ENV]: configured,
        LOCALAPPDATA: join('C:', 'Users', 'tester', 'AppData', 'Local'),
      }),
    ).toBe(configured);
  });

  it('defaults to the wewant-memory directory under LOCALAPPDATA', () => {
    const localAppData = join('C:', 'Users', 'tester', 'AppData', 'Local');
    expect(resolveRuntimeDir({ LOCALAPPDATA: localAppData })).toBe(
      join(localAppData, 'wewant-memory'),
    );
  });

  it('falls back to the user profile when LOCALAPPDATA is missing', () => {
    expect(resolveRuntimeDir({})).toBe(join(homedir(), 'AppData', 'Local', 'wewant-memory'));
  });

  it('treats an empty override as unset', () => {
    const localAppData = join('C:', 'Users', 'tester', 'AppData', 'Local');
    expect(resolveRuntimeDir({ [SHIM_RUNTIME_DIR_ENV]: '', LOCALAPPDATA: localAppData })).toBe(
      join(localAppData, 'wewant-memory'),
    );
  });
});
