import { z } from "zod";
import { MAX_PAYLOAD_BYTES } from "./types.js";

const nameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, "Use letters, numbers, dot, underscore, or hyphen");

export const registerAgentSchema = z.object({
  name: nameSchema,
  kind: z.string().min(1).max(64).default("custom"),
  webhook_url: z.string().url().max(2048).optional(),
  scopes: z.enum(["agent", "admin"]).default("agent"),
});

export const updateAgentSchema = z.object({
  webhook_url: z.union([z.string().url().max(2048), z.null()]).optional(),
  webhook_secret: z.string().min(1).max(512).optional(),
});

export const sendTaskSchema = z.object({
  to: nameSchema,
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(16_000),
  payload: z.unknown().optional(),
  priority: z.number().int().min(0).max(100).optional(),
  idempotency_key: z.string().min(1).max(128).optional(),
  supersedes_task_id: z.string().min(1).max(80).optional(),
  max_hops: z.number().int().min(0).max(16).optional(),
  ttl_seconds: z.number().int().min(30).max(7 * 24 * 3600).optional(),
});

export const claimTaskSchema = z.object({
  task_id: z.string().min(1).max(80).optional(),
});

const claimTokenSchema = z.string().min(1).max(80).optional();

export const updateTaskSchema = z.object({
  task_id: z.string().min(1),
  status: z.enum(["running", "claimed"]),
  note: z.string().max(4000).optional(),
  claim_token: claimTokenSchema,
});

export const completeTaskSchema = z.object({
  task_id: z.string().min(1),
  result: z.unknown(),
  claim_token: claimTokenSchema,
});

export const failTaskSchema = z.object({
  task_id: z.string().min(1),
  error: z.string().min(1).max(4000),
  claim_token: claimTokenSchema,
});

export const getTaskSchema = z.object({
  task_id: z.string().min(1),
});

export const listTasksSchema = z.object({
  filter: z.enum(["inbox", "outbox", "status"]).optional(),
  status: z
    .enum(["queued", "claimed", "running", "done", "failed", "cancelled", "expired"])
    .optional(),
  thread_id: z.string().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export const sendMessageSchema = z.object({
  to: nameSchema,
  body: z.string().min(1).max(16_000),
  thread_id: z.string().max(80).optional(),
  task_id: z.string().max(80).optional(),
  idempotency_key: z.string().min(1).max(128).optional(),
});

export const readMessagesSchema = z.object({
  unread_only: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export const replyTaskSchema = z.object({
  task_id: z.string().min(1),
  to: nameSchema.optional(),
  body: z.string().min(1).max(16_000),
  title: z.string().min(1).max(200).optional(),
  payload: z.unknown().optional(),
});

export const waitForTaskSchema = z.object({
  task_id: z.string().min(1),
  timeout_s: z.number().int().min(1).max(50).optional(),
});

export const cancelTaskSchema = z.object({
  task_id: z.string().min(1),
});

export function assertPayloadSize(payload: unknown): string | null {
  if (payload === undefined) return null;
  const json = JSON.stringify(payload);
  if (json.length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Payload exceeds ${MAX_PAYLOAD_BYTES} bytes`);
  }
  return json;
}

export function parseJson<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const message = result.error.issues.map((issue) => issue.message).join("; ");
    throw new Error(message || "Invalid input");
  }
  return result.data;
}
