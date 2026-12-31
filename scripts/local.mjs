import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { createServer, connect } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import { dependencyFingerprint, fingerprint } from "./fingerprint.mjs";
import { localPort } from "./port.mjs";
const windows = process.platform === "win32";
const check = process.argv.includes("--check");
const next = "node_modules/next/dist/bin/next";
process.env.NEXT_TELEMETRY_DISABLED = "1";

function npm(...args) {
  // All arguments are fixed by the launcher. Invoke npm.cmd through cmd.exe so Node 24 does not warn about shell: true.
  if (windows) execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm.cmd", ...args], { stdio: "inherit" });
  else execFileSync("npm", args, { stdio: "inherit" });
}

async function start() {
  // Keep concurrent double-clicks from running two installs in the same folder.
  const lock = createServer();
  const key = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 16);
  const socket = windows ? "\\\\.\\pipe\\setup-" + key : "/tmp/setup-" + key + ".sock";
  const alreadyOpen = () => new Error("This folder is already open. Check the other terminal window.");
  const listen = () => new Promise((resolve, reject) => {
    const fail = (error) => reject(error);
    lock.once("error", fail);
    lock.listen(socket, () => { lock.off("error", fail); lock.unref(); resolve(); });
  });
  try {
    await listen();
  } catch (error) {
    // A killed run can leave the Unix socket behind. Probe it before treating the folder as open.
    if (windows || error.code !== "EADDRINUSE") throw alreadyOpen();
    const live = await new Promise((resolve) => {
      const client = connect(socket);
      client.once("connect", () => { client.destroy(); resolve(true); });
      client.once("error", (connectError) => {
        resolve(connectError.code !== "ECONNREFUSED" && connectError.code !== "ENOENT");
      });
    });
    if (live) throw alreadyOpen();
    try { unlinkSync(socket); } catch (unlinkError) {
      if (unlinkError.code !== "ENOENT") throw alreadyOpen();
    }
    try { await listen(); } catch { throw alreadyOpen(); }
  }
  // Install handlers before setup so a normal stop during npm or the build
  // also releases the folder lock. The shell execs this process on macOS.
  let server;
  let stopping = false;
  const closeLock = () => { if (lock.listening) lock.close(); };
  const stop = () => {
    stopping = true;
    if (server && server.exitCode === null && !server.signalCode) server.kill("SIGTERM");
    closeLock();
  };
  const halt = () => {
    stop();
    const force = setTimeout(() => {
      if (server && server.exitCode === null && !server.signalCode) server.kill("SIGKILL");
      process.exit(0);
    }, 2000);
    force.unref();
    if (!server || server.exitCode !== null || server.signalCode) process.exit(0);
    else server.once("exit", () => process.exit(0));
  };
  process.once("exit", closeLock);
  process.once("SIGTERM", halt);
  process.once("SIGINT", halt);
  process.once("SIGHUP", halt);
  const stamp = "node_modules/.installed-local";
  const dependencies = dependencyFingerprint();
  if (!existsSync(next) || !existsSync(stamp) || readFileSync(stamp, "utf8") !== dependencies) {
    console.log("Installing packages. The first launch may take a few minutes.");
    npm("ci", "--no-audit", "--no-fund", "--include=dev");
    writeFileSync(stamp, dependencies);
  }
  const build = ".next/.built-local";
  const source = fingerprint(["package*.json", "*.config.*", "tsconfig.json", "{app,lib,components,hooks,types,scripts,data,workers}/**/*.*"]);
  if (!existsSync(".next/BUILD_ID") || !existsSync(build) || readFileSync(build, "utf8") !== source) {
    npm("run", "build");
    writeFileSync(build, source);
  }
  const port = await localPort();
  const url = "http://127.0.0.1:" + port;
  if (stopping) return;
  server = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(port)], { stdio: "inherit" });
  server.once("exit", closeLock);
  for (let i = 0; i < 120 && server.exitCode === null && !server.signalCode; i++) {
    await delay(500);
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) }).catch(() => null);
    if (!response?.ok) continue;
    const html = await response.text();
    if (!html.toLowerCase().includes("parcel")) break;
    console.log("Ready at " + url + " — keep this window open. Press Ctrl+C to stop.");
    if (check) stop();
    else if (!process.argv.includes("--no-open")) {
      const opener = windows ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open";
      spawn(opener, windows ? ["url.dll,FileProtocolHandler", url] : [url], { stdio: "ignore" })
        .on("error", () => console.log("Open " + url + " in your browser."));
    }
    return;
  }
  if (stopping) return;
  stop();
  throw new Error("The local server did not start. Check the messages above.");
}

start().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
