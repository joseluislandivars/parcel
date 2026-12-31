import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { connect, createServer } from "node:net";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const windows = process.platform === "win32";
const key = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 16);
const socket = windows ? "\\\\.\\pipe\\setup-" + key : "/tmp/setup-" + key + ".sock";
const alreadyOpen = "This folder is already open. Check the other terminal window.";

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

async function leaveStaleSocket() {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { createServer } from "node:net";
    const server = createServer();
    server.listen(${JSON.stringify(socket)}, () => process.stdout.write("ready"));
  `], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    child.stdout?.on("data", (chunk) => {
      if (String(chunk).includes("ready")) resolve();
    });
    child.once("exit", (code) => reject(new Error("lock helper exited before listening: " + code)));
    child.once("error", reject);
  });
  child.kill("SIGKILL");
  await waitForExit(child);
}

function launch(args: string[] = ["--check", "--no-open"]) {
  return spawn(process.execPath, ["scripts/local.mjs", ...args], {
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

function socketLive() {
  return new Promise<boolean>((resolve) => {
    const client = connect(socket);
    client.once("connect", () => { client.destroy(); resolve(true); });
    client.once("error", () => resolve(false));
  });
}

async function waitUntil(child: ChildProcess, output: () => string, ready: () => boolean | Promise<boolean>, ms: number) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (output().includes(alreadyOpen) || child.exitCode !== null || child.signalCode) return;
    if (await ready()) return;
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

describe.sequential("folder lock", () => {
  beforeAll(() => {
    if (windows) return;
    // GitHub verify runs npm test after npm ci and before npm run build.
    execFileSync(process.execPath, ["scripts/local.mjs", "--check", "--no-open"], {
      cwd: process.cwd(),
      stdio: "inherit",
    });
  });
  afterEach(() => cleanupSocket());

  it.skipIf(windows)("reopens after a real stale Unix socket is left behind", async () => {
    cleanupSocket();
    await leaveStaleSocket();
    expect(existsSync(socket)).toBe(true);
    expect(await socketLive()).toBe(false);

    const child = launch();
    const output = collect(child);
    try {
      const started = Date.now();
      while (Date.now() - started < 20_000 && !(await socketLive()) && !output().includes(alreadyOpen) && child.exitCode === null && !child.signalCode) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(output()).not.toContain(alreadyOpen);
      expect(await socketLive()).toBe(true);
    } finally {
      await stopChild(child);
    }
  }, 30_000);

  it.skipIf(windows)("still reports a live folder lock", async () => {
    cleanupSocket();
    const holder = createServer();
    await new Promise<void>((resolve, reject) => {
      holder.once("error", reject);
      holder.listen(socket, () => resolve());
    });
    const child = launch();
    const output = collect(child);
    try {
      const code = await waitForExit(child);
      expect(code).toBe(1);
      expect(output()).toContain(alreadyOpen);
    } finally {
      await stopChild(child);
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    }
  }, 15_000);

  it.skipIf(windows).each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("releases the lock and child server on %s", async (signal) => {
    cleanupSocket();
    const child = launch(["--no-open"]);
    const output = collect(child);
    try {
      await waitUntil(child, output, () => output().includes("Ready at"), 120_000);
      expect(output()).toContain("Ready at");
      expect(await socketLive()).toBe(true);
      child.kill(signal);
      await waitForExit(child);
      const started = Date.now();
      while (Date.now() - started < 5000 && (existsSync(socket) || await socketLive())) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(await socketLive()).toBe(false);
      expect(existsSync(socket)).toBe(false);
    } finally {
      await stopChild(child);
    }
  }, 180_000);
});
