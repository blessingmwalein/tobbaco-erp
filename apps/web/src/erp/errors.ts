import { AppError, MESSAGES, type MessageKey } from "@tobacco/shared";
import { isApiError } from "@/lib/api/client";

/**
 * A server-side rule failure that is not in the message catalogue (the mock's `failText`): plain prose plus the form field it
 * belongs to. Behaves like `AppError` for the pages (`.message`, `.field`).
 */
export class ErpRuleError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly field?: string,
  ) {
    super(message);
    this.name = "ErpRuleError";
  }
}

const isMessageKey = (k: unknown): k is MessageKey => typeof k === "string" && k in MESSAGES;

/**
 * API error → the error the pages already know how to show.
 *  - a catalogue failure (`details.key`)  → `AppError(key, params, field)`: verbatim manual message, inline field error;
 *  - a Zod 422 (`VALIDATION_FAILED`)       → the first field message, with its field;
 *  - anything else                         → the server's message (`ErpRuleError`, `.field` when the server named one).
 */
export function toErpError(e: unknown): Error {
  if (!isApiError(e)) return e instanceof Error ? e : new Error(String(e));
  const d = (e.details && typeof e.details === "object" && !Array.isArray(e.details) ? e.details : {}) as { key?: unknown; params?: Record<string, string | number>; field?: string };
  if (isMessageKey(d.key)) return new AppError(d.key, d.params ?? {}, d.field);
  if (e.code === "VALIDATION_FAILED" && Array.isArray(e.details)) {
    const first = (e.details as Array<{ path?: string; message?: string }>)[0];
    return new ErpRuleError(first?.message ?? e.message, e.code, e.status, first?.path || undefined);
  }
  return new ErpRuleError(e.message, e.code, e.status, d.field);
}
