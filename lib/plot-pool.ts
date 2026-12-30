import { GridTooLargeError } from "@/lib/grid";

type HardwareHints = { cores?: number; memory?: number };

function browserHints(): HardwareHints {
  if (typeof navigator === "undefined") return {};
  const nav = navigator as Navigator & { deviceMemory?: number };
  return { cores: nav.hardwareConcurrency, memory: nav.deviceMemory };
}

/**
 * Plot workers for one alignment. Parcel's original rule leaves one core for the
 * UI and never starts more than four plot workers. Machines with at least seven
 * logical processors and more than 4 GB of reported memory may use up to six.
 * Machines that report 4 GB or less use at most two. Browsers that do not
 * report memory (such as Firefox and Safari) keep the original count.
 * Every other machine keeps the original count.
 */
export function plotWorkerCount(hints: HardwareHints = browserHints()) {
  const cores = hints.cores ? hints.cores : 2;
  const original = Math.max(1, Math.min(4, cores - 1));
  const memory = hints.memory;
  if (typeof memory === "number" && Number.isFinite(memory) && memory <= 4) {
    return Math.min(2, original);
  }
  if (cores >= 7 && typeof memory === "number" && Number.isFinite(memory) && memory > 4) {
    return Math.max(original, Math.min(6, cores - 1));
  }
  return original;
}

const PHASES = [
  "Opening the files",
  "Checking the layers",
  "Reading the orthomosaic",
  "Reading the DSM",
  "Reading the DTM",
  "Building canopy height",
  "Building the plant feature",
  "Fitting each row",
  "Fitting plot edges",
  "Preparing results",
  "Done",
];

export type PlotJob<T> = {
  request: T;
  plots: number;
  /** Number of working-grid cells, when known. */
  cells?: number;
};

type WorkerResult = { type: "result"; id: number; result: unknown };
type WorkerPhase = { type: "phase"; id: number; label: string };
type WorkerPlot = { type: "plot"; id: number; done: number };
type WorkerFailure = { type: "error"; id: number; message: string; code?: string; resolution?: number };

/** A plot worker crashed, stopped responding or could not be created. */
class HelperFailure extends Error {}

/** Minimum time without a progress message before a helper counts as stuck. */
export const HELPER_TIMEOUT_MS = 10 * 60_000;
export const MAX_HELPER_TIMEOUT_MS = 30 * 60_000;

/** Longer silent periods are allowed for rows with more plots or a larger grid. */
export function helperTimeoutMs(job: { plots: number; cells?: number }) {
  const plots = Number.isFinite(job.plots) ? Math.max(0, job.plots) : 0;
  const cells = job.cells !== undefined && Number.isFinite(job.cells) ? Math.max(0, job.cells) : 0;
  return Math.min(MAX_HELPER_TIMEOUT_MS, Math.round(HELPER_TIMEOUT_MS + plots * 1_000 + (cells / 1_000_000) * 10_000));
}

// Large grids allocate multiple Float64 planes per worker. Budget for the
// largest row so a wide field cannot start six large grids simultaneously.
export function gridWorkers(jobs: { cells?: number }[], hints = browserHints()) {
  const largest = jobs.reduce((max, job) => Math.max(max, job.cells ?? 0), 0);
  const budget = hints.memory === undefined ? 6_000_000 : hints.memory <= 4 ? 3_000_000 : 10_000_000;
  return Math.min(plotWorkerCount(hints), jobs.length, Math.max(1, Math.floor(budget / Math.max(1, largest))));
}

