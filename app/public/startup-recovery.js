(() => {
  const packagedRuntime = window.location.hostname === "tauri.localhost"
    || Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__);
  if (!packagedRuntime) return;

  const attemptKey = "bodyconditioner.packagedStartupRecovery.v2";
  const readyEvent = "bodyconditioner:app-ready";
  let timer = null;

  const clearAttempt = () => {
    if (timer) window.clearTimeout(timer);
    try {
      window.sessionStorage.removeItem(attemptKey);
    } catch {
      // The packaged shell can still continue when sessionStorage is unavailable.
    }
  };

  const showRecoveryFailure = () => {
    const root = document.getElementById("root");
    if (!root) return;
    root.innerHTML = "";
    const main = document.createElement("main");
    main.setAttribute("role", "alert");
    main.style.cssText = "min-height:100vh;display:grid;place-items:center;padding:24px;background:#f4f8fc;color:#123456;font-family:'Noto Sans KR','Segoe UI',sans-serif";
    const panel = document.createElement("div");
    panel.style.cssText = "max-width:440px;display:grid;gap:12px;text-align:center";
    const title = document.createElement("strong");
    title.style.fontSize = "20px";
    title.textContent = "화면을 자동으로 복구하지 못했습니다";
    const detail = document.createElement("span");
    detail.style.cssText = "font-size:14px;color:#60758a;line-height:1.6";
    detail.textContent = "저장된 고객 작업은 지우지 않았습니다. 아래 버튼으로 안전하게 다시 불러와 주세요.";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "화면 다시 불러오기";
    retry.style.cssText = "min-height:44px;padding:0 18px;border:0;border-radius:10px;background:#0b5bd3;color:white;font:600 15px inherit;cursor:pointer";
    retry.addEventListener("click", () => {
      clearAttempt();
      window.location.reload();
    });
    panel.append(title, detail, retry);
    main.append(panel);
    root.append(main);
  };

  window.addEventListener(readyEvent, clearAttempt, { once: true });
  timer = window.setTimeout(() => {
    let attempts = 0;
    try {
      attempts = Number(window.sessionStorage.getItem(attemptKey) || 0);
    } catch {
      attempts = 0;
    }
    if (attempts < 1) {
      try {
        window.sessionStorage.setItem(attemptKey, String(attempts + 1));
      } catch {
        // Reload once even if the attempt marker cannot be persisted.
      }
      window.location.reload();
      return;
    }
    showRecoveryFailure();
  }, 3_500);
})();
