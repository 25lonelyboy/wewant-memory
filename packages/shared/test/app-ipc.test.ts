import { describe, expect, it } from 'vitest';
import {
  coreProcessToMainMessageSchema,
  coreStatusSchema,
  mainToCoreProcessMessageSchema,
} from '../src/app-ipc';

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
