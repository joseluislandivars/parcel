import { describe, expect, it } from "vitest";
import { correlateShift, phaseShift } from "@/lib/signal";
import { runParcel } from "@/lib/pipeline";
import { sampleRaster } from "@/lib/raster";
import { layer, trial } from "./athalassa";
import { cyprus } from "./cyprus";

async function mosaicWindow(width: number, height: number) {
  const { rgb, info } = await cyprus();
  const grid = { originX: info.minX, originY: info.maxY, res: info.resX, width, height };
  const [band] = (await sampleRaster(rgb, grid, [1], false)) as Float32Array[];
  return { band, width, height, res: info.resX };
}

function shiftWindow(src: Float32Array, width: number, height: number, dx: number, dy: number) {
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = x - dx;
      const sy = y - dy;
      out[y * width + x] = sx >= 0 && sy >= 0 && sx < width && sy < height ? src[sy * width + sx] : src[y * width + x];
    }
  }
  return out;
}

describe("alignment primitives", () => {
  it("finds a template shift in pixels on the Cyprus mosaic", async () => {
    const { band, width } = await mosaicWindow(64, 48);
    const template = band.slice();
    const feature = shiftWindow(band, 64, 48, 4, -2);
    const shift = correlateShift(feature, template, 64, 48, 8);
    expect(shift.dx).toBeGreaterThan(3.2);
    expect(shift.dx).toBeLessThan(4.8);
    expect(shift.dy).toBeGreaterThan(-2.8);
    expect(shift.dy).toBeLessThan(-1.2);
    void width;
  });

  it("finds a phase shift on a Cyprus mosaic window", async () => {
    const { band, width, height } = await mosaicWindow(96, 80);
    const moving = shiftWindow(band, width, height, 4, 3);
    const shift = phaseShift(band, moving, width, height);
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
