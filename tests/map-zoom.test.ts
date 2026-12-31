import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { MAX_RASTER_PIXEL_SCALE, maxZoomForRasterScale, rasterPixelScale, rasterResampling } from "@/lib/map-zoom";
import { readRasterInfo } from "@/lib/raster";

it("limits the Cyprus sample mosaic to 16 screen pixels per native pixel", async () => {
  const info = await readRasterInfo(new Blob([readFileSync("public/sample/mosaic.tif")]));
  expect(info.width).toBe(1616);
  expect(info.height).toBe(2957);

  const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [
    [0, 1], [1, 1], [1, 0], [0, 0],
  ];
  const project = ([x, y]: [number, number]) => ({ x: x * info.width, y: (1 - y) * info.height });
  const oneToOne = rasterPixelScale(project, coordinates, info);
  expect(oneToOne).toBeCloseTo(1, 8);
  expect(rasterResampling(oneToOne)).toBe("linear");
  expect(rasterResampling(oneToOne + 0.01)).toBe("nearest");

  const zoom = 18;
  const maxZoom = maxZoomForRasterScale(zoom, oneToOne);
  expect(maxZoom).toBeCloseTo(zoom + Math.log2(MAX_RASTER_PIXEL_SCALE), 8);
  expect(maxZoomForRasterScale(maxZoom, MAX_RASTER_PIXEL_SCALE)).toBeCloseTo(maxZoom, 8);
});
