// Negative controls for the schema checker. Never part of the contract barrel.
import { z } from 'zod';

const keys = z.enum(['known']);
export const StrictRecordControl = z.record(keys, z.boolean());
export const LooseRecordControl = z.looseRecord(keys, z.boolean());
export const UnboundedStringControl = z.string().regex(/^[a-z]+$/);
export const ProseStringControl = z.string().max(30).regex(/^[a-z]+|[\s\S]*$/);
