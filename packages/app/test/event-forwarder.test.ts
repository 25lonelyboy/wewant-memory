import { describe, expect, it } from 'vitest';
import type { CoreEventEnvelope } from '@wewant-memory/shared';
import { startEventForwarder } from '../src/main/event-forwarder';

interface ForwarderHarness {
  readonly sent: CoreEventEnvelope[];
  emit(event: CoreEventEnvelope): void;
  emitRaw(payload: unknown): void;
  listenerCount(): number;
  subscribeCount(): number;
  unsubscribeCount(): number;
  dispose(): void;
}

function createHarness(): ForwarderHarness {
  const listeners = new Set<(event: CoreEventEnvelope) => void>();
  const sent: CoreEventEnvelope[] = [];
  let subscribeCalls = 0;
  let unsubscribeCalls = 0;

  const forwarder = startEventForwarder({
    subscribe: (onEvent) => {
      subscribeCalls += 1;
      listeners.add(onEvent);
      return () => {
        unsubscribeCalls += 1;
        listeners.delete(onEvent);
      };
    },
    send: (event) => {
      sent.push(event);
    },
  });

  const dispatch = (event: unknown): void => {
    for (const listener of [...listeners]) {
      listener(event as CoreEventEnvelope);
    }
  };

  return {
    sent,
    emit: dispatch,
    emitRaw: dispatch,
    listenerCount: () => listeners.size,
    subscribeCount: () => subscribeCalls,
    unsubscribeCount: () => unsubscribeCalls,
    dispose: () => {
      forwarder.dispose();
    },
  };
}

describe('main 事件转发器（可注入订阅与发送回调）', () => {
  it('订阅一次并把 core 事件按到达顺序转发给发送回调', () => {
    const harness = createHarness();
    expect(harness.subscribeCount()).toBe(1);
    expect(harness.listenerCount()).toBe(1);

    const first: CoreEventEnvelope = {
      seq: 1,
      topic: 'run.progress',
      projectId: 'project-1',
      data: { phase: 'generate' },
    };
    const second: CoreEventEnvelope = {
      seq: 2,
      topic: 'project.updated',
      runId: 'run-1',
      data: { changed: true },
    };
    harness.emit(first);
    harness.emit(second);

    expect(harness.sent).toEqual([first, second]);
  });

  it('忽略不符合事件信封的载荷', () => {
    const harness = createHarness();
    harness.emitRaw({ seq: 0, topic: 'run.progress', data: {} });
    harness.emitRaw({ topic: 'run.progress', data: {} });
    harness.emitRaw(null);

    expect(harness.sent).toEqual([]);
  });

  it('dispose 退订并停止转发，重复 dispose 不重复退订', () => {
    const harness = createHarness();
    const event: CoreEventEnvelope = { seq: 1, topic: 'demo', data: {} };

    harness.dispose();
    expect(harness.unsubscribeCount()).toBe(1);
    expect(harness.listenerCount()).toBe(0);

    harness.emit(event);
    expect(harness.sent).toEqual([]);

    harness.dispose();
    expect(harness.unsubscribeCount()).toBe(1);
  });

  it('即使订阅源未移除监听，dispose 之后也不再把事件交给发送回调', () => {
    const captured: ((event: CoreEventEnvelope) => void)[] = [];
    const sent: CoreEventEnvelope[] = [];
    let unsubscribeCalls = 0;
    const forwarder = startEventForwarder({
      subscribe: (onEvent) => {
        captured.push(onEvent);
        return () => {
          unsubscribeCalls += 1;
        };
      },
      send: (event) => {
        sent.push(event);
      },
    });

    forwarder.dispose();
    expect(unsubscribeCalls).toBe(1);
    for (const listener of captured) {
      listener({ seq: 1, topic: 'demo', data: {} });
    }
    expect(sent).toEqual([]);
  });
});
