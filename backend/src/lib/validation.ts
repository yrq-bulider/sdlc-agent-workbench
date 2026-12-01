import type { z } from 'zod';
import { badRequest } from './errors';

export function parseBody<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw badRequest('请求参数不合法', result.error.issues);
  }
  return result.data;
}

export function parseParams<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw badRequest('路径参数不合法', result.error.issues);
  }
  return result.data;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(): string {
  return crypto.randomUUID();
}
