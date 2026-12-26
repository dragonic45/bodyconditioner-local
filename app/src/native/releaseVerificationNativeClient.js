import { createBusinessNativeExchange } from "./businessNativeClient.js";

// Uses the existing short native RPC. The worker never runs in the WebView or
// inside this request; callers explicitly collect its protected result later.
export function createReleaseVerificationNativeClient(getStatus) {
  const exchange = createBusinessNativeExchange(getStatus);
  return Object.freeze(Object.fromEntries(["candidates", "start", "status", "result"].map(method => [method,
    input => exchange({ ...input, action: `directory.releaseVerification.${method}` })])));
}
