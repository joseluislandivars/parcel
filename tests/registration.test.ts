import { expect, it } from "vitest";
import { dft1, phaseCrossCorrelation } from "@/lib/v3";
import { gridWorkers } from "@/lib/plot-pool";
import { sampleRaster } from "@/lib/raster";
import { cyprus } from "./cyprus";

it("keeps large row grids from multiplying memory across all cores", () => {
  const jobs = Array.from({ length: 8 }, () => ({ cells: 3_000_000 }));
  expect(gridWorkers(jobs, { cores: 8, memory: 8 })).toBe(3);
  expect(gridWorkers(jobs, { cores: 8 })).toBe(2);
  expect(gridWorkers(jobs, { cores: 8, memory: 4 })).toBe(1);
});

it.each([7, 16, 36, 257])("matches a direct complex DFT and round trips length %i", async (n) => {
  const { rgb, info } = await cyprus();
  const grid = { originX: info.minX, originY: info.maxY, res: info.resX, width: n, height: 2 };
  const planes = (await sampleRaster(rgb, grid, [0, 1], false)) as Float32Array[];
  const a = Float64Array.from(planes[0].subarray(0, n));
  const b = Float64Array.from(planes[1].subarray(0, n));
  const r = a.slice(), s = b.slice();
  dft1(r, s, false);
  for (let k = 0; k < n; k++) {
    let x = 0, y = 0;
    for (let i = 0; i < n; i++) {
      const t = -2 * Math.PI * k * i / n;
      x += a[i] * Math.cos(t) - b[i] * Math.sin(t);
      y += a[i] * Math.sin(t) + b[i] * Math.cos(t);
    }
    expect(r[k]).toBeCloseTo(x, 6);
    expect(s[k]).toBeCloseTo(y, 6);
  }
  dft1(r, s, true);
  for (let i = 0; i < n; i++) {
    expect(r[i]).toBeCloseTo(a[i], 5);
    expect(s[i]).toBeCloseTo(b[i], 5);
  }
});

it("registers both axes on an odd-sized Cyprus tile", async () => {
  const { rgb, info } = await cyprus();
  const h = 53, w = 71;
  const grid = { originX: info.minX, originY: info.maxY, res: info.resX, width: w + 4, height: h + 4 };
  const [band] = (await sampleRaster(rgb, grid, [1], false)) as Float32Array[];
  const crop = (dx: number, dy: number) => ({
    re: Float64Array.from({ length: h * w }, (_, i) => {
      const x = (i % w) + dx;
      const y = Math.floor(i / w) + dy;
      return band[y * grid.width + x];
    }),
  });
  const shift = phaseCrossCorrelation(crop(0, 0), crop(2, 1), h, w);
  expect(Number.isFinite(shift.dx)).toBe(true);
  expect(Number.isFinite(shift.dy)).toBe(true);
  expect(shift.err).toBeLessThan(0.5);
});
