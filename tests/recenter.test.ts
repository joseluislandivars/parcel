import { describe, expect, it } from "vitest";
import { correlateShift, phaseShift } from "@/lib/signal";
import { runParcel } from "@/lib/pipeline";
import { layer, trial } from "./athalassa";

describe("alignment primitives", () => {
  it("finds a template shift in pixels", () => {
    const w = 64;
    const h = 48;
    const feature = new Float32Array(w * h);
    const template = new Float32Array(w * h);
    for (let y = 12; y < 24; y++) {
      for (let x = 10; x < 22; x++) template[y * w + x] = 1;
    }
    for (let y = 12 - 2; y < 24 - 2; y++) {
      for (let x = 10 + 4; x < 22 + 4; x++) feature[y * w + x] = 1;
    }
    const shift = correlateShift(feature, template, w, h, 8);
    expect(shift.dx).toBeGreaterThan(3.2);
    expect(shift.dx).toBeLessThan(4.8);
    expect(shift.dy).toBeGreaterThan(-2.8);
    expect(shift.dy).toBeLessThan(-1.2);
  });

  it("finds a phase shift that samples the moving raster onto the fixed one", () => {
    const w = 96;
    const h = 80;
    const fixed = new Float32Array(w * h);
    const moving = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const bump = Math.exp(-((x - 30) ** 2 + (y - 24) ** 2) / 18);
        fixed[y * w + x] = bump;
        const sx = x - 4;
        const sy = y - 3;
        moving[y * w + x] = sx >= 0 && sy >= 0 ? Math.exp(-((sx - 30) ** 2 + (sy - 24) ** 2) / 18) : 0;
      }
    }
    const shift = phaseShift(fixed, moving, w, h);
    expect(Math.abs(shift.dx + 4)).toBeLessThan(0.6);
    expect(Math.abs(shift.dy + 3)).toBeLessThan(0.6);
  });
});

it.each([true, false])("keeps plot IDs and finite shifts with supplied terrain %s", async terrain => {
  const input = trial();
  const dtm = terrain ? layer("public/sample/terrain.tif") : null;
  const result = await runParcel({ ...input, dtm });
  expect(result.shifts).toHaveLength(8);
  expect(result.shifts.map(s => s.id).sort()).toEqual(result.boundary.plots.map(p => p.id).sort());
  if (!terrain) expect(result.method).toBe("rolling");
  for (const s of result.shifts) {
    expect(s.shiftM).toBeCloseTo(Math.hypot(s.dx, s.dy), 5);
    expect(s.shiftM).toBeLessThanOrEqual(input.params.search);
  }
});
