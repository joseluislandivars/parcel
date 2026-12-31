import { version } from "../package.json";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";

const windows = process.platform === "win32";
const key = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 16);
const socket = windows ? "\\\\.\\pipe\\setup-" + key : "/tmp/setup-" + key + ".sock";

function cleanupSocket() {
  if (!windows && existsSync(socket)) unlinkSync(socket);
}

function waitForExit(child: ChildProcess) {
  return new Promise<number | null>((resolve) => {
    if (child.exitCode !== null || child.signalCode) {
      resolve(child.exitCode);
      return;
    }
    child.once("exit", (code) => resolve(code));
  });
}

function launch() {
  return spawn(process.execPath, ["scripts/local.mjs", "--no-open"], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function collect(child: ChildProcess) {
  let output = "";
  const onData = (chunk: Buffer | string) => { output += String(chunk); };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);
  return () => output;
}

async function waitUntil(child: ChildProcess, output: () => string, ready: () => boolean, ms: number) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (child.exitCode !== null || child.signalCode) return;
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function stopChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode) return;
  child.kill("SIGTERM");
  await Promise.race([
    waitForExit(child),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
  if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
  await waitForExit(child);
}

async function readyUrl(child: ChildProcess, output: () => string) {
  await waitUntil(child, output, () => /Ready at (http:\/\/127\.0\.0\.1:\d+)/.test(output()), 120_000);
  const match = output().match(/Ready at (http:\/\/127\.0\.0\.1:\d+)/);
  if (!match) throw new Error(output() || "The local server did not start.");
  return match[1];
}

async function loadSample(page: Page) {
  await page.getByLabel("Boundary", { exact: true }).setInputFiles("public/sample/plots.geojson");
  await page.getByLabel("Orthomosaic", { exact: true }).setInputFiles("public/sample/mosaic.tif");
  await page.getByLabel("DSM", { exact: true }).setInputFiles("public/sample/surface.tif");
  await page.getByText("plots.geojson", { exact: true }).waitFor();
  await page.getByText("mosaic.tif", { exact: true }).waitFor();
  await page.getByText("surface.tif", { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector("fieldset")?.disabled);
}

describe.sequential("local stopped-server notice", () => {
  const children: ChildProcess[] = [];
  let browser: Browser | undefined;

  afterEach(async () => {
    await browser?.close();
    browser = undefined;
    for (const child of children.splice(0)) await stopChild(child);
    cleanupSocket();
  });

  it.skipIf(windows)("shows the banner after the local launcher stops and clears it after restart", async () => {
    cleanupSocket();
    const first = launch();
    children.push(first);
    const output = collect(first);
    const url = await readyUrl(first, output);

    const health = await fetch(url + "/api/local-health");
    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(await health.json()).toEqual({ ok: true, app: "Parcel", version });

    browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "en-US" });
    await page.route("https://**", (route) => route.abort());
    await page.goto(url);
    await page.getByText("Running locally").waitFor();
    await loadSample(page);
    expect(await page.getByRole("alert").filter({ hasText: "Parcel stopped running" }).count()).toBe(0);

    await page.getByRole("button", { name: "Align plots", exact: true }).click();
    await page.getByRole("button", { name: "Cancel", exact: true }).waitFor();

    first.kill("SIGHUP");
    await waitForExit(first);
    const stoppedAt = Date.now();
    await page.getByText("Parcel stopped running").waitFor({ timeout: 12_000 });
    await page.getByText("Stopped", { exact: true }).first().waitFor({ timeout: 12_000 });
    expect(Date.now() - stoppedAt).toBeLessThanOrEqual(12_000);
    expect(await page.getByRole("button", { name: "Reload page", exact: true }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Stopped", exact: true }).isDisabled()).toBe(true);
    expect(await page.getByLabel("Boundary", { exact: true }).isDisabled()).toBe(true);
    await page.getByText("plots.geojson", { exact: true }).waitFor();
    await page.getByText("mosaic.tif", { exact: true }).waitFor();

    const second = launch();
    children.push(second);
    const restarted = collect(second);
    expect(await readyUrl(second, restarted)).toBe(url);
    await page.getByText("Parcel stopped running").waitFor({ state: "hidden", timeout: 12_000 });
    await page.getByText("Running locally").waitFor();
    expect(await page.getByRole("button", { name: "Align plots", exact: true }).isDisabled()).toBe(false);
  }, 180_000);
});
