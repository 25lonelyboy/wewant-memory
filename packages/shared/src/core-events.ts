import { z } from 'zod';

export const coreEventEnvelopeSchema = z
  .object({
    seq: z.number().int().positive(),
    topic: z.string().min(1),
    projectId: z.string().min(1).optional(),
    runId: z.string().min(1).optional(),
    data: z.json(),
  })
  .strict();
export type CoreEventEnvelope = z.infer<typeof coreEventEnvelopeSchema>;
