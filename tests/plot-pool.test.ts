import { afterEach, describe, expect, it, vi } from "vitest";
import { GridTooLargeError } from "@/lib/grid";
import { HELPER_TIMEOUT_MS, MAX_HELPER_TIMEOUT_MS, helperTimeoutMs, mapPlotJobs, plotWorkerCount, type PlotJob } from "@/lib/plot-pool";

afterEach(() => vi.unstubAllGlobals());

describe("plot worker policy", () => {
  const original = (cores: number) => Math.max(1, Math.min(4, cores - 1));

  it("keeps the original count on small and mid-size machines with enough memory", () => {
    for (const cores of [1, 2, 3, 4, 5, 6]) {
      for (const memory of [8, 16]) {
        expect(plotWorkerCount({ cores, memory })).toBe(original(cores));
      }
    }
  });

  it("keeps the original count when the memory hint is missing", () => {
    expect(plotWorkerCount({})).toBe(1);
    expect(plotWorkerCount({ cores: undefined, memory: 16 })).toBe(1);
    expect(plotWorkerCount({ cores: 0, memory: 16 })).toBe(1);
    for (const cores of [1, 2, 3, 4, 5, 6, 7, 8, 16, 32]) {
      for (const memory of [undefined, NaN, Infinity]) {
        expect(plotWorkerCount({ cores, memory })).toBe(original(cores));
      }
    }
    expect(plotWorkerCount({ cores: 8 })).toBe(4);
  });

  it("never uses fewer workers than the original unless the browser reports low memory", () => {
    for (const cores of [1, 2, 3, 4, 5, 6, 7, 8, 16, 32]) {
      for (const memory of [undefined, 4.1, 8, 16, 32]) {
        expect(plotWorkerCount({ cores, memory })).toBeGreaterThanOrEqual(original(cores));
      }
    }
  });

  it("uses at most two workers on machines with up to 4 GB of reported memory", () => {
    for (const memory of [0.5, 1, 2, 4]) {
      expect(plotWorkerCount({ cores: 1, memory })).toBe(1);
      expect(plotWorkerCount({ cores: 2, memory })).toBe(1);
      for (const cores of [3, 4, 6, 8, 16, 32]) {
        expect(plotWorkerCount({ cores, memory })).toBe(2);
      }
    }
  });

  it("uses up to six plot workers on machines with at least seven processors and over 4 GB", () => {
    expect(plotWorkerCount({ cores: 7, memory: 8 })).toBe(6);
    expect(plotWorkerCount({ cores: 8, memory: 8 })).toBe(6);
    expect(plotWorkerCount({ cores: 16, memory: 8 })).toBe(6);
  });

  it("reads the browser hints", () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 8, deviceMemory: 8 });
    expect(plotWorkerCount()).toBe(6);
    vi.stubGlobal("navigator", { hardwareConcurrency: 8 });
    expect(plotWorkerCount()).toBe(4);
    vi.stubGlobal("navigator", { hardwareConcurrency: 2, deviceMemory: 4 });
    expect(plotWorkerCount()).toBe(1);
  });
});

type Listener = (event: unknown) => void;

/** Minimal Worker stand-in. mode decides how it answers each job. */
class FakeWorker {
  static created = 0;
  static live = 0;
  static peak = 0;
  static modes: string[] = [];
  static runs: number[] = [];
  listeners = new Map<string, Listener[]>();
  dead = false;
  mode: string;
  constructor() {
    FakeWorker.created += 1;
    FakeWorker.live += 1;
    FakeWorker.peak = Math.max(FakeWorker.peak, FakeWorker.live);
    this.mode = FakeWorker.modes.shift() ?? "ok";
    if (this.mode === "construct-throws") {
      FakeWorker.live -= 1;
      throw new Error("no worker");
    }
  }
  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: Listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== fn));
  }
  emit(type: string, event: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
  postMessage(data: { id: number; request: number }) {
    const mode = this.mode;
    setTimeout(() => {
      if (this.dead) return;
      FakeWorker.runs.push(data.request);
      if (mode === "crash") return this.emit("error", {});
      if (mode === "hang") return;
      if (mode === "crash-once") {
        this.mode = "ok";
        return this.emit("error", {});
      }
      if (mode === "data-error") return this.emit("message", { data: { type: "error", id: data.id, message: "Bad raster." } });
      if (mode === "grid-error") return this.emit("message", { data: { type: "error", id: data.id, message: "grid", code: "grid", resolution: 0.2 } });
      this.emit("message", { data: { type: "result", id: data.id, result: data.request * 10 } });
    }, 1 + (data.request % 3));
  }
  terminate() {
    if (this.dead) return;
    this.dead = true;
    FakeWorker.live -= 1;
  }
}

function setup(modes: string[] = []) {
  FakeWorker.created = 0;
  FakeWorker.live = 0;
  FakeWorker.peak = 0;
  FakeWorker.modes = [...modes];
  FakeWorker.runs = [];
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("navigator", { hardwareConcurrency: 8, deviceMemory: 8 });
}

const jobs: PlotJob<number>[] = Array.from({ length: 12 }, (_, i) => ({ request: i, plots: 1 }));
const run = async (request: number) => request * 10;
const expected = jobs.map((job) => job.request * 10);

