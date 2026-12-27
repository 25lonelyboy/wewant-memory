import {
  coreEventEnvelopeSchema,
  type CoreEventEnvelope,
  type JsonValue,
} from '@wewant-memory/shared';

export interface CoreEventInput {
  readonly topic: string;
  readonly projectId?: string;
  readonly runId?: string;
  readonly data: JsonValue;
}

export interface CoreEventHub {
  publish(event: CoreEventInput): CoreEventEnvelope;
  subscribe(listener: (event: CoreEventEnvelope) => void): () => void;
}

export function createCoreEventHub(): CoreEventHub {
  let seq = 0;
  const listeners = new Set<(event: CoreEventEnvelope) => void>();

  return {
    publish(input) {
      seq += 1;
      const event = coreEventEnvelopeSchema.parse({
        seq,
        topic: input.topic,
        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
        ...(input.runId === undefined ? {} : { runId: input.runId }),
        data: input.data,
      });
      for (const listener of [...listeners]) {
        listener(event);
      }
      return event;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
