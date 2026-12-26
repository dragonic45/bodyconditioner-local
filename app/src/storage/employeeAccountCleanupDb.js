import { accountCleanupContract } from "../domain/employeeAccountCleanup.js";
import { createEmployeeCentralCleanupStorage } from "./employeeCentralCleanupDb.js";

export const { load: loadEmployeeAccountCleanup, prepare: prepareEmployeeAccountCleanup,
  execute: executeEmployeeAccountCleanup, confirm: confirmEmployeeAccountCleanup } = createEmployeeCentralCleanupStorage(accountCleanupContract);