describe("plot worker pool", () => {
  it("returns results in job order and releases every helper", async () => {
    setup();
    const results = await mapPlotJobs({ jobs, run, createWorker: () => new FakeWorker() as unknown as Worker });
    expect(results).toEqual(expected);
    expect(FakeWorker.peak).toBe(6);
    expect(FakeWorker.live).toBe(0);
  });

  it("uses the original four helpers when memory is not reported", async () => {
    setup();
    vi.stubGlobal("navigator", { hardwareConcurrency: 8 });
    await mapPlotJobs({ jobs, run, createWorker: () => new FakeWorker() as unknown as Worker });
    expect(FakeWorker.peak).toBe(4);
    expect(FakeWorker.live).toBe(0);
  });

  it("retries a crashed helper's row and still matches the serial result", async () => {
    setup(["crash-once"]);
    const results = await mapPlotJobs({ jobs, run, createWorker: () => new FakeWorker() as unknown as Worker });
    expect(results).toEqual(expected);
    expect(FakeWorker.live).toBe(0);
  });

  it("falls back to the serial calculation when every helper crashes", async () => {
    setup(Array.from({ length: 40 }, () => "crash"));
    const results = await mapPlotJobs({ jobs, run, createWorker: () => new FakeWorker() as unknown as Worker });
    expect(results).toEqual(expected);
    expect(FakeWorker.live).toBe(0);
  });

  it("falls back to serial when helpers cannot be created", async () => {
    setup(["construct-throws"]);
    const results = await mapPlotJobs({ jobs, run, createWorker: () => new FakeWorker() as unknown as Worker });
    expect(results).toEqual(expected);
    expect(FakeWorker.created).toBe(1);
  });

  it("treats a helper that never replies as failed", async () => {
    setup(["hang"]);
    const results = await mapPlotJobs({ jobs, run, createWorker: () => new FakeWorker() as unknown as Worker, helperTimeoutMs: 50 });
    expect(results).toEqual(expected);
    expect(FakeWorker.live).toBe(0);
  });

  it("reports real data errors without retrying them", async () => {
    setup(["data-error"]);
    await expect(mapPlotJobs({ jobs, run, createWorker: () => new FakeWorker() as unknown as Worker })).rejects.toThrow("Bad raster.");
    expect(FakeWorker.runs.length).toBeLessThanOrEqual(6);
    expect(FakeWorker.live).toBe(0);
  });

  it("keeps the grid-too-large error for the resolution retry", async () => {
    setup(["grid-error"]);
    await expect(mapPlotJobs({ jobs, run, createWorker: () => new FakeWorker() as unknown as Worker })).rejects.toBeInstanceOf(GridTooLargeError);
    expect(FakeWorker.live).toBe(0);
  });

  it("runs serially when only one worker is allowed", async () => {
    setup();
    vi.stubGlobal("navigator", { hardwareConcurrency: 2, deviceMemory: 4 });
    const results = await mapPlotJobs({ jobs, run, createWorker: () => new FakeWorker() as unknown as Worker });
    expect(results).toEqual(expected);
    expect(FakeWorker.created).toBe(0);
  });
});

describe("plot helper timeout", () => {
  it("scales with the row and stays between ten and thirty minutes", () => {
    expect(helperTimeoutMs({ plots: 0 })).toBe(600_000);
    expect(helperTimeoutMs({ plots: 12, cells: 1_000_000 })).toBe(622_000);
    expect(helperTimeoutMs({ plots: 462 })).toBeGreaterThan(helperTimeoutMs({ plots: 12 }));
    expect(helperTimeoutMs({ plots: 12, cells: 20_000_000 })).toBeGreaterThan(helperTimeoutMs({ plots: 12 }));
    expect(helperTimeoutMs({ plots: 100_000, cells: 70_000_000 })).toBe(MAX_HELPER_TIMEOUT_MS);
    expect(MAX_HELPER_TIMEOUT_MS).toBe(1_800_000);
    expect(helperTimeoutMs({ plots: NaN, cells: NaN })).toBe(HELPER_TIMEOUT_MS);
  });

  it("retries a silent helper at the default limit and preserves results", async () => {
    setup();
    vi.useFakeTimers();
    try {
      let first = true;
      let hung = 0;
      class TimedWorker extends FakeWorker {
        postMessage(data: { id: number; request: number }) {
          if (first && data.request === 0) {
            first = false;
            hung++;
            return;
          }
          super.postMessage(data);
        }
      }
      const promise = mapPlotJobs({ jobs: jobs.slice(0, 2), run, createWorker: () => new TimedWorker() as unknown as Worker });
      await vi.advanceTimersByTimeAsync(helperTimeoutMs(jobs[0]) - 1);
      expect(FakeWorker.created).toBe(2);
      await vi.advanceTimersByTimeAsync(100);
      await expect(promise).resolves.toEqual(expected.slice(0, 2));
      expect(hung).toBe(1);
      expect(FakeWorker.created).toBe(3);
      expect(FakeWorker.live).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a helper that continues to report progress", async () => {
    setup();
    vi.useFakeTimers();
    try {
      class ProgressWorker extends FakeWorker {
        postMessage(data: { id: number; request: number }) {
          for (const delay of [40, 80, 120]) {
            setTimeout(() => {
              if (!this.dead) this.emit("message", { data: { type: "plot", id: data.id, done: 1 } });
            }, delay);
          }
          setTimeout(() => {
            if (!this.dead) this.emit("message", { data: { type: "result", id: data.id, result: data.request * 10 } });
          }, 160);
        }
      }
      const fallback = vi.fn(run);
      const promise = mapPlotJobs({
        jobs: jobs.slice(0, 2),
        run: fallback,
        createWorker: () => new ProgressWorker() as unknown as Worker,
        helperTimeoutMs: 100,
      });
      await vi.advanceTimersByTimeAsync(200);
      await expect(promise).resolves.toEqual(expected.slice(0, 2));
      expect(FakeWorker.created).toBe(2);
      expect(fallback).not.toHaveBeenCalled();
      expect(FakeWorker.live).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
