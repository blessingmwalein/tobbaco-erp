import { formatMessage, MESSAGES, type MessageKey } from "@tobacco/shared";
import { AppError } from "../../../common/app-error";

/**
 * Business-rule failures for the internal ERP. The wire shape is the normal API envelope
 *   { error: { code, message, details: { key?, params?, field? }, requestId } }
 * so the web app can rebuild the same `AppError(key, params, field)` the mock layer throws and every inline form error,
 * toast and verbatim manual message keeps working unchanged.
 */

/** A rule failure with a catalogue message (verbatim from the manuals where the manual has one). */
export function fail(key: MessageKey, params: Record<string, string | number> = {}, field?: string, status = 422): AppError {
  return new AppError(key, formatMessage(key, params), status, { key, params, field, severity: MESSAGES[key].severity });
}

/** A rule failure with plain prose (the mock's `failText`). `code` stays a stable machine value. */
export function failText(message: string, field?: string, status = 422): AppError {
  return new AppError("RULE_VIOLATION", message, status, { field });
}

/** 404 with the catalogue-free wording the mock uses ("User not found"). */
export function notFoundText(message: string): AppError {
  return new AppError("NOT_FOUND", message, 404);
}
