import { exchangeCustomerDataRequestExecution } from "./customerDataRequestExecutionDb.js";

/** A later copy failure can follow durable local cleanup. Refresh visible
 * records for the same current session, then preserve the original failure. */
export async function runCustomerDataRequestExecutionWorkspace(db, input, context, { exchange, cleanNativeCopies, refresh }) {
  context.assertCurrent();
  let result, failure;
  try {
    result = await exchangeCustomerDataRequestExecution(db, input, { ...context, cleanNativeCopies }, exchange);
  } catch (error) { failure = error; }
  context.assertCurrent();
  try { await refresh(); } catch (error) { failure ??= error; }
  context.assertCurrent();
  if (failure) throw failure;
  return result;
}
