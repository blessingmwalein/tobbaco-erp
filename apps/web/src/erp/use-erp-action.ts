"use client";

import { useCallback, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@tobacco/ui";
import type { Ctx } from "@/mock/ctx";
import { useAction, type ActionOptions, type ActionResult } from "@/mock/hooks";
import { isErpApi, type ErpModule } from "./config";
import { toErpError } from "./errors";

/**
 * API twin of `useAction` — SAME contract: `run(input)` never rejects, resolves to `{ok, data}` or `{ok:false, error}`, shows the
 * success toast / error toast (unless `silent`), and calls `onSuccess` / `onError`. On success the module's API data is refetched
 * (the global `["db"]` invalidation does not cover API data).
 */
export function useApiAction<I, O>(module: ErpModule, fn: (input: I) => Promise<O>, options: ActionOptions<I, O> = {}) {
  const qc = useQueryClient();
  const optsRef = useRef(options);
  optsRef.current = options;
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const mutation = useMutation<O, Error, I>({ mutationFn: (input) => fnRef.current(input).catch((e: unknown) => Promise.reject(toErpError(e))) });
  const { mutateAsync } = mutation;

  const run = useCallback(
    async (input: I): Promise<ActionResult<O>> => {
      try {
        const data = await mutateAsync(input);
        // Refresh the module's snapshot (feeds the mock bridge) and any page that reads it directly.
        await qc.invalidateQueries({ queryKey: ["erp"] });
        const { success, onSuccess } = optsRef.current;
        if (success) toast.success(typeof success === "function" ? success(data, input) : success);
        onSuccess?.(data, input);
        return { ok: true, data };
      } catch (e) {
        const error = e instanceof Error ? e : new Error(String(e));
        if (!optsRef.current.silent) toast.error(error.message);
        optsRef.current.onError?.(error);
        return { ok: false, error };
      }
    },
    [mutateAsync, qc],
  );

  void module; // reserved: per-module invalidation once more than one module has data of its own
  return { run, isPending: mutation.isPending };
}

/**
 * One call site for both modes: the mock operation when the module runs on the mock layer, the API call when it runs on the API.
 * Pages swap `useAction(saveUser, o)` for `useErpAction("admin", saveUser, apiSaveUser, o)` and nothing else changes.
 */
export function useErpAction<I, O>(module: ErpModule, mock: (ctx: Ctx, input: I) => O, api: (input: I) => Promise<O>, options: ActionOptions<I, O> = {}) {
  const mocked = useAction(mock, options);
  const remote = useApiAction(module, api, options);
  return isErpApi(module) ? remote : mocked;
}
