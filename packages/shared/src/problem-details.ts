import { z } from 'zod';

const jsonValueSchema = z.json();

export type JsonValue = z.infer<typeof jsonValueSchema>;

export const problemDetailsSchema = z.object({
  type: z.string().min(1).default('about:blank'),
  title: z.string().min(1),
  status: z.number().int().min(400).max(599),
  detail: z.string().optional(),
  instance: z.string().optional(),
  code: z.string().min(1),
  context: z.record(z.string(), jsonValueSchema).default({}),
});

export type ProblemDetails = z.infer<typeof problemDetailsSchema>;
export type ProblemDetailsInput = z.input<typeof problemDetailsSchema>;

export function createProblemDetails(input: ProblemDetailsInput): ProblemDetails {
  return problemDetailsSchema.parse(input);
}

function canonicalizeJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJson);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, JsonValue> = {};
    const entries = Object.entries(value).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    for (const [key, entry] of entries) {
      sorted[key] = canonicalizeJson(entry);
    }
    return sorted;
  }
  return value;
}

export function serializeProblemDetails(details: ProblemDetails): string {
  const parsed = problemDetailsSchema.parse(details);
  const ordered: Record<string, unknown> = {
    type: parsed.type,
    title: parsed.title,
    status: parsed.status,
  };
  if (parsed.detail !== undefined) {
    ordered['detail'] = parsed.detail;
  }
  if (parsed.instance !== undefined) {
    ordered['instance'] = parsed.instance;
  }
  ordered['code'] = parsed.code;
  ordered['context'] = canonicalizeJson(parsed.context);
  return JSON.stringify(ordered);
}

export function parseProblemDetails(serialized: string): ProblemDetails {
  return problemDetailsSchema.parse(JSON.parse(serialized));
}
