import { describe, expect, it } from 'vitest';
import { runtimeDescriptorSchema } from '../src/index';

const validDescriptor = {
  pipeName: '\\\\.\\pipe\\wewant-memory',
  pid: 4321,
  token: 'install-token',
  protocolVersion: '1',
};

describe('runtime 描述契约', () => {
  it('接受合法 runtime 描述', () => {
    expect(runtimeDescriptorSchema.parse(validDescriptor)).toEqual(validDescriptor);
  });

  it('拒绝缺失字段、非法 pid、空值或未知字段', () => {
    const invalid = [
      { ...validDescriptor, pipeName: undefined },
      { ...validDescriptor, pipeName: '' },
      { ...validDescriptor, pid: 0 },
      { ...validDescriptor, pid: 1.5 },
      { ...validDescriptor, pid: '4321' },
      { ...validDescriptor, token: '' },
      {
        pipeName: validDescriptor.pipeName,
        pid: validDescriptor.pid,
        token: validDescriptor.token,
      },
      { ...validDescriptor, protocolVersion: '' },
      { ...validDescriptor, extra: true },
      null,
    ];
    for (const value of invalid) {
      expect(runtimeDescriptorSchema.safeParse(value).success).toBe(false);
    }
  });
});
