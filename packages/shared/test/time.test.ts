import { describe, expect, it } from 'vitest';
import { parseUtcIso, toUtcIso, utcIsoTimestampSchema } from '../src/index';

describe('UTC/ISO 8601 时间契约', () => {
  it('将 Date 序列化为带毫秒的 UTC ISO 8601', () => {
    expect(toUtcIso(new Date('2026-12-16T16:00:00+08:00'))).toBe('2026-12-16T08:00:00.000Z');
  });

  it('解析 UTC ISO 8601 为等价 Date', () => {
    const iso = '2026-12-16T08:00:00.123Z';
    expect(parseUtcIso(iso).toISOString()).toBe(iso);
  });

  it('接受不带毫秒的 UTC ISO 8601', () => {
    expect(utcIsoTimestampSchema.safeParse('2026-12-16T08:00:00Z').success).toBe(true);
  });

  it('拒绝非 UTC 偏移、无时区与非法日期输入', () => {
    const invalid = [
      '2026-12-16T08:00:00+08:00',
      '2026-12-16T08:00:00',
      '2026-12-16',
      'not-a-date',
    ];
    for (const value of invalid) {
      expect(utcIsoTimestampSchema.safeParse(value).success).toBe(false);
      expect(() => parseUtcIso(value)).toThrow();
    }
  });

  it('拒绝序列化无效 Date', () => {
    expect(() => toUtcIso(new Date('invalid'))).toThrow(RangeError);
  });
});
