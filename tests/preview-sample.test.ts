import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { samplePreviewRgb } from "@/lib/chunk";
import { openRaster, readRasterInfo, sampleRaster } from "@/lib/raster";

it("builds the result preview from one covering read and matches the previous sampler", async () => {
  const rgb = new Blob([readFileSync("public/sample/mosaic.tif")]);
  const info = await readRasterInfo(rgb);
  const frame = {
    originX: info.minX,
    originY: info.maxY,
    res: 0.05,
    width: Math.ceil((info.maxX - info.minX) / 0.05),
    height: Math.ceil((info.maxY - info.minY) / 0.05),
  };
  const previous = (await sampleRaster(rgb, frame, [0, 1, 2], true, { maskAlpha: true })) as Uint8Array[];
  const preview = await samplePreviewRgb(rgb, false, null, frame);
  expect(preview[0]).toEqual(previous[0]);
  expect(preview[1]).toEqual(previous[1]);
  expect(preview[2]).toEqual(previous[2]);
  const session = await openRaster(rgb);
  expect(session.images).toHaveLength(1);
});

it("reads a covering overview for a pyramided preview instead of the full-resolution image", async () => {
  const { masked } = await import("./athalassa");
  const rgb = masked();
  const session = await openRaster(rgb);
  expect(session.images.length).toBeGreaterThan(1);
  const info = await readRasterInfo(rgb);
  const grid = {
    originX: info.minX,
    originY: info.maxY,
    res: 0.2,
    width: 200,
    height: 360,
  };
  const { rasterProfile, resetRasterProfile, samplePreviewRaster } = await import("@/lib/raster");
  resetRasterProfile();
  await samplePreviewRaster(rgb, grid, [0, 1, 2], true, { maskAlpha: true, session });
  expect(rasterProfile.levels.at(-1)).toBeGreaterThan(info.resX * 1.5);
});
