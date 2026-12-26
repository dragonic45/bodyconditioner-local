import { assertStaffPayStatementCurrent } from "./staffPayStatementDb.js";
import { staffPayStatementDocumentFile } from "../domain/staffPayStatementDocuments.js";

// Memory-only preparation. Recheck the exact prepared facts before and after
// generation; this does not record issuance, write a file or lock later saving.
export async function prepareStaffPayStatementFile(db, { prepared, format = "docx" } = {}, context) {
  await assertStaffPayStatementCurrent(db, prepared, context);
  const file = staffPayStatementDocumentFile(prepared, format);
  await assertStaffPayStatementCurrent(db, prepared, context);
  return file;
}
