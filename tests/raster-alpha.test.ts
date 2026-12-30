import { fromArrayBuffer } from "geotiff";
import { expect, it } from "vitest";
import { readRasterInfo, sampleRaster } from "@/lib/raster";
import { masked } from "./athalassa";

it("respects the source plot mask in a native RGB window", async () => {
  const file = masked();
  const info = await readRasterInfo(file);
  const image = await (await fromArrayBuffer(await file.arrayBuffer())).getImage();
  const width = 256, height = 256;
  const bands = await image.readRasters({ window: [0, 0, width, height] });
  const grid = { originX: info.minX, originY: info.maxY, width, height, res: info.resX };
  const rgb = await sampleRaster(file, grid, [0, 1, 2], true, { maskAlpha: true });
  expect(bands[3]).toContain(255);
  expect(bands[3]).toContain(0);
  for (const band of [0, 1, 2]) {
    expect(rgb[band].every((v, i) => v === (bands[3][i] ? bands[band][i] : 0))).toBe(true);
  }
});
