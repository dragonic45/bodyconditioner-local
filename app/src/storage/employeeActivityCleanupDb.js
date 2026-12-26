import { createEmployeeCentralCleanupStorage } from "./employeeCentralCleanupDb.js";
import { activityCleanupContract } from "../domain/employeeActivityCleanup.js";
export const { load: loadEmployeeActivityCleanup, prepare: prepareEmployeeActivityCleanup,
  execute: executeEmployeeActivityCleanup, confirm: confirmEmployeeActivityCleanup } = createEmployeeCentralCleanupStorage(activityCleanupContract);
