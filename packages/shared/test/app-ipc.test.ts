import { describe, expect, it } from 'vitest';
import {
  APP_IPC_CHANNELS,
  APP_IPC_ERROR_CODES,
  appInvokeRequestSchema,
  appInvokeResponseSchema,
  coreProcessToMainMessageSchema,
  coreStatusSchema,
  mainToCoreProcessMessageSchema,
  type WewantMemoryBridge,
} from '../src/app-ipc';

describe('app IPC 通道与错误码', () => {
  it('登记状态、统一操作调用与事件转发通道', () => {
    expect(APP_IPC_CHANNELS).toEqual({
      coreStatus: 'core:status',
      invoke: 'core:invoke',
      event: 'core:event',
    });
  });

  it('登记应用层 ProblemDetails 错误码', () => {
    expect(APP_IPC_ERROR_CODES).toEqual({
      invalidRequest: 'app.invalid_request',
      operationNotAllowed: 'app.operation_not_allowed',
      operationUnknown: 'app.operation_unknown',
      coreUnavailable: 'app.core_unavailable',
      internalError: 'app.internal_error',
    });
  });
});

describe('appInvokeRequestSchema', () => {
  it('接受带操作名与 JSON params 的请求信封', () => {
    const request = { operation: 'ping', params: {} };
    expect(appInvokeRequestSchema.parse(request)).toEqual(request);
    expect(
      appInvokeRequestSchema.parse({ operation: 'demo', params: { items: [1, true] } }),
    ).toEqual({ operation: 'demo', params: { items: [1, true] } });
  });

  it('拒绝缺失操作名、空操作名、缺失 params、非 JSON params 与未知字段', () => {
    const withoutOperation: Record<string, unknown> = { params: {} };
    const withoutParams: Record<string, unknown> = { operation: 'ping' };
    const invalid: unknown[] = [
      withoutOperation,
      withoutParams,
      { operation: '', params: {} },
      { operation: '   ', params: {} },
      { operation: 1, params: {} },
      { operation: 'ping', params: undefined },
      { operation: 'ping', params: () => undefined },
      { operation: 'ping', params: { value: Number.NaN } },
      { operation: 'ping', params: {}, extra: true },
      null,
      [],
    ];
    for (const value of invalid) {
      expect(appInvokeRequestSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe('appInvokeResponseSchema', () => {
  it('接受成功结果与 ProblemDetails 失败信封', () => {
    expect(appInvokeResponseSchema.parse({ ok: true, result: { pid: 42 } })).toEqual({
      ok: true,
      result: { pid: 42 },
    });
    const failure = {
      ok: false,
      error: {
        type: 'about:blank',
        title: 'Operation not allowed',
        status: 403,
        detail: 'Operation is not allowed from the app UI: projects.list',
        code: 'app.operation_not_allowed',
        context: { operation: 'projects.list' },
      },
    };
    expect(appInvokeResponseSchema.parse(failure)).toEqual(failure);
  });

  it('拒绝混合、缺失字段、非 JSON 结果与非法 ProblemDetails', () => {
    const invalid: unknown[] = [
      { ok: true },
      { ok: false },
      { ok: true, result: {}, error: { title: 'x', status: 500, code: 'app.x' } },
      { ok: true, result: undefined },
      { ok: true, result: () => undefined },
      { ok: true, result: {}, extra: true },
      { ok: false, error: 'boom' },
      {
        ok: false,
        error: { title: 'Missing status', code: 'app.x' },
      },
      {
        ok: false,
        error: { title: 'Bad status', status: 200, code: 'app.x' },
      },
      { ok: 'yes', result: {} },
      null,
    ];
    for (const value of invalid) {
      expect(appInvokeResponseSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe('bridge 契约', () => {
  it('桥接类型暴露 getCoreStatus、invoke 与返回退订函数的 onEvent', () => {
    const unsubscribe = (): void => undefined;
    const bridge: WewantMemoryBridge = {
      getCoreStatus: () => Promise.resolve({ state: 'starting' }),
      invoke: (operation, params) => {
        expect(operation).toBe('ping');
        expect(params).toEqual({});
        return Promise.resolve({ ok: true, result: {} });
      },
      onEvent: (listener) => {
        listener({ seq: 1, topic: 'demo', data: {} });
        return unsubscribe;
      },
    };
    expect(Object.keys(bridge)).toEqual(['getCoreStatus', 'invoke', 'onEvent']);
    expect(bridge.onEvent(() => undefined)).toBe(unsubscribe);
  });
});

describe('coreStatusSchema', () => {
  it('accepts a ready core status carrying ping result fields', () => {
    expect(
      coreStatusSchema.parse({
        state: 'ready',
        pid: 1234,
        protocolVersion: '1',
        appVersion: '0.0.0',
        schemaVersion: '001_initial',
        operations: ['ping'],
      }),
    ).toEqual({
      state: 'ready',
      pid: 1234,
      protocolVersion: '1',
      appVersion: '0.0.0',
      schemaVersion: '001_initial',
      operations: ['ping'],
    });
  });

  it('rejects a ready status with unexpected or missing fields', () => {
    const ready = {
      state: 'ready',
      pid: 1234,
      protocolVersion: '1',
      appVersion: '0.0.0',
      schemaVersion: '001_initial',
      operations: ['ping'],
    };
    const withoutOperations: Record<string, unknown> = { ...ready };
    delete withoutOperations['operations'];
    expect(coreStatusSchema.safeParse({ ...ready, extra: true }).success).toBe(false);
    expect(coreStatusSchema.safeParse(withoutOperations).success).toBe(false);
  });

  it('requires a ProblemDetails payload for failed status', () => {
    expect(
      coreStatusSchema.safeParse({
        state: 'failed',
        error: {
          title: 'Core failed to start',
          status: 500,
          code: 'core.start_failed',
        },
      }).success,
    ).toBe(true);
    expect(coreStatusSchema.safeParse({ state: 'failed', error: 'boom' }).success).toBe(false);
  });
});

describe('core process messages', () => {
  it('accepts ready messages carrying a core ping result', () => {
    expect(
      coreProcessToMainMessageSchema.parse({
        type: 'ready',
        status: {
          pid: 42,
          protocolVersion: '1',
          appVersion: '0.0.0',
          schemaVersion: '001_initial',
          operations: ['ping'],
        },
      }),
    ).toMatchObject({ type: 'ready' });
    expect(coreProcessToMainMessageSchema.safeParse({ type: 'ready', pid: 42 }).success).toBe(
      false,
    );
  });

  it('accepts only stop messages from main', () => {
    expect(mainToCoreProcessMessageSchema.parse({ type: 'stop' })).toEqual({ type: 'stop' });
    expect(mainToCoreProcessMessageSchema.safeParse({ type: 'reboot' }).success).toBe(false);
  });
});
