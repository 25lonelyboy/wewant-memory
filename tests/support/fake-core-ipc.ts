import { createOperationRegistration, startIpcServer, type IpcServer } from '@wewant-memory/ipc';
import { APP_VERSION, pingOperation, type CorePingResult } from '@wewant-memory/shared';

export interface FakeCoreIpcServerOptions {
  pipeName: string;
  token: string;
  protocolVersion: string;
  pingResult?: CorePingResult;
}

export interface FakeCoreIpcServer {
  close(): Promise<void>;
}

export async function startFakeCoreIpcServer(
  options: FakeCoreIpcServerOptions,
): Promise<FakeCoreIpcServer> {
  const pingResult: CorePingResult = options.pingResult ?? {
    pid: 999_999,
    protocolVersion: options.protocolVersion,
    appVersion: APP_VERSION,
    schemaVersion: '001_initial',
    operations: ['ping'],
  };
  const server: IpcServer = await startIpcServer({
    pipeName: options.pipeName,
    token: options.token,
    protocolVersion: options.protocolVersion,
    operations: [
      createOperationRegistration(pingOperation, () => ({
        ok: true,
        result: pingResult,
      })),
    ],
    security: {
      restrictFileToCurrentUser: () => Promise.resolve(),
      restrictNamedPipeToCurrentUser: () => Promise.resolve(),
    },
  });
  return {
    close: () => server.close(),
  };
}
