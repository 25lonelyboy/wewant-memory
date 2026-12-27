import { describe, expect, it } from 'vitest';
import { createProblemDetails } from '@wewant-memory/shared';
import {
  CORE_IPC_EVENTS_SUBSCRIBE_METHOD,
  IPC_ERROR_CODES,
  ipcEventFrameSchema,
  ipcEventSubscribeParamsSchema,
  ipcEventSubscribeResultSchema,
  ipcRequestFrameSchema,
  ipcResponseSchema,
} from '../src/index';

describe('ipc 一元帧契约', () => {
  it('请求帧要求 protocolVersion、token、method、requestId 与 JSON params', () => {
    const frame = {
      protocolVersion: '1',
      token: 'install-token',
      method: 'ping',
      requestId: 'req-1',
      params: {},
    };
    expect(ipcRequestFrameSchema.parse(frame)).toEqual(frame);

    const withoutParams: Record<string, unknown> = { ...frame };
    delete withoutParams['params'];
    const invalid: unknown[] = [
      { ...frame, protocolVersion: '' },
      { ...frame, token: '' },
      { ...frame, method: '' },
      { ...frame, requestId: '' },
      withoutParams,
      { ...frame, params: undefined },
      { ...frame, extra: true },
    ];
    for (const value of invalid) {
      expect(ipcRequestFrameSchema.safeParse(value).success).toBe(false);
    }
  });

  it('响应帧区分成功结果与 ProblemDetails 错误', () => {
    expect(ipcResponseSchema.parse({ ok: true, result: { text: 'ok' } })).toEqual({
      ok: true,
      result: { text: 'ok' },
    });
    const problem = createProblemDetails({
      status: 404,
      code: 'ipc.method_not_found',
      title: 'Unknown core IPC method',
    });
    expect(ipcResponseSchema.parse({ ok: false, error: problem })).toEqual({
      ok: false,
      error: problem,
    });

    const invalid: unknown[] = [
      { ok: true },
      { ok: true, result: { text: 'ok' }, extra: true },
      { ok: false },
      { ok: false, error: { status: 500 } },
      { ok: false, error: problem, extra: true },
    ];
    for (const value of invalid) {
      expect(ipcResponseSchema.safeParse(value).success).toBe(false);
    }
  });

  it('错误码包含内部错误与响应过大', () => {
    expect(IPC_ERROR_CODES.internalError).toBe('ipc.internal_error');
    expect(IPC_ERROR_CODES.responseTooLarge).toBe('ipc.response_too_large');
    expect(IPC_ERROR_CODES.invalidResponse).toBe('ipc.invalid_response');
    expect(IPC_ERROR_CODES.coreNotRunning).toBe('core.not_running');
    expect(IPC_ERROR_CODES.coreTimeout).toBe('core.timeout');
  });
});

describe('ipc 事件订阅帧契约', () => {
  it('保留方法名为 events.subscribe，订阅参数接受可省略的 topics 过滤', () => {
    expect(CORE_IPC_EVENTS_SUBSCRIBE_METHOD).toBe('events.subscribe');
    expect(ipcEventSubscribeParamsSchema.parse({})).toEqual({});
    expect(ipcEventSubscribeParamsSchema.parse({ topics: ['run.progress'] })).toEqual({
      topics: ['run.progress'],
    });

    const invalid: unknown[] = [
      null,
      [],
      { topics: 'run.progress' },
      { topics: [] },
      { topics: [''] },
      { topics: [1] },
      { extra: true },
    ];
    for (const value of invalid) {
      expect(ipcEventSubscribeParamsSchema.safeParse(value).success).toBe(false);
    }
  });

  it('订阅确认结果只接受 subscribed: true', () => {
    expect(ipcEventSubscribeResultSchema.parse({ subscribed: true })).toEqual({
      subscribed: true,
    });
    const invalid: unknown[] = [
      null,
      {},
      { subscribed: false },
      { subscribed: true, topics: [] },
      { subscribed: 'true' },
    ];
    for (const value of invalid) {
      expect(ipcEventSubscribeResultSchema.safeParse(value).success).toBe(false);
    }
  });

  it('事件行带 type: event 与共享事件信封字段', () => {
    const event = {
      type: 'event',
      seq: 1,
      topic: 'run.progress',
      projectId: 'project-1',
      runId: 'run-1',
      data: { phase: 'generate' },
    };
    expect(ipcEventFrameSchema.parse(event)).toEqual(event);
    const minimal = { type: 'event', seq: 2, topic: 'project.updated', data: [] };
    expect(ipcEventFrameSchema.parse(minimal)).toEqual(minimal);

    const withoutType: Record<string, unknown> = { ...event };
    delete withoutType['type'];
    const invalid: unknown[] = [
      withoutType,
      { ...event, type: 'response' },
      { ...event, seq: 0 },
      { ...event, topic: '' },
      { ...event, projectId: '' },
      { ...event, runId: '' },
      { ...event, data: undefined },
      { ...event, extra: true },
      null,
    ];
    for (const value of invalid) {
      expect(ipcEventFrameSchema.safeParse(value).success).toBe(false);
    }
  });
});
