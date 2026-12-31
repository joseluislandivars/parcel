import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chromium } from "playwright";
import { localPort } from "./port.mjs";

const app = process.env.APP_NAME;
const title = app + " stopped running";
const port = await localPort(Number(process.env.PORT || 0) || undefined);
const url = "http://127.0.0.1:" + port;
const next = "node_modules/next/dist/bin/next";

function startServer() {
  return spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(port)], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...(process.env.FIELDYIELD_LOCAL_PREVIEW ? {} : {}) },
  });
}

async function waitForServer(child) {
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error("Local server exited before it became ready.");
    const response = await fetch(url + "/api/local-health", { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (response?.ok) {
      const body = await response.json();
      assert.equal(body.ok, true);
      assert.equal(body.app, app);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Local server did not start.");
}

async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode) return;
  child.kill("SIGTERM");
  await new Promise((resolve) => child.once("exit", resolve));
}

let server = startServer();
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
try {
  await waitForServer(server);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "en-US" });
  await page.goto(url);
  await page.getByText(app, { exact: false }).first().waitFor();
  assert.equal(await page.getByText(title).count(), 0);
  await stopServer(server);
  await page.getByText(title).waitFor({ timeout: 12000 });
  await page.getByText("Stopped", { exact: true }).first().waitFor({ timeout: 12000 });
  server = startServer();
  await waitForServer(server);
  await page.getByText(title).waitFor({ state: "hidden", timeout: 12000 });
  console.log(app + " local server stop and restart checks passed");
} finally {
  await browser.close();
  await stopServer(server);
}
