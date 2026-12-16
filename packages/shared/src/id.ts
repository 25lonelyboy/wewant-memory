import { v7 } from 'uuid';
import { z } from 'zod';

export const uuidV7Schema = z.uuid({ version: 'v7' });

export type UuidV7 = z.infer<typeof uuidV7Schema>;

export function newUuidV7(): UuidV7 {
  return uuidV7Schema.parse(v7());
}
