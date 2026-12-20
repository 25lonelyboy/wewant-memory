import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  APP_VERSION,
  CORE_IPC_DEFAULT_RESPONSE_MAX_BYTES,
  CORE_IPC_DEFAULT_TIMEOUT_MS,
  CORE_IPC_GLOBAL_RESPONSE_MAX_BYTES,
  CORE_IPC_REQUEST_MAX_BYTES,
  CORE_OPERATIONS,
  CORE_PROTOCOL_VERSION,
  corePingParamsSchema,
  corePingResultSchema,
  createCoreOperationRegistry,
  defineCoreOperation,
  pingOperation,
  type CoreOperationDefinitionInput,
} from '../src/index';

function echoInput(): CoreOperationDefinitionInput {
  return {
    name: 'test.echo',
    kind: 'read',
    capabilities: ['test.echo'],
    input: z.object({ text: z.string() }),
    output: z.object({ text: z.string() }),
  };
}

describe('core 操作契约', () => {
  it('暴露协议版本与应用版本单一来源常量', () => {
    expect(CORE_PROTOCOL_VERSION).toBe('1');
    expect(APP_VERSION).toBe('0.0.0');
  });

  it('暴露默认超时与大小上限常量', () => {
    expect(CORE_IPC_DEFAULT_TIMEOUT_MS).toBe(3_000);
    expect(CORE_IPC_REQUEST_MAX_BYTES).toBe(64 * 1024);
    expect(CORE_IPC_DEFAULT_RESPONSE_MAX_BYTES).toBe(64 * 1024);
    expect(CORE_IPC_GLOBAL_RESPONSE_MAX_BYTES).toBe(16 * 1024 * 1024);
  });

  it('defineCoreOperation 补全默认超时与响应上限，并保留显式声明', () => {
    const withDefaults = defineCoreOperation(echoInput());
    expect(withDefaults).toMatchObject({
      name: 'test.echo',
      kind: 'read',
      capabilities: ['test.echo'],
      timeoutMs: CORE_IPC_DEFAULT_TIMEOUT_MS,
      maxResponseBytes: CORE_IPC_DEFAULT_RESPONSE_MAX_BYTES,
    });
    expect(withDefaults.input).toBeInstanceOf(z.ZodType);
    expect(withDefaults.output).toBeInstanceOf(z.ZodType);

    const overridden = defineCoreOperation({
      ...echoInput(),
      timeoutMs: 500,
      maxResponseBytes: 256 * 1024,
    });
    expect(overridden.timeoutMs).toBe(500);
    expect(overridden.maxResponseBytes).toBe(256 * 1024);
  });

  it('defineCoreOperation 拒绝非法定义', () => {
    const invalidInputs: unknown[] = [
      { ...echoInput(), name: '' },
      { ...echoInput(), name: '   ' },
      { ...echoInput(), kind: 'delete' },
      { ...echoInput(), capabilities: [] },
      { ...echoInput(), capabilities: [''] },
      { ...echoInput(), capabilities: 'test.echo' },
      { ...echoInput(), input: {} },
      { ...echoInput(), output: null },
      { ...echoInput(), timeoutMs: 0 },
      { ...echoInput(), timeoutMs: -1 },
      { ...echoInput(), timeoutMs: 1.5 },
      { ...echoInput(), maxResponseBytes: 0 },
      { ...echoInput(), maxResponseBytes: 1.5 },
      {
        ...echoInput(),
        maxResponseBytes: CORE_IPC_GLOBAL_RESPONSE_MAX_BYTES + 1,
      },
    ];
    for (const input of invalidInputs) {
      expect(() => defineCoreOperation(input as CoreOperationDefinitionInput)).toThrow();
    }
  });

  it('registry 按名称查找操作并拒绝重复名称', () => {
    const first = defineCoreOperation(echoInput());
    const second = defineCoreOperation({ ...echoInput(), name: 'test.other' });
    const registry = createCoreOperationRegistry([first, second]);

    expect(registry.get('test.echo')).toEqual(first);
    expect(registry.get('test.other')).toEqual(second);
    expect(registry.get('missing')).toBeUndefined();
    expect([...registry.keys()]).toEqual(['test.echo', 'test.other']);

    expect(() => createCoreOperationRegistry([first, defineCoreOperation(echoInput())])).toThrow(
      /duplicate/i,
    );
  });

  it('初始登记 ping 契约（read、默认空入参、状态结果形状）', () => {
    expect([...CORE_OPERATIONS.keys()]).toEqual(['ping']);
    expect(CORE_OPERATIONS.get('ping')).toEqual(pingOperation);
    expect(pingOperation).toMatchObject({
      name: 'ping',
      kind: 'read',
      capabilities: ['core.status'],
      timeoutMs: CORE_IPC_DEFAULT_TIMEOUT_MS,
      maxResponseBytes: CORE_IPC_DEFAULT_RESPONSE_MAX_BYTES,
    });
    expect(pingOperation.input).toBe(corePingParamsSchema);
    expect(pingOperation.output).toBe(corePingResultSchema);
  });

  it('ping 入参只接受空对象', () => {
    expect(corePingParamsSchema.parse({})).toEqual({});
    expect(corePingParamsSchema.safeParse(undefined).success).toBe(false);
    expect(corePingParamsSchema.safeParse({ extra: true }).success).toBe(false);
  });

  it('ping 结果包含协议、应用、schema 版本与操作清单', () => {
    const result = {
      pid: 1234,
      protocolVersion: CORE_PROTOCOL_VERSION,
      appVersion: APP_VERSION,
      schemaVersion: '001_initial',
      operations: ['ping'],
    };
    expect(corePingResultSchema.parse(result)).toEqual(result);

    const missingAppVersion: Record<string, unknown> = { ...result };
    delete missingAppVersion['appVersion'];
    const missingOperations: Record<string, unknown> = { ...result };
    delete missingOperations['operations'];
    const invalid = [
      { ...result, pid: 0 },
      { ...result, protocolVersion: '' },
      { ...result, appVersion: '' },
      { ...result, schemaVersion: '' },
      { ...result, operations: [''] },
      { ...result, operations: 'ping' },
      { ...result, extra: true },
      missingAppVersion,
      missingOperations,
    ];
    for (const value of invalid) {
      expect(corePingResultSchema.safeParse(value).success).toBe(false);
    }
  });
});
