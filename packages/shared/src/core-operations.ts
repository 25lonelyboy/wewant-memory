import { z } from 'zod';
import type { ProblemDetails } from './problem-details';

export const CORE_IPC_DEFAULT_TIMEOUT_MS = 3_000;
export const CORE_IPC_REQUEST_MAX_BYTES = 64 * 1024;
export const CORE_IPC_DEFAULT_RESPONSE_MAX_BYTES = 64 * 1024;
export const CORE_IPC_GLOBAL_RESPONSE_MAX_BYTES = 16 * 1024 * 1024;

export type CoreOperationKind = 'read' | 'write';

export type CoreOperationOutcome<T> =
  { ok: true; result: T } | { ok: false; error: ProblemDetails };

export interface CoreOperationDefinition<
  Input extends z.ZodType = z.ZodType,
  Output extends z.ZodType = z.ZodType,
> {
  readonly name: string;
  readonly kind: CoreOperationKind;
  readonly capabilities: readonly string[];
  readonly input: Input;
  readonly output: Output;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
}

export interface CoreOperationDefinitionInput<
  Input extends z.ZodType = z.ZodType,
  Output extends z.ZodType = z.ZodType,
> {
  readonly name: string;
  readonly kind: CoreOperationKind;
  readonly capabilities: readonly string[];
  readonly input: Input;
  readonly output: Output;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

export type CoreOperationRegistry = ReadonlyMap<string, CoreOperationDefinition>;

const CORE_OPERATION_KINDS: readonly CoreOperationKind[] = ['read', 'write'];

function isZodSchema(value: unknown): value is z.ZodType {
  return value instanceof z.ZodType;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isValidName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidCapabilities(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((capability: unknown) => isValidName(capability))
  );
}

export function defineCoreOperation<Input extends z.ZodType, Output extends z.ZodType>(
  input: CoreOperationDefinitionInput<Input, Output>,
): CoreOperationDefinition<Input, Output> {
  if (!isValidName(input.name) || input.name !== input.name.trim()) {
    throw new Error('Core operation name must be a non-empty trimmed string');
  }
  if (!CORE_OPERATION_KINDS.includes(input.kind)) {
    throw new Error(`Core operation ${input.name} has an invalid kind`);
  }
  if (!isValidCapabilities(input.capabilities)) {
    throw new Error(`Core operation ${input.name} must declare non-empty capability tags`);
  }
  if (!isZodSchema(input.input) || !isZodSchema(input.output)) {
    throw new Error(`Core operation ${input.name} must declare zod input and output schemas`);
  }
  const timeoutMs = input.timeoutMs ?? CORE_IPC_DEFAULT_TIMEOUT_MS;
  if (!isPositiveInteger(timeoutMs)) {
    throw new Error(`Core operation ${input.name} timeoutMs must be a positive integer`);
  }
  const maxResponseBytes = input.maxResponseBytes ?? CORE_IPC_DEFAULT_RESPONSE_MAX_BYTES;
  if (!isPositiveInteger(maxResponseBytes)) {
    throw new Error(`Core operation ${input.name} maxResponseBytes must be a positive integer`);
  }
  if (maxResponseBytes > CORE_IPC_GLOBAL_RESPONSE_MAX_BYTES) {
    throw new Error(
      `Core operation ${input.name} maxResponseBytes exceeds global limit ${String(CORE_IPC_GLOBAL_RESPONSE_MAX_BYTES)}`,
    );
  }
  return {
    name: input.name,
    kind: input.kind,
    capabilities: [...input.capabilities],
    input: input.input,
    output: input.output,
    timeoutMs,
    maxResponseBytes,
  };
}

export function createCoreOperationRegistry(
  definitions: readonly CoreOperationDefinitionInput[],
): CoreOperationRegistry {
  const registry = new Map<string, CoreOperationDefinition>();
  for (const definition of definitions) {
    const normalized = defineCoreOperation(definition);
    if (registry.has(normalized.name)) {
      throw new Error(`Duplicate core operation name: ${normalized.name}`);
    }
    registry.set(normalized.name, normalized);
  }
  return registry;
}

export const corePingParamsSchema = z.object({}).strict();
export type CorePingParams = z.infer<typeof corePingParamsSchema>;

export const corePingResultSchema = z
  .object({
    pid: z.number().int().positive(),
    protocolVersion: z.string().min(1),
    appVersion: z.string().min(1),
    schemaVersion: z.string().min(1),
    operations: z.array(z.string().min(1)),
  })
  .strict();
export type CorePingResult = z.infer<typeof corePingResultSchema>;

export const pingOperation = defineCoreOperation({
  name: 'ping',
  kind: 'read',
  capabilities: ['core.status'],
  input: corePingParamsSchema,
  output: corePingResultSchema,
});

export const CORE_OPERATIONS: CoreOperationRegistry = createCoreOperationRegistry([pingOperation]);
