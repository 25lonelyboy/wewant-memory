export const IPC_ERROR_CODES = {
  invalidRequest: 'ipc.invalid_request',
  tokenMissing: 'ipc.token_missing',
  tokenInvalid: 'ipc.token_invalid',
  protocolVersionMismatch: 'ipc.protocol_version_mismatch',
  methodNotFound: 'ipc.method_not_found',
  invalidResponse: 'ipc.invalid_response',
  responseTooLarge: 'ipc.response_too_large',
  internalError: 'ipc.internal_error',
  coreNotRunning: 'core.not_running',
  coreTimeout: 'core.timeout',
} as const;
