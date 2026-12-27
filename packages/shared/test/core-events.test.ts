import { describe, expect, it } from 'vitest';
import { coreEventEnvelopeSchema } from '../src/index';

describe('core 事件信封契约', () => {
  it('接受带 seq、topic、可选 projectId/runId 与 JSON data 的事件', () => {
    const full = {
      seq: 1,
      topic: 'run.progress',
      projectId: 'project-1',
      runId: 'run-1',
      data: { phase: 'generate', completed: 2 },
    };
    expect(coreEventEnvelopeSchema.parse(full)).toEqual(full);

    const minimal = { seq: 42, topic: 'project.updated', data: null };
    expect(coreEventEnvelopeSchema.parse(minimal)).toEqual(minimal);
  });

  it('拒绝缺失字段、非正整数 seq、空标识与未知字段', () => {
    const base = { seq: 1, topic: 'run.progress', data: {} };
    const withoutTopic: Record<string, unknown> = { ...base };
    delete withoutTopic['topic'];
    const withoutData: Record<string, unknown> = { ...base };
    delete withoutData['data'];
    const invalid: unknown[] = [
      { ...base, seq: 0 },
      { ...base, seq: -1 },
      { ...base, seq: 1.5 },
      { ...base, seq: '1' },
      { ...base, topic: '' },
      { ...base, projectId: '' },
      { ...base, runId: '' },
      { ...base, projectId: null },
      { ...base, data: undefined },
      { ...base, extra: true },
      withoutTopic,
      withoutData,
      null,
    ];
    for (const value of invalid) {
      expect(coreEventEnvelopeSchema.safeParse(value).success).toBe(false);
    }
  });
});
