import {
  APP_VERSION,
  CORE_PROTOCOL_VERSION,
  pingOperation,
  type CoreOperationDefinition,
  type CoreOperationOutcome,
} from '@wewant-memory/shared';

export interface CoreOperationContext {
  readonly requestId: string;
  readonly method: string;
}

export type CoreOperationHandler<TInput, TOutput> = (
  params: TInput,
  context: CoreOperationContext,
) => CoreOperationOutcome<TOutput> | Promise<CoreOperationOutcome<TOutput>>;

export interface CoreOperationRegistration {
  readonly operation: CoreOperationDefinition;
  readonly handler: (
    params: unknown,
    context: CoreOperationContext,
  ) => CoreOperationOutcome<unknown> | Promise<CoreOperationOutcome<unknown>>;
}

export type CoreOperationTable = readonly CoreOperationRegistration[];

type SchemaOutput<Schema> = Schema extends { parse(value: unknown): infer Output } ? Output : never;

export function createCoreOperationRegistration<
  InputSchema extends CoreOperationDefinition['input'],
  OutputSchema extends CoreOperationDefinition['output'],
>(
  operation: CoreOperationDefinition<InputSchema, OutputSchema>,
  handler: CoreOperationHandler<SchemaOutput<InputSchema>, SchemaOutput<OutputSchema>>,
): CoreOperationRegistration {
  return {
    operation,
    handler: (params, context) => handler(params as SchemaOutput<InputSchema>, context),
  };
}

export function createCoreOperationTable(options: {
  readonly pid: number;
  readonly schemaVersion: string;
}): CoreOperationTable {
  const registrations: CoreOperationRegistration[] = [];
  registrations.push(
    createCoreOperationRegistration(pingOperation, () => ({
      ok: true,
      result: {
        pid: options.pid,
        protocolVersion: CORE_PROTOCOL_VERSION,
        appVersion: APP_VERSION,
        schemaVersion: options.schemaVersion,
        operations: registrations.map((entry) => entry.operation.name),
      },
    })),
  );
  return registrations;
}
