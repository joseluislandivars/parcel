"use client";

import { CircleAlert } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { useFill, useT } from "@/components/locale";
import {
  localServerStopped,
  servedLocally,
  setLocalServerStopped,
  subscribeLocalServer,
} from "@/lib/local-server";

const APP = "Parcel";

export function useLocalServerStopped() {
  return useSyncExternalStore(subscribeLocalServer, localServerStopped, () => false);
}

async function healthy() {
  const response = await fetch("/api/local-health", {
    cache: "no-store",
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) return false;
  const body = (await response.json()) as { ok?: boolean };
  return body.ok === true;
}

export function LocalServerStatus() {
  const t = useT();
  const fill = useFill();
  const stopped = useLocalServerStopped();

  useEffect(() => {
    if (!servedLocally()) return;
    let failures = 0;
    let closed = false;
    const check = async () => {
      let ok = false;
      try {
        ok = await healthy();
      } catch {
        ok = false;
      }
      if (closed) return;
      if (ok) {
        failures = 0;
        setLocalServerStopped(false);
        return;
      }
      failures += 1;
      if (failures >= 2) setLocalServerStopped(true);
    };
    const onFocus = () => {
      void check();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    void check();
    const timer = window.setInterval(() => void check(), 5000);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      closed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  if (!stopped) return null;
  return (
    <div className="local-server-banner" role="alert">
      <CircleAlert size={18} aria-hidden />
      <div className="local-server-banner-copy">
        <strong>{fill("{app} stopped running", { app: APP })}</strong>
        <p>
          {fill(
            "The terminal window that runs {app} was closed, so this page can no longer process files. Open the {app} folder and run `bash start.sh` (macOS) or `Start.cmd` (Windows), then reload this page.",
            { app: APP },
          )}
        </p>
      </div>
      <button type="button" onClick={() => location.reload()}>
        {t("Reload page")}
      </button>
    </div>
  );
}
