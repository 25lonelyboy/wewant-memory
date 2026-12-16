import { describe, expect, it } from 'vitest';
import { newUuidV7, uuidV7Schema } from '../src/index';

describe('UUIDv7 契约', () => {
  it('接受新生成的 UUIDv7', () => {
    const id = newUuidV7();
    expect(uuidV7Schema.parse(id)).toBe(id);
  });

  it('生成唯一且版本/变体位正确的标识', () => {
    const ids = Array.from({ length: 50 }, () => newUuidV7());
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });

  it('拒绝格式非法或非 v7 的 UUID', () => {
    const invalid = [
      'not-a-uuid',
      '550e8400-e29b-41d4-a716-446655440000',
      '0196c8b0-4c1a-7e3b-cf2a-1b2c3d4e5f60',
      '0196c8b0-4c1a-7e3b-9f2a-1b2c3d4e5f6',
    ];
    for (const value of invalid) {
      expect(uuidV7Schema.safeParse(value).success).toBe(false);
    }
  });
});
