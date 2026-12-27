export function errorCodeOf(error: unknown, fallback: string): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return fallback;
  }
  const code: unknown = error.code;
  return typeof code === 'string' && code.length > 0 ? code : fallback;
}
