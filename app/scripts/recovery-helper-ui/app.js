(() => {
  "use strict";
  const $ = selector => document.querySelector(selector);
  const storageKey = "bc-local-recovery-token";
  const validToken = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
  let token = "", ready = false, canOpenApp = false, inFlight = false, closed = false, display = null, checkUnconfirmed = false, actions = [], generation = 0;
  const fragment = location.hash.slice(1);
  try {
    if (fragment) {
      if (validToken(fragment)) { token = fragment; sessionStorage.setItem(storageKey, token); }
      else sessionStorage.removeItem(storageKey);
    } else {
      const stored = sessionStorage.getItem(storageKey); if (validToken(stored)) token = stored;
    }
  } catch { token = validToken(fragment) ? fragment : ""; }
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  function availability() {
    $("#check").disabled = !ready || inFlight || closed;
    $("#open").disabled = !ready || !canOpenApp || inFlight || closed;
    $("#close").disabled = !ready || inFlight || closed;
    $("#preview").disabled = inFlight;
    $("#copy").disabled = inFlight;
  }
  function stop(message) { ready = false; generation++; $("#service-status").textContent = message; availability(); }
  function status(message) { $("#service-status").textContent = message; }
  function showResult(selector, title, detail) {
    const node = $(selector), strong = document.createElement("strong"), paragraph = document.createElement("p");
    strong.textContent = title; paragraph.textContent = detail; node.replaceChildren(strong, paragraph); node.hidden = false;
  }
  function record(title, detail) {
    actions.push({ title, detail }); $("#history .empty")?.remove();
    const row = document.createElement("li"), strong = document.createElement("strong"), paragraph = document.createElement("p");
    strong.textContent = title; paragraph.textContent = detail; row.append(strong, paragraph); $("#history").append(row);
  }
  async function request(path, method = "POST") {
    const response = await fetch(path, { method, headers: { Authorization: `Bearer ${token}`, ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
      ...(method === "POST" ? { body: "{}" } : {}), credentials: "omit", cache: "no-store", redirect: "error" });
    if (response.status === 401 || response.status === 403) {
      stop("사용 연결을 확인하지 못했습니다. 시작 메뉴의 바디컨디셔너 복구 도우미를 다시 열어주세요.");
      throw new Error("authorization");
    }
    if (!response.ok) throw new Error("request");
    const result = await response.json(); if (result?.ok !== true) throw new Error("result"); return result;
  }
  function safeDisplay(value) {
    if (!value || typeof value.title !== "string" || typeof value.detail !== "string" || !Array.isArray(value.checks)) return null;
    if (value.checks.some(row => !row || typeof row.label !== "string" || typeof row.detail !== "string" || !["present", "attention", "unconfirmed"].includes(row.state))) return null;
    return { title: value.title, detail: value.detail, checks: value.checks.map(row => ({ label: row.label, state: row.state, detail: row.detail })) };
  }
  const labels = { present: "구성 확인됨", attention: "확인 필요", unconfirmed: "미확인" };
  async function perform(kind) {
    if (!ready || closed || inFlight || (kind === "open" && !canOpenApp)) return;
    inFlight = true; const started = generation; availability();
    try {
      if (kind === "check") {
        $("#check-state").textContent = "확인 중";
        const response = await request("/api/check"); if (generation !== started) return;
        const next = safeDisplay(response.display); if (!next) throw new Error("display");
        display = next; checkUnconfirmed = false; $("#checks").replaceChildren();
        next.checks.forEach(item => {
          const row = document.createElement("li"), label = document.createElement("strong"), state = document.createElement("span"), detail = document.createElement("p");
          label.textContent = item.label; state.textContent = labels[item.state]; detail.textContent = item.detail;
          row.className = item.state; row.append(label, state, detail); $("#checks").append(row);
        });
        $("#check-state").textContent = "확인 결과";
        showResult("#check-result", next.title, next.detail); record("프로그램 구성 확인", next.detail);
        status("구성 확인 결과를 표시했습니다. 앱의 정상 작동과 실제 기록 전달은 별도로 확인하세요.");
      } else if (kind === "open") {
        const response = await request("/api/open-app"); if (generation !== started) return;
        if (response.result !== "launch_requested") throw new Error("launch");
        const detail = "프로그램 열기를 요청했습니다. 이미 실행 중이면 기존 창으로 이동을 요청합니다. 열린 화면을 직접 확인해 주세요.";
        showResult("#open-result", "프로그램 열기 요청", detail); record("기존 앱 열기 요청", detail);
        status("프로그램 열기를 요청했습니다. 앱이 열리는지는 직접 확인해 주세요.");
      } else {
        await request("/api/close"); if (generation !== started) return;
        closed = true; ready = false; generation++;
        try { sessionStorage.removeItem(storageKey); } catch { /* Browser storage may be unavailable. */ }
        token = ""; status("도우미를 닫았습니다. 이 창을 닫아도 됩니다. 다시 사용할 때는 도우미 바로가기를 열어주세요.");
      }
    } catch {
      if (generation !== started) return;
      if (kind === "check") { $("#check-state").textContent = "상태 미확인"; checkUnconfirmed = true; }
      const detail = "도우미의 응답을 확인하지 못했습니다. 이전 확인 결과만으로 현재 상태를 확정할 수 없습니다. 시작 메뉴의 바디컨디셔너 복구 도우미를 다시 열어주세요.";
      status(detail); record(kind === "check" ? "구성 확인 · 상태 미확인" : kind === "open" ? "앱 열기 · 요청 미확인" : "도우미 종료 · 미확인", detail);
      if (kind === "check") showResult("#check-result", "현재 구성 상태 미확인", detail);
      ready = false;
    } finally { inFlight = false; availability(); }
  }
  function report() {
    const sections = ["매장 복구 도우미 확인 결과", display ? `${checkUnconfirmed ? "이전 구성 확인 결과 · 현재 상태는 미확인\n" : ""}${display.title}\n${display.detail}\n${display.checks.map(row => `${row.label} · ${labels[row.state]}\n${row.detail}`).join("\n")}` : checkUnconfirmed ? "현재 프로그램 구성 상태를 확인하지 못했습니다." : "프로그램 구성은 아직 확인하지 않았습니다."];
    if (actions.length) sections.push("도우미에서 한 조치\n" + actions.map(row => `${row.title}\n${row.detail}`).join("\n\n"));
    const memo = $("#memo").value.trim(); if (memo) sections.push("매장에서 직접 남긴 조치와 결과\n" + memo);
    sections.push("구성 확인과 요청 결과입니다. 앱의 정상 작동·로그인·기록 전달 완료를 확인한 자료는 아닙니다.");
    $("#report-text").value = sections.join("\n\n"); $("#report-text").hidden = false; return $("#report-text").value;
  }
  $("#check").addEventListener("click", () => perform("check"));
  $("#open").addEventListener("click", () => perform("open"));
  $("#close").addEventListener("click", () => perform("close"));
  $("#preview").addEventListener("click", report);
  $("#copy").addEventListener("click", async () => {
    const text = report(), started = generation; $("#copy-status").textContent = "";
    try { await navigator.clipboard.writeText(text); if (generation === started) $("#copy-status").textContent = "결과를 복사했습니다. 앱의 제보 화면에서 내용을 확인하고 직접 붙여넣어주세요."; }
    catch { if (generation === started) $("#copy-status").textContent = "아래 결과를 선택하거나 길게 눌러 복사해주세요."; }
  });
  async function initialize() {
    if (!validToken(token)) { stop("도우미의 사용 연결이 없습니다. 시작 메뉴의 바디컨디셔너 복구 도우미를 다시 열어주세요."); return; }
    try {
      const response = await request("/api/status", "GET");
      if (response.scope !== "installation_helper" || typeof response.canOpenApp !== "boolean") throw new Error("scope");
      ready = true; canOpenApp = response.canOpenApp;
      status(canOpenApp ? "필요한 버튼을 눌러 구성 확인을 시작하세요. 자동으로 검사하거나 앱을 열지 않습니다." : "기존 앱의 실행 위치를 확인하지 못해 앱 열기를 보류했습니다. 프로그램 구성 확인은 사용할 수 있습니다."); availability();
    } catch { if ($( "#service-status").textContent.includes("사용 연결을 확인하지 못")) return;
      stop("도우미의 상태를 확인하지 못했습니다. 시작 메뉴의 바디컨디셔너 복구 도우미를 다시 열어주세요."); }
  }
  void initialize();
})();
