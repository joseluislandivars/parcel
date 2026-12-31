let stopped = false;
const listeners = new Set<() => void>();

export function localServerStopped() {
  return stopped;
}

export function setLocalServerStopped(next: boolean) {
  if (stopped === next) return;
  stopped = next;
  for (const listener of listeners) listener();
}

export function subscribeLocalServer(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function servedLocally() {
  return ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
}
