#!/usr/bin/env node
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalRecoveryHelper } from "./lib/localRecoveryHelperServer.mjs";

export function parseRecoveryHelperArguments(args) {
  if (args.length === 1 && args[0] === "--help") return { help: true };
  if (args.length !== 2 || args[0] !== "--app" || typeof args[1] !== "string" || !isAbsolute(args[1]) || args[1].includes("\0")) throw new Error("RECOVERY_ARGUMENTS_INVALID");
  return { appPath: resolve(args[1]) };
}

async function main() {
  const options = parseRecoveryHelperArguments(process.argv.slice(2));
  if (options.help) { console.log("바디컨디셔너 독립 복구 도우미: 고정 설치 구성 확인과 기존 앱 열기. 설치 바로가기에서 실행합니다."); return; }
  const helper = await createLocalRecoveryHelper({ runtimeRoot: resolve(dirname(fileURLToPath(import.meta.url)), ".."), appPath: options.appPath });
  // The hidden native launcher owns stdin. Closing it or this helper never
  // closes the charting app. Do not write session URLs to logs or app storage.
  const stop = () => { void helper.close(); };
  process.stdin.on("end", stop); process.stdin.on("error", stop); process.stdin.resume();
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
  process.stdout.write(`${JSON.stringify({ schema: "BC-LOCAL-RECOVERY-READY-1", url: helper.url })}\n`);
  await helper.closed;
  process.stdin.pause();
  process.stdin.removeListener("end", stop); process.stdin.removeListener("error", stop);
  process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { console.error("복구 도우미를 준비하지 못했습니다. 기존 자료는 변경하지 않았습니다."); process.exitCode = 1; });
}
