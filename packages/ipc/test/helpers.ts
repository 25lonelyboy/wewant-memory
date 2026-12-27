import { createServer, type Server, type Socket } from 'node:net';
import { newUuidV7, type CoreEventEnvelope } from '@wewant-memory/shared';
import type {
  IpcClient,
  IpcEventSource,
  IpcEventSubscription,
  IpcSubscribeOptions,
} from '../src/index';

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitUntil(
  check: () => boolean,
  description: string,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await delay(10);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

export interface SyntheticEventSource {
  readonly source: IpcEventSource;
  emit(event: CoreEventEnvelope): void;
  listenerCount(): number;
  unsubscribeCount(): number;
}

export function createSyntheticEventSource(): SyntheticEventSource {
  const listeners = new Set<(event: CoreEventEnvelope) => void>();
  let unsubscribeCount = 0;
  return {
    source: {
      subscribe(onEvent) {
        listeners.add(onEvent);
        return () => {
          if (listeners.delete(onEvent)) {
            unsubscribeCount += 1;
          }
        };
      },
    },
    emit(event) {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    listenerCount: () => listeners.size,
    unsubscribeCount: () => unsubscribeCount,
  };
}

export interface EventCollector {
  readonly events: CoreEventEnvelope[];
  readonly subscription: IpcEventSubscription;
  readonly waitForEvents: (count: number) => Promise<CoreEventEnvelope[]>;
}

export function collectEvents(client: IpcClient, options: IpcSubscribeOptions): EventCollector {
  const events: CoreEventEnvelope[] = [];
  let waiter: (() => void) | null = null;
  const subscription = client.subscribe(options, (event) => {
    events.push(event);
    waiter?.();
  });
  const waitForEvents = (count: number): Promise<CoreEventEnvelope[]> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiter = null;
        reject(
          new Error(
            `Timed out waiting for ${String(count)} events; received ${String(events.length)}`,
          ),
        );
      }, 2_000);
      const check = (): void => {
        if (events.length >= count) {
          clearTimeout(timer);
          waiter = null;
          resolve([...events]);
        }
      };
      waiter = check;
      check();
    });
  return { events, subscription, waitForEvents };
}

export interface RawPipeServer {
  readonly pipeName: string;
  close(): Promise<void>;
}

export async function startRawPipeServer(
  onLine: (requestLine: string, socket: Socket) => void,
): Promise<RawPipeServer> {
  const pipeName = `\\\\.\\pipe\\wewant-memory-ipc-events-raw-${newUuidV7()}`;
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
    });
    socket.on('error', () => undefined);
    let buffer = '';
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const newlineIndex = buffer.indexOf('\n');
      if (newlineIndex === -1) {
        return;
      }
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        onLine(line, socket);
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(pipeName);
  });

  return {
    pipeName,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error !== undefined) {
            reject(error);
            return;
          }
          resolve();
        });
        for (const socket of sockets) {
          socket.destroy();
        }
      }),
  };
}
