"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DispatchHubFacts, ErpDispatchDetail } from "@tobacco/validation";
import { isApiError } from "@/lib/api/client";
import { staffApi } from "@/lib/api/staff-session";
import {
  selectDispatchDetail,
  selectDispatchHub,
  selectDispatchRows,
  type DispatchDetail,
  type DispatchHub,
} from "@/mock/domain/dispatch";
import { useDb, useDbQuery } from "@/mock/hooks";
import { isErpApi } from "../config";

/**
 * Dispatch screens' reads. The notes themselves come from the bridged store (the snapshot, newest 5 000). What the store cannot
 * hold is counted on the server: the warehouses' "ready to dispatch" figures (every loadable bale in the season) and one note's
 * bale list, audit trail and shipment files (`GET /erp/dispatch/hub`, `GET /erp/dispatch/notes/:id/detail`). The server answers
 * with buyer CODES; the screens want Buyer rows, so they are looked up in the store here.
 */

/** The hub: draft and recently posted notes from the store; per-warehouse figures and the unreleased-bale count from the server. */
export function useDispatchHub(): { data: DispatchHub | undefined; isLoading: boolean } {
  const onApi = isErpApi("floor");
  const local = useDbQuery(["dispatch", "hub"], selectDispatchHub, { latency: 0, enabled: !onApi });
  const rows = useDbQuery(["dispatch", "hub-rows"], selectDispatchRows, { latency: 0, enabled: onApi });
  const facts = useQuery({ queryKey: ["erp", "dispatch", "hub"], queryFn: () => staffApi.get<DispatchHubFacts>("/erp/dispatch/hub"), enabled: onApi });
  const buyers = useDb((db) => db.buyers);

  const remote = useMemo<DispatchHub | undefined>(() => {
    if (!rows.data || !facts.data) return undefined;
    return {
      drafts: rows.data.filter((r) => r.note.state === "DRAFT"),
      recentPosted: rows.data.filter((r) => r.note.state === "POSTED").slice(0, 5),
      overview: facts.data.overview.map((o) => ({
        warehouse: o.warehouse,
        buyers: buyers.filter((b) => o.buyerCodes.includes(b.code)),
        readyBales: o.readyBales,
        readyMassKg: o.readyMassKg,
        dispatchedBales: o.dispatchedBales,
      })),
      unreleasedBales: facts.data.unreleasedBales,
    };
  }, [rows.data, facts.data, buyers]);

  if (!onApi) return { data: local.data, isLoading: local.isLoading };
  return { data: remote, isLoading: rows.isLoading || facts.isLoading };
}

/** One note's detail. `data` is null when the note does not exist (the page shows its "not found" state). */
export function useDispatchDetail(id: string): { data: DispatchDetail | null | undefined; isLoading: boolean } {
  const onApi = isErpApi("floor");
  const local = useDbQuery(["dispatch", "detail", id], (db) => selectDispatchDetail(db, id), { enabled: !onApi });
  const remote = useQuery({
    queryKey: ["erp", "dispatch", "detail", id],
    queryFn: async (): Promise<ErpDispatchDetail | null> => {
      try {
        return await staffApi.get<ErpDispatchDetail>(`/erp/dispatch/notes/${encodeURIComponent(id)}/detail`);
      } catch (e) {
        if (isApiError(e) && e.status === 404) return null;
        throw e;
      }
    },
    enabled: onApi,
  });
  const buyers = useDb((db) => db.buyers);

  const mapped = useMemo<DispatchDetail | null | undefined>(() => {
    const d = remote.data;
    if (d === undefined || d === null) return d;
    const { buyerCodes, ...rest } = d;
    return { ...rest, buyers: buyers.filter((b) => buyerCodes.includes(b.code)) };
  }, [remote.data, buyers]);

  if (!onApi) return { data: local.data, isLoading: local.isLoading };
  return { data: mapped, isLoading: remote.isLoading };
}
