"use client";

import type { Buyer, GrowerBankAccount } from "@tobacco/shared";
import { staffApi } from "@/lib/api/staff-session";
import { removeGrowerBankAccount, saveBuyer, saveGrowerBankAccount, type BankAccountInput, type BuyerInput } from "@/mock/domain/timb";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/**
 * Registers module — facade hooks (growers, bank accounts, buyers). Reads need no facade: the bridge copies growers, bank accounts,
 * creditors and buyers from the API into the store (erp/bridge.tsx), so the pages' selectors keep working in both modes.
 * Mock and API take the same inputs and return the same results.
 */
const M = "registers" as const;

const apiSaveBankAccount = (i: BankAccountInput) => {
  const body = { growerNo: i.growerNo, currency: i.currency, bankName: i.bankName, bankCode: i.bankCode, branchCode: i.branchCode, accountNo: i.accountNo, accountName: i.accountName };
  return i.id ? staffApi.put<GrowerBankAccount>(`/erp/registers/bank-accounts/${encodeURIComponent(i.id)}`, body) : staffApi.post<GrowerBankAccount>("/erp/registers/bank-accounts", body);
};

const apiRemoveBankAccount = (i: { id: string; reason: string }) => staffApi.post<void>(`/erp/registers/bank-accounts/${encodeURIComponent(i.id)}/remove`, { reason: i.reason });

const apiSaveBuyer = (i: BuyerInput) => staffApi.put<Buyer>("/erp/registers/buyers", { code: i.code, name: i.name, packingWarehouseCode: i.packingWarehouseCode, grades: i.grades, isNew: i.isNew });

export const useSaveGrowerBankAccount = (o?: ActionOptions<BankAccountInput, GrowerBankAccount>) => useErpAction(M, saveGrowerBankAccount, apiSaveBankAccount, o);
export const useRemoveGrowerBankAccount = (o?: ActionOptions<{ id: string; reason: string }, void>) => useErpAction(M, removeGrowerBankAccount, apiRemoveBankAccount, o);
export const useSaveBuyer = (o?: ActionOptions<BuyerInput, Buyer>) => useErpAction(M, saveBuyer, apiSaveBuyer, o);
