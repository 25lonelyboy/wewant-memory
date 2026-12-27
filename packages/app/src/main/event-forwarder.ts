import { coreEventEnvelopeSchema, type CoreEventEnvelope } from '@wewant-memory/shared';

export interface EventForwarderOptions {
  readonly subscribe: (onEvent: (event: CoreEventEnvelope) => void) => () => void;
  readonly send: (event: CoreEventEnvelope) => void;
}

export interface EventForwarder {
  dispose(): void;
}

export function startEventForwarder(options: EventForwarderOptions): EventForwarder {
  let disposed = false;

  const unsubscribe = options.subscribe((event) => {
    if (disposed) {
      return;
    }
    const parsed = coreEventEnvelopeSchema.safeParse(event);
    if (!parsed.success) {
      return;
    }
    options.send(parsed.data);
  });

  return {
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      try {
        unsubscribe();
      } catch {
        // 退订失败不应阻塞应用退出
      }
    },
  };
}
