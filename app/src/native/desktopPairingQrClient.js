function hasTauriRuntime() {
  return Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__);
}

function normalizeError(error, fallbackCode = "PAIRING_QR_FAILED") {
  if (error && typeof error === "object") {
    return Object.assign(new Error(error.message ?? "PC 연결 QR을 불러오지 못했습니다."), {
      code: error.code ?? fallbackCode,
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
    });
  }
  return Object.assign(new Error(String(error || "PC 연결 QR을 불러오지 못했습니다.")), {
    code: fallbackCode,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  });
}

function normalizeSnapshot(snapshot = {}) {
  const svg = String(snapshot.svg ?? "").trim();
  const expiresAt = String(snapshot.expiresAt ?? "").trim();
  const hubEndpoint = String(snapshot.hubEndpoint ?? "").trim();
  if (
    snapshot.available !== true
    || typeof snapshot.storeNetworkIncluded !== "boolean"
    || !svg.startsWith("<svg")
    || !expiresAt
    || !hubEndpoint.startsWith("https://")
  ) {
    throw normalizeError({
      code: "PAIRING_QR_INVALID_RESPONSE",
      message: "PC 연결 QR 응답이 올바르지 않습니다.",
    });
  }
  return {
    available: true,
    svg,
    expiresAt,
    hubEndpoint,
    storeNetworkIncluded: snapshot.storeNetworkIncluded,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
}

export function createPairingQrImageUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(String(svg ?? ""))}`;
}

export async function loadDesktopPairingQrSnapshot({ refresh = false } = {}) {
  if (!hasTauriRuntime()) {
    throw normalizeError({
      code: "NATIVE_UNAVAILABLE",
      message: "PC 연결 QR은 Windows 설치형 관리자 화면에서 확인할 수 있습니다.",
    });
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return normalizeSnapshot(await invoke("desktop_pairing_qr_snapshot", { forceRefresh: Boolean(refresh) }));
  } catch (error) {
    throw normalizeError(error);
  }
}

export const desktopPairingQrClient = Object.freeze({
  load: loadDesktopPairingQrSnapshot,
});