export async function mapPlotJobs<T, R>(options: {
  jobs: PlotJob<T>[];
  run: (request: T, onPhase: (label: string) => void, onPlot: (done: number) => void) => Promise<R>;
  createWorker: (() => Worker) | null;
  onProgress?: (pct: number, label: string) => void;
  helperTimeoutMs?: number;
}): Promise<R[]> {
  const total = options.jobs.reduce((sum, job) => sum + job.plots, 0) || 1;
  const done = options.jobs.map(() => 0);
  let phase = "Reading the orthomosaic";
  const emit = (label?: string) => {
    if (label && PHASES.indexOf(label) >= PHASES.indexOf(phase)) phase = label;
    const finished = done.reduce((sum, value) => sum + value, 0);
    options.onProgress?.(28 + (64 * finished) / total, phase);
  };
  const serial = async (indexes: number[], results: R[]) => {
    for (const index of indexes) {
      const job = options.jobs[index];
      results[index] = await options.run(job.request, (label) => emit(label), (value) => {
        done[index] = value;
        emit();
      });
      done[index] = job.plots;
      emit();
    }
  };
  const count = gridWorkers(options.jobs);
  if (!options.createWorker || typeof Worker === "undefined" || count <= 1) {
    const results: R[] = [];
    await serial(options.jobs.map((_, index) => index), results);
    return results;
  }
  const workers: Worker[] = [];
  try {
    for (let i = 0; i < count; i++) workers.push(options.createWorker());
  } catch {
    for (const worker of workers) worker.terminate();
    const results: R[] = [];
    await serial(options.jobs.map((_, index) => index), results);
    return results;
  }
  const results = new Array<R>(options.jobs.length);
  const queue = options.jobs.map((_, index) => index);
  // Jobs whose helper crashed. They are retried once on another helper, then serially.
  const retried = new Set<number>();
  const deferred: number[] = [];
  let fatal: unknown = null;

  try {
    await Promise.all(workers.map(async (worker) => {
      let helper: Worker | null = worker;
      try {
        while (queue.length && !fatal) {
          const index = queue.shift()!;
          const job = options.jobs[index];
          try {
            const result = await runOnWorker<T, R>(helper, index, job.request, (label) => emit(label), (value) => {
              done[index] = value;
              emit();
            }, options.helperTimeoutMs ?? helperTimeoutMs(job));
            results[index] = result;
            done[index] = job.plots;
            emit();
          } catch (error) {
            if (!(error instanceof HelperFailure)) {
              fatal = error;
              return;
            }
            helper.terminate();
            helper = null;
            done[index] = 0;
            if (retried.has(index)) {
              deferred.push(index);
            } else {
              retried.add(index);
              queue.push(index);
              try {
                helper = options.createWorker!();
                workers.push(helper);
              } catch {
                helper = null;
              }
            }
            if (!helper) {
              // This lane stops. Its queued jobs stay available to healthy lanes,
              // and anything left over runs serially below.
              return;
            }
          }
        }
      } finally {
        helper?.terminate();
      }
    }));
  } finally {
    for (const worker of workers) worker.terminate();
  }
  if (fatal) throw fatal;
  const missing = options.jobs.map((_, index) => index).filter((index) => results[index] === undefined);
  for (const index of deferred) if (!missing.includes(index)) missing.push(index);
  if (missing.length) {
    for (const index of missing) done[index] = 0;
    await serial(missing.sort((a, b) => a - b), results);
  }
  return results;
}

function runOnWorker<T, R>(worker: Worker, id: number, request: T, onPhase: (label: string) => void, onPlot: (done: number) => void, timeout: number) {
  return new Promise<R>((resolve, reject) => {
    const expire = () => {
      cleanup();
      reject(new HelperFailure("A plot worker stopped responding."));
    };
    let timer = setTimeout(expire, timeout);
    const stillWorking = () => {
      clearTimeout(timer);
      timer = setTimeout(expire, timeout);
    };
    const onMessage = (event: MessageEvent<WorkerResult | WorkerPhase | WorkerPlot | WorkerFailure>) => {
      if (event.data.id !== id) return;
      if (event.data.type === "phase") {
        stillWorking();
        onPhase(event.data.label);
      } else if (event.data.type === "plot") {
        stillWorking();
        onPlot(event.data.done);
      } else if (event.data.type === "result") {
        cleanup();
        resolve(event.data.result as R);
      } else if (event.data.type === "error") {
        cleanup();
        reject(event.data.code === "grid" ? new GridTooLargeError(event.data.resolution ?? 0) : new Error(event.data.message));
      }
    };
    const onError = (event: Event) => {
      event.preventDefault?.();
      cleanup();
      reject(new HelperFailure("A plot worker failed."));
    };
    const cleanup = () => {
      clearTimeout(timer);
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      worker.removeEventListener("messageerror", onError);
    };
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.addEventListener("messageerror", onError);
    try {
      worker.postMessage({ id, request });
    } catch {
      cleanup();
      reject(new HelperFailure("A plot worker failed."));
    }
  });
}
