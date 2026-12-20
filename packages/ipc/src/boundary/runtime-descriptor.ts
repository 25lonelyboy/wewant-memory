import { z } from 'zod';

export const RUNTIME_DESCRIPTOR_FILE_NAME = 'runtime.json';

export const runtimeDescriptorSchema = z
  .object({
    pipeName: z.string().min(1),
    pid: z.number().int().positive(),
    token: z.string().min(1),
    protocolVersion: z.string().min(1),
  })
  .strict();

export type RuntimeDescriptor = z.infer<typeof runtimeDescriptorSchema>;
