import { createManagedStaffPayStatementFileEngine } from "./managedEmployeeAccessFiles.js";

// Only this fixed internal contract selects the pay-statement directory,
// descriptor and filename. A bridge request cannot choose any of them.
export const createManagedStaffPayStatementFiles = options => createManagedStaffPayStatementFileEngine(options);
