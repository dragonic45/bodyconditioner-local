import { createBusinessNativeExchange } from "./businessNativeClient.js";
import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { invokeWindowsInstallReceivedRelease } from "./pairedHubClient.js";

// Short RPCs only. Binary I/O runs in the managed native worker; status/result
// never resume a transfer. The renderer never supplies paths or storage grants.
export function createReleaseTransferNativeClient(getStatus) {
  const exchange = createBusinessNativeExchange(getStatus);
  const client = Object.fromEntries(["upload", "receive", "resume", "status", "result", "cancel", "verifyReceived", "fileVerificationStatus", "fileVerificationResult", "installEvidence", "androidInstallEvidence", "installationStatus"].map(method => [method,
    input => exchange({ ...input, action: `directory.releaseTransfer.${method}` })]));
  client.install = async input => {
    const status = getStatus(), expected = benefitBindingFromStatus(status);
    if (status.platform !== "windows") throw Object.assign(new Error("Windows 매장 PC에서 설치해주세요."), { code: "PLATFORM_NOT_SUPPORTED", installation: "not_started" });
    try { return await invokeWindowsInstallReceivedRelease({ ...input, expected }); }
    finally { requireBenefitBinding(expected, benefitBindingFromStatus(getStatus())); }
  };
  return Object.freeze(client);
}
