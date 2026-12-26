import { apiErrorSchema } from "@devpulse/shared";
import type { z } from "zod";

export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function send(path: string, method: string, body?: unknown): Promise<Response> {
  const res = await fetch(`/api${path}`, {
    method,
    ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  }).catch(() => {
    throw new RequestError(0, "Could not reach the server. Check your connection and try again.");
  });
  if (!res.ok) {
    const error = apiErrorSchema.safeParse(await res.json().catch(() => null));
    throw new RequestError(res.status, error.success ? error.data.error.message : "The server is not responding properly.");
  }
  return res;
}

/** Sends a request and checks that the response has the agreed shape. */
export async function request<T extends z.ZodType>(
  schema: T,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<z.output<T>> {
  const res = await send(path, options.method ?? "GET", options.body);
  return schema.parse(await res.json());
}

export async function requestNothing(path: string, method: string): Promise<void> {
  await send(path, method);
}

/** The thing does not exist (any more), or belongs to someone else. */
export const isNotFound = (err: unknown) => err instanceof RequestError && err.status === 404;
