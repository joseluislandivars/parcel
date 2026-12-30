import { expect, it } from "vitest";
import { dft1, phaseCrossCorrelation } from "@/lib/v3";
import { gridWorkers } from "@/lib/plot-pool";

it("keeps large row grids from multiplying memory across all cores", () => {
  const jobs = Array.from({length: 8}, () => ({cells: 3_000_000}));
  expect(gridWorkers(jobs, {cores: 8, memory: 8})).toBe(3);
  expect(gridWorkers(jobs, {cores: 8})).toBe(2);
  expect(gridWorkers(jobs, {cores: 8, memory: 4})).toBe(1);
});

it.each([7, 16, 36, 257])("matches a direct complex DFT and round trips length %i", n => {
  const a = Float64Array.from({length:n}, (_, i) => Math.cos(i * 0.71));
  const b = Float64Array.from(a, (_, i) => Math.sin(i * 0.11));
  const r = a.slice(), s = b.slice();
  dft1(r,s,false);
  for (let k = 0; k < n; k++) {
    let x = 0, y = 0;
    for (let i = 0; i < n; i++) {
      const t = -2 * Math.PI * k * i / n;
      x += a[i] * Math.cos(t) - b[i] * Math.sin(t);
      y += a[i] * Math.sin(t) + b[i] * Math.cos(t);
    }
    expect(r[k]).toBeCloseTo(x, 8);
    expect(s[k]).toBeCloseTo(y, 8);
  }
  dft1(r,s,true);
  for (let i = 0; i < n; i++) {
    expect(r[i]).toBeCloseTo(a[i], 10);
    expect(s[i]).toBeCloseTo(b[i], 10);
  }
});

it("registers both axes on an odd-sized tile at tenth-pixel precision", () => {
  const h = 53, w = 71;
  const field = (dx: number,dy: number) => ({re: Float64Array.from({length:h*w}, (_,i) => {
    const x = (i % w - dx) * 2 * Math.PI / w;
    const y = (Math.floor(i/w) - dy) * 2 * Math.PI / h;
    return Math.sin(x) + Math.cos(y) + Math.sin(5*x + 3*y) + Math.cos(2*x - 7*y);
  })});
  const shift = phaseCrossCorrelation(field(0,0),field(2.3,-1.4),h,w);
  expect(shift.dx).toBeCloseTo(-2.3);
  expect(shift.dy).toBeCloseTo(1.4);
  expect(shift.err).toBeLessThan(1e-5);
});
