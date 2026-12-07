import { execFileSync, spawn } from "node:child_process";
import { statSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

function requireCapture(path) {
  if (!statSync(path, { throwIfNoEntry: false })?.size) {
    throw new Error(`The guest did not produce ${path}.`);
  }
}

export function captureScreenshot(path) {
  execFileSync("/usr/sbin/screencapture", ["-x", "-D", "1", path], { timeout: 10_000 });
  requireCapture(path);
}

export function recordDesktop(path) {
  const recorder = spawn("/usr/sbin/screencapture", ["-x", "-D", "1", "-v", path], {
    stdio: ["pipe", "ignore", "inherit"],
  });

  const finished = new Promise((resolve) => {
    recorder.once("error", resolve);
    recorder.once("close", () => resolve());
  });

  return async () => {
    recorder.kill("SIGINT");
    const deadline = setTimeout(() => recorder.kill("SIGKILL"), 15_000);
    const error = await finished;
    clearTimeout(deadline);

    if (error) throw error;

    requireCapture(path);
  };
}

if (import.meta.main) {
  const [mode, path, seconds] = process.argv.slice(2);

  if (mode === "screenshot") {
    captureScreenshot(path);
  } else {
    const finish = recordDesktop(path);
    await delay(Number(seconds) * 1_000);
    await finish();
  }
}
