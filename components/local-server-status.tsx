"use client";

import { useEffect, useSyncExternalStore } from "react";
import { LocalServerStoppedBanner } from "@/components/local-server-status-banner";
import { useFill, useT } from "@/components/locale";

const APP_NAME = "Parcel";
const POLL_MS = 5000;
const TIMEOUT_MS = 3000;
const FAIL_LIMIT = 2;

let stopped = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function setStopped(next: boolean) {
  if (stopped === next) return;
  stopped = next;
  if (typeof document !== "undefined") {
    document.documentElement.dataset.localServer = next ? "stopped" : "ok";
  }
  emit();
}

export function subscribeLocalServer(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function subscribe(listener: () => void) {
  return subscribeLocalServer(listener);
}

export function useLocalServerStopped() {
  return useSyncExternalStore(subscribe, () => stopped, () => false);
}

export function getLocalServerStopped() {
  return stopped;
}

export function isLocalRuntime() {
  return typeof window !== "undefined" && isLocalPage();
}

function isLocalPage() {
  return ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
}

async function checkHealth() {
  try {
    const response = await fetch("/api/local-health", {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const data = await response.json() as { ok?: boolean };
    return data.ok === true;
  } catch {
    return false;
  }
}

export function LocalServerStatus() {
  const halted = useLocalServerStopped();
  const t = useT();
  const fill = useFill();

  useEffect(() => {
    if (!isLocalPage()) return;
    let failures = 0;
    let cancelled = false;
    let timer = 0;

    const run = async () => {
      const ok = await checkHealth();
      if (cancelled) return;
      if (ok) {
        failures = 0;
        setStopped(false);
      } else {
        failures += 1;
        if (failures >= FAIL_LIMIT) setStopped(true);
      }
    };

    const onFocus = () => { void run(); };
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };

    void run();
    timer = window.setInterval(() => { void run(); }, POLL_MS);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  if (!halted) return null;
  return (
    <LocalServerStoppedBanner
      title={fill("{app} stopped running", { app: APP_NAME })}
      body={fill(
        "The terminal window that runs {app} was closed, so this page can no longer process files. Open the {app} folder and run bash start.sh (macOS) or Start.cmd (Windows), then reload this page.",
        { app: APP_NAME },
      )}
      reloadLabel={t("Reload page")}
    />
  );
}
