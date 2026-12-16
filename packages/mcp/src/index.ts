export const PACKAGE_NAME = '@wewant-memory/mcp' as const;

export { pingCore } from './shim/core-ipc-client';
export { SHIM_RUNTIME_DIR_ENV, resolveRuntimeDir } from './shim/runtime-dir';
