import { describe, expect, it } from 'vitest';
import { utcIsoTimestampSchema } from '../src/index';
import { createLogger } from '../src/logging';

function captureDestination() {
  const lines: string[] = [];
  return {
    lines,
    destination: {
      write(line: string) {
        lines.push(line);
      },
    },
  };
}

describe('pino 脱敏日志', () => {
  it('输出本地 JSON 并使用 UTC ISO 8601 时间戳', () => {
    const { lines, destination } = captureDestination();
    const logger = createLogger({ destination });

    logger.info({ event: 'core.started' }, 'core ready');

    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0] ?? '') as Record<string, unknown>;
    expect(record['msg']).toBe('core ready');
    expect(record['event']).toBe('core.started');
    expect(utcIsoTimestampSchema.safeParse(record['time']).success).toBe(true);
  });

  it('默认脱敏密钥与知识正文（大小写、嵌套深度、数组与子日志绑定）且不泄漏原始值', () => {
    const { lines, destination } = captureDestination();
    const logger = createLogger({ destination });
    const child = logger.child({
      apiKey: 'child-api-key',
      knowledge: { content: '子日志知识正文' },
    });

    child.info(
      {
        content: '根级知识正文',
        auth: { token: 'tok-secret', password: 'pw-secret' },
        headers: { authorization: 'Bearer header-secret', 'X-Api-Key': 'header-x-api-key' },
        API_KEY: 'upper-underscore-key',
        access_token: 'snake-token',
        knowledge: { content: '嵌套知识正文', body: '嵌套请求正文' },
        nested: { deeper: { level: { content: '深层知识正文', text: '深层纯文本' } } },
        items: [{ content: '数组知识正文', apiKey: 'array-api-key', label: 'kept-label' }],
        context: 'kept-context',
        projectId: 'p1',
      },
      'request finished',
    );

    const output = lines.join('');
    const leaked = [
      'child-api-key',
      '子日志知识正文',
      '根级知识正文',
      'tok-secret',
      'pw-secret',
      'Bearer header-secret',
      'header-x-api-key',
      'upper-underscore-key',
      'snake-token',
      '嵌套知识正文',
      '嵌套请求正文',
      '深层知识正文',
      '深层纯文本',
      '数组知识正文',
      'array-api-key',
    ];
    for (const value of leaked) {
      expect(output).not.toContain(value);
    }
    expect(output).toContain('[REDACTED]');

    const record = JSON.parse(lines[0] ?? '') as Record<string, unknown>;
    expect(record).toMatchObject({
      projectId: 'p1',
      context: 'kept-context',
      apiKey: '[REDACTED]',
      content: '[REDACTED]',
      auth: { token: '[REDACTED]', password: '[REDACTED]' },
      headers: { authorization: '[REDACTED]', 'X-Api-Key': '[REDACTED]' },
      API_KEY: '[REDACTED]',
      access_token: '[REDACTED]',
      knowledge: { content: '[REDACTED]', body: '[REDACTED]' },
      nested: {
        deeper: { level: { content: '[REDACTED]', text: '[REDACTED]' } },
      },
      items: [{ content: '[REDACTED]', apiKey: '[REDACTED]', label: 'kept-label' }],
    });
  });
});
