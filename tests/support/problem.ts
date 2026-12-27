import { expect } from 'vitest';
import { problemDetailsSchema, type CoreOperationOutcome } from '@wewant-memory/shared';

export function expectProblemOutcome(
  outcome: CoreOperationOutcome<unknown>,
  expected: { code: string; status: number; context?: Record<string, unknown> },
): void {
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(problemDetailsSchema.parse(outcome.error)).toMatchObject(expected);
  }
}
