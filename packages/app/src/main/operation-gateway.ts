import {
  APP_IPC_ERROR_CODES,
  CORE_OPERATIONS,
  appInvokeRequestSchema,
  appInvokeResponseSchema,
  createProblemDetails,
  type AppInvokeResponse,
  type CoreOperationDefinition,
  type CoreOperationOutcome,
  type JsonValue,
} from '@wewant-memory/shared';

export const UI_ALLOWED_CORE_OPERATIONS: readonly string[] = ['ping'];

export type CoreOperationForwarder = (
  operation: CoreOperationDefinition,
  params: JsonValue,
) => Promise<CoreOperationOutcome<unknown>>;

export interface AppOperationGatewayOptions {
  readonly getForwarder: () => CoreOperationForwarder | null;
  readonly allowedOperations?: readonly string[];
}

export type AppOperationGateway = (request: unknown) => Promise<AppInvokeResponse>;

function failure(
  status: number,
  code: string,
  title: string,
  detail: string,
  context: Record<string, JsonValue> = {},
): AppInvokeResponse {
  return {
    ok: false,
    error: createProblemDetails({ status, code, title, detail, context }),
  };
}

export function createAppOperationGateway(
  options: AppOperationGatewayOptions,
): AppOperationGateway {
  const allowed = new Set(options.allowedOperations ?? UI_ALLOWED_CORE_OPERATIONS);

  return async (request) => {
    const parsed = appInvokeRequestSchema.safeParse(request);
    if (!parsed.success) {
      return failure(
        400,
        APP_IPC_ERROR_CODES.invalidRequest,
        'Invalid app IPC request',
        'Request did not match the app invoke envelope',
      );
    }

    const { operation: name, params } = parsed.data;
    if (!allowed.has(name)) {
      return failure(
        403,
        APP_IPC_ERROR_CODES.operationNotAllowed,
        'Operation not allowed',
        `Operation is not allowed from the app UI: ${name}`,
        { operation: name },
      );
    }

    const operation = CORE_OPERATIONS.get(name);
    if (operation === undefined) {
      return failure(
        404,
        APP_IPC_ERROR_CODES.operationUnknown,
        'Unknown app operation',
        `Operation is not registered in the core operation contract: ${name}`,
        { operation: name },
      );
    }

    const forwarder = options.getForwarder();
    if (forwarder === null) {
      return failure(
        503,
        APP_IPC_ERROR_CODES.coreUnavailable,
        'Core is not available',
        'Core is not ready to accept app operations',
      );
    }

    let outcome: CoreOperationOutcome<unknown>;
    try {
      outcome = await forwarder(operation, params);
    } catch {
      return failure(
        500,
        APP_IPC_ERROR_CODES.internalError,
        'App operation failed',
        'The operation failed unexpectedly',
      );
    }

    const response = appInvokeResponseSchema.safeParse(outcome);
    if (!response.success) {
      return failure(
        500,
        APP_IPC_ERROR_CODES.internalError,
        'App operation failed',
        'Core returned an outcome that did not match the app envelope',
      );
    }
    return response.data;
  };
}
