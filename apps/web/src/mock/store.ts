import { MOCK_DB_VERSION, createSeedDb } from "@tobacco/shared/fixtures";
import type { MockDb } from "@tobacco/shared";
import { anyErpApi } from "@/erp/config";

/**
 * MOCK database: one in-memory object persisted to localStorage.
 * Phase 1 only — the NestJS backend replaces this entirely and is authoritative (docs/architecture/adr-0002).
 *
 * Every write goes through `transact`: clone → mutate the clone → commit on success, discard on throw.
 * That gives atomic "all or nothing" operations and immutable snapshots (old references never change),
 * which keeps React and TanStack Query structural sharing happy.
 */
// In API mode the mock database holds API-owned data copied in by the bridge, so it lives under its own key: switching the
// API on or off never mixes demo state with API-backed state.
const STORAGE_KEY = anyErpApi ? "tobacco-erp-mock-db:api" : "tobacco-erp-mock-db";

/**
 * In API mode the store is only a cache the bridge refills from the server on every load: nothing is written to the browser's
 * storage (the copy would hold real growers, bank accounts and payment lines, and the floor block's snapshots can be larger than
 * the storage quota), and a copy left by an earlier session is never read.
 */
const PERSIST = !anyErpApi;

let current: MockDb | null = null;
const listeners = new Set<() => void>();
const serverSnapshot = createSeedDb();

function load(): MockDb {
  if (PERSIST && typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as MockDb;
        if (parsed?.meta?.version === MOCK_DB_VERSION) return parsed;
      }
    } catch {
      /* corrupt or unavailable storage → reseed */
    }
  }
  return createSeedDb();
}

export function getDb(): MockDb {
  current ??= load();
  return current;
}

/** Stable snapshot for server rendering / hydration. */
export function getServerDb(): MockDb {
  return serverSnapshot;
}

function persist(db: MockDb) {
  if (!PERSIST || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch {
    /* storage may be full or blocked; the in-memory state still works */
  }
}

export function setDb(next: MockDb) {
  current = next;
  persist(next);
  for (const l of listeners) l();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Run a mutation atomically. Throwing inside `fn` discards every change. */
export function transact<T>(fn: (db: MockDb) => T): T {
  const draft = structuredClone(getDb());
  const result = fn(draft);
  setDb(draft);
  return result;
}

export function resetDb(): MockDb {
  const fresh = createSeedDb();
  setDb(fresh);
  return fresh;
}

export function clearPersistedDb() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
