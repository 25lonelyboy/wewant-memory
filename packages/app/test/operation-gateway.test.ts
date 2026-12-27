import { describe, expect, it } from 'vitest';
import {
  APP_IPC_ERROR_CODES,
  CORE_PROTOCOL_VERSION,
  createProblemDetails,
  pingOperation,
  type CoreOperationDefinition,
  type CoreOperationOutcome,
  type JsonValue,
} from '@wewant-memory/shared';
import {
  UI_ALLOWED_CORE_OPERATIONS,
  createAppOperationGateway,
  type CoreOperationForwarder,
} from '../src/main/operation-gateway';

interface ForwardCall {
  readonly operation: CoreOperationDefinition;
  readonly params: JsonValue;
}

const pingResult = {
  pid: 4321,
  protocolVersion: CORE_PROTOCOL_VERSION,
  appVersion: '0.0.0',
  schemaVersion: '001_initial',
  operations: ['ping'],
};

function createGateway(
  options: {
    readonly outcome?: CoreOperationOutcome<unknown>;
    readonly throwError?: Error;
    readonly allow?: readonly string[];
    readonly forwarder?: boolean;
  } = {},
) {
  const calls: ForwardCall[] = [];
  const forwarder: CoreOperationForwarder = (operation, params) => {
    calls.push({ operation, params });
    if (options.throwError !== undefined) {
      return Promise.reject(options.throwError);
    }
    return Promise.resolve(options.outcome ?? { ok: true, result: pingResult });
  };
  const handle = createAppOperationGateway({
    getForwarder: () => (options.forwarder === false ? null : forwarder),
    ...(options.allow === undefined ? {} : { allowedOperations: options.allow }),
  });
  return { handle, calls };
}

describe('main 应用操作网关', () => {
  it('UI 允许清单初始仅包含 ping', () => {
    expect(UI_ALLOWED_CORE_OPERATIONS).toEqual(['ping']);
  });

  it('校验请求信封并按允许清单把 ping 转发到 core，返回成功结果', async () => {
    const { handle, calls } = createGateway();

    await expect(handle({ operation: 'ping', params: {} })).resolves.toEqual({
      ok: true,
      result: pingResult,
    });
    expect(calls).toEqual([{ operation: pingOperation, params: {} }]);
  });

  it('拒绝不符合请求信封的输入，返回应用层 ProblemDetails 且不转发', async () => {
    const { handle, calls } = createGateway();
    const invalidInputs: unknown[] = [
      { operation: '', params: {} },
      { operation: 'ping' },
      { params: {} },
      { operation: 'ping', params: {}, extra: true },
      { operation: 42, params: {} },
      'ping',
      null,
    ];
    for (const input of invalidInputs) {
      await expect(handle(input)).resolves.toMatchObject({
        ok: false,
        error: {
          status: 400,
          code: APP_IPC_ERROR_CODES.invalidRequest,
        },
      });
    }
    expect(calls).toEqual([]);
  });

  it('拒绝未允许的操作并返回应用层 ProblemDetails，不转发到 core', async () => {
    const { handle, calls } = createGateway();

    const outcome = await handle({ operation: 'projects.list', params: {} });
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        status: 403,
        code: APP_IPC_ERROR_CODES.operationNotAllowed,
        context: { operation: 'projects.list' },
      },
    });
    expect(calls).toEqual([]);
  });

  it('允许清单中的操作若未在 core 操作契约登记，返回未知操作 ProblemDetails', async () => {
    const { handle, calls } = createGateway({
      allow: ['ping', 'missing.operation'],
    });

    const outcome = await handle({ operation: 'missing.operation', params: {} });
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        status: 404,
        code: APP_IPC_ERROR_CODES.operationUnknown,
        context: { operation: 'missing.operation' },
      },
    });
    expect(calls).toEqual([]);
  });

  it('core 客户端未就绪时返回应用层不可用 ProblemDetails', async () => {
    const { handle } = createGateway({ forwarder: false });

    await expect(handle({ operation: 'ping', params: {} })).resolves.toMatchObject({
      ok: false,
      error: {
        status: 503,
        code: APP_IPC_ERROR_CODES.coreUnavailable,
      },
    });
  });

  it('透传 core 返回的 ProblemDetails 结果', async () => {
    const problem = createProblemDetails({
      status: 504,
      code: 'core.timeout',
      title: 'Core IPC request timed out',
      context: { timeoutMs: 3000 },
    });
    const { handle } = createGateway({ outcome: { ok: false, error: problem } });

    await expect(handle({ operation: 'ping', params: {} })).resolves.toEqual({
      ok: false,
      error: problem,
    });
  });

  it('转发异常收敛为脱敏的内部错误 ProblemDetails', async () => {
    const { handle } = createGateway({ throwError: new Error('secret stack detail') });

    const outcome = await handle({ operation: 'ping', params: {} });
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        status: 500,
        code: APP_IPC_ERROR_CODES.internalError,
      },
    });
    if (!outcome.ok) {
      expect(outcome.error.detail ?? '').not.toContain('secret stack detail');
      expect(outcome.error.context).toEqual({});
    }
  });
});
