import { describe, expect, it } from 'vitest';
import {
  createProblemDetails,
  parseProblemDetails,
  problemDetailsSchema,
  serializeProblemDetails,
} from '../src/index';

describe('ProblemDetails 契约', () => {
  it('补全默认 type/context 并保留扩展字段', () => {
    const details = createProblemDetails({
      status: 404,
      code: 'project.not_found',
      title: 'Project not found',
      detail: '项目不存在',
      context: { projectId: 'p1' },
    });
    expect(details).toEqual({
      type: 'about:blank',
      title: 'Project not found',
      status: 404,
      detail: '项目不存在',
      code: 'project.not_found',
      context: { projectId: 'p1' },
    });
  });

  it('拒绝缺少 code、非法 status 或非 JSON context', () => {
    const base = { status: 500, title: 'Internal error', code: 'internal' };
    const invalid = [
      { ...base, code: '' },
      { status: 500, title: 'Internal error' },
      { ...base, status: 200 },
      { ...base, status: 500.5 },
      { ...base, context: { createdAt: new Date() } },
      { ...base, context: [] },
    ];
    for (const value of invalid) {
      expect(problemDetailsSchema.safeParse(value).success).toBe(false);
    }
  });

  it('稳定序列化：键顺序确定、可往返解析', () => {
    const first = createProblemDetails({
      status: 422,
      title: 'Invalid knowledge card',
      code: 'knowledge.invalid',
      context: { b: 2, a: { y: true, x: [2, 1] } },
    });
    const second = createProblemDetails({
      status: 422,
      title: 'Invalid knowledge card',
      code: 'knowledge.invalid',
      context: { a: { x: [2, 1], y: true }, b: 2 },
    });

    const serialized = serializeProblemDetails(first);
    expect(serializeProblemDetails(second)).toBe(serialized);
    expect(serialized).toBe(
      '{"type":"about:blank","title":"Invalid knowledge card","status":422,"code":"knowledge.invalid","context":{"a":{"x":[2,1],"y":true},"b":2}}',
    );
    expect(parseProblemDetails(serialized)).toEqual(first);
    expect(parseProblemDetails(serializeProblemDetails(parseProblemDetails(serialized)))).toEqual(
      first,
    );
  });

  it('拒绝非法序列化输入', () => {
    expect(() => parseProblemDetails('not-json')).toThrow(SyntaxError);
    expect(() => parseProblemDetails('{"status":500}')).toThrow();
  });
});
