import { z } from 'zod';

export const utcIsoTimestampSchema = z.iso.datetime();

export type UtcIsoTimestamp = z.infer<typeof utcIsoTimestampSchema>;

export function toUtcIso(date: Date): UtcIsoTimestamp {
  return date.toISOString();
}

export function parseUtcIso(value: string): Date {
  return new Date(utcIsoTimestampSchema.parse(value));
}
