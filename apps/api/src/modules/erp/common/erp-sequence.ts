import type { RawClient } from "../../../common/reference";

/**
 * Atomically allocate the next number of a FLOOR-WIDE counter (TDN, GDN, sale ref, pay batch …).
 * `scope` splits a counter (e.g. "2026-11" for FLDN/yyyy/mm numbers); "" is the single global counter.
 * One statement (INSERT … ON CONFLICT DO UPDATE … RETURNING): two concurrent callers can never receive the same number, and inside a
 * transaction a rolled-back action gives its number back (no gaps from failed attempts).
 */
export async function nextErpSequence(db: RawClient, key: string, scope = ""): Promise<number> {
  const rows = await db.$queryRaw<Array<{ value: number }>>`
    INSERT INTO erp_sequences ("key", "scope", "value")
    VALUES (${key}, ${scope}, 1)
    ON CONFLICT ("key", "scope")
    DO UPDATE SET "value" = erp_sequences."value" + 1
    RETURNING "value"`;
  const value = rows[0]?.value;
  if (typeof value !== "number") throw new Error(`Could not allocate a number for ${key}`);
  return value;
}
