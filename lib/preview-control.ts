type PreviewWorker = { terminate: () => void };

/** Stop mosaic preview reads so a run can open the same GeoTIFF alone. */
export function haltPreviewWorker(worker: PreviewWorker | null | undefined) {
  worker?.terminate();
}

/** Terminate preview first, then start the run. */
export function beginRunExclusive<T>(preview: PreviewWorker | null | undefined, start: () => T): T {
  haltPreviewWorker(preview);
  return start();
}
