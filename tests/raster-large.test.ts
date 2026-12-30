import { expect, it } from "vitest";
import { masked } from "./athalassa";
import { openRaster, rasterProfile, readRasterInfo, resetRasterProfile, sampleRaster } from "@/lib/raster";

it("chooses a real overview, reuses tiles and agrees within a requested region", async () => {
  const file = masked();
  const session = await openRaster(file);
  const info = await readRasterInfo(file);
  const grid = { originX: info.minX, originY: info.maxY, res: 0.08, width: 350, height: 640 };
  resetRasterProfile();
  const [full] = await sampleRaster(file, grid, [0], false, { session });
  const decoded = rasterProfile.tileDecodes;
  expect(decoded).toBeGreaterThan(0);
  expect(rasterProfile.levels.at(-1)).toBeCloseTo(info.resX * 2, 3);
  const regions = [{ minX: info.minX + 5, maxX: info.minX + 20, minY: info.maxY - 40, maxY: info.maxY - 10 }];
  const [part] = await sampleRaster(file, grid, [0], false, { session, regions });
  expect(rasterProfile.tileDecodes).toBe(decoded);
  expect(rasterProfile.tileHits).toBeGreaterThan(0);
  expect(full.some(v => v > 0)).toBe(true);
  for (let row = 126; row < 499; row++) {
    const start = row * grid.width;
    expect(part.subarray(start + 63, start + 249).every((v, i) =>
      Object.is(v, full[start + 63 + i]))).toBe(true);
  }
});
