import { newUuidV7 } from '@wewant-memory/shared';

export function createPipeName(): string {
  return `\\\\.\\pipe\\wewant-memory-${newUuidV7()}`;
}
