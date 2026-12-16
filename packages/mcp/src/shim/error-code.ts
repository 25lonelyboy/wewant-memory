function readErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return null;
  }
  const code: unknown = error.code;
  return typeof code === 'string' && code.length > 0 ? code : null;
}

export function hasErrorCode(error: unknown, code: string): boolean {
  return readErrorCode(error) === code;
}

export function errorCodeOf(error: unknown, fallback: string): string {
  return readErrorCode(error) ?? fallback;
}
