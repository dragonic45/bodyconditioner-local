import { createEmployeeCentralCleanupStorage } from "./employeeCentralCleanupDb.js";
import { noticeCleanupContract } from "../domain/employeeNoticeCleanup.js";
export const { load: loadEmployeeNoticeCleanup, prepare: prepareEmployeeNoticeCleanup,
  execute: executeEmployeeNoticeCleanup, confirm: confirmEmployeeNoticeCleanup } = createEmployeeCentralCleanupStorage(noticeCleanupContract);
