import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect } from 'vitest';
import { problemDetailsSchema, type ProblemDetails } from '@wewant-memory/shared';

export function parseToolText(result: CallToolResult): unknown {
  const textBlocks = result.content.filter((block) => block.type === 'text');
  expect(textBlocks).toHaveLength(1);
  const block = textBlocks[0];
  if (block === undefined) {
    throw new Error('Expected a single text content block');
  }
  return JSON.parse(block.text);
}

export function readProblem(result: CallToolResult): ProblemDetails {
  return problemDetailsSchema.parse(parseToolText(result));
}
