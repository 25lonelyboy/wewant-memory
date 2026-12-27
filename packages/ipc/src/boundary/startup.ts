import { CORE_PROTOCOL_VERSION } from '@wewant-memory/shared';
import { startIpcServer, type IpcEventSource, type IpcOperationRegistration } from '../server';
import { createPipeName } from './pipe-name';
import {
  ensureInstallToken,
  removeRuntimeDescriptor,
  writeRuntimeDescriptor,
} from './runtime-files';
import type { BoundarySecurityPort } from './security';

export interface IpcBoundaryOptions {
  readonly runtimeDir: string;
  readonly security: BoundarySecurityPort;
  readonly operations: readonly IpcOperationRegistration[];
  readonly eventSource?: IpcEventSource;
}

export interface IpcBoundary {
  readonly pipeName: string;
  readonly token: string;
  readonly protocolVersion: string;
  close(): Promise<void>;
}

export async function startIpcBoundary(options: IpcBoundaryOptions): Promise<IpcBoundary> {
  const { runtimeDir, security, operations } = options;
  const protocolVersion = CORE_PROTOCOL_VERSION;
  const token = await ensureInstallToken(runtimeDir, security);
  const pipeName = createPipeName();
  const server = await startIpcServer({
    pipeName,
    token,
    protocolVersion,
    operations,
    security,
    ...(options.eventSource === undefined ? {} : { eventSource: options.eventSource }),
  });
  try {
    await writeRuntimeDescriptor(
      runtimeDir,
      { pipeName, pid: process.pid, token, protocolVersion },
      security,
    );
  } catch (error) {
    await server.close();
    throw error;
  }
  const expected = { pid: process.pid, token };
  let closePromise: Promise<void> | null = null;
  return {
    pipeName,
    token,
    protocolVersion,
    close() {
      closePromise ??= (async () => {
        try {
          await server.close();
        } finally {
          await removeRuntimeDescriptor(runtimeDir, expected);
        }
      })();
      return closePromise;
    },
  };
}
