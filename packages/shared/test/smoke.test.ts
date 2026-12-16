import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME } from '../src/index';

describe('@wewant-memory/shared', () => {
  it('exposes its package name', () => {
    expect(PACKAGE_NAME).toBe('@wewant-memory/shared');
  });
});
