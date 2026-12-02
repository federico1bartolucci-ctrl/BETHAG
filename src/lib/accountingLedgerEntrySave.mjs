import {
  clearWorkExpenseRequest,
  getOrCreateWorkExpenseRequest,
  insertWorkExpenseWithOutcome,
  readPendingWorkExpenseRequest,
} from "./workExpenseSave.mjs";

export const readPendingAccountingLedgerRequest = readPendingWorkExpenseRequest;
export const getOrCreateAccountingLedgerRequest = getOrCreateWorkExpenseRequest;
export const clearAccountingLedgerRequest = clearWorkExpenseRequest;

export async function insertAccountingLedgerEntryWithOutcome({ requestId, payload, write, read }) {
  return insertWorkExpenseWithOutcome({
    requestId,
    payload,
    write,
    read,
    markerField: "accounting_ledger_request_id",
  });
}
