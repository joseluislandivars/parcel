import { describe, expect, it } from "vitest";
import { runParcel } from "@/lib/pipeline";
import { measureGrid } from "@/lib/grid";
import { recenterField } from "@/lib/recenter";
import { chooseOverview, levelResolution, sampleRaster } from "@/lib/raster";
import { trial } from "./athalassa";

describe("overview selection", () => {
  it("picks the closest real overview that is not coarser than the request", async () => {
    const { masked } = await import("./athalassa");
    const { openRaster } = await import("@/lib/raster");
    const session = await openRaster(masked());
    const images = session.images;
    expect(images.length).toBeGreaterThan(1);
    const native = levelResolution(images[0]);
    const coarser = levelResolution(images[1]);
    expect(levelResolution(chooseOverview(images, native))).toBeCloseTo(native);
    expect(levelResolution(chooseOverview(images, (native + coarser) / 2))).toBeCloseTo(native);
    expect(levelResolution(chooseOverview(images, coarser))).toBeCloseTo(coarser);
  });

  it("matches full-grid fitting on real plot windows", async () => {
    const { rgb, dsm, params, boundary } = trial();
    const labels = new Set<string>();
    const result = await runParcel({
      boundaryName: "plots.geojson",
      boundary,
      rgb,
      dsm,
      params,
    }, (pct, label) => {
      expect(pct).toBeGreaterThanOrEqual(0);
      expect(pct).toBeLessThanOrEqual(100);
      labels.add(label);
    });
    expect(labels.has("Reading the orthomosaic")).toBe(true);
    expect(labels.has("Fitting plot edges")).toBe(true);
    expect(labels.has("Preparing results")).toBe(true);
    const grid = measureGrid(result.boundary.plots, params.res, params.search + 3);
    const planes = (await sampleRaster(rgb, grid, [0, 1, 2], true, { maskAlpha: true })) as Uint8Array[];
    const [heightBand] = (await sampleRaster(dsm, grid, [0], false)) as Float32Array[];
    const fitted = recenterField({
      plots: result.boundary.plots,
      rgb: [planes[0], planes[1], planes[2]],
      dsm: heightBand,
      dtm: null,
      grid,
      params,
      metrePerUnit: 1,
      rowFilter: null,
    });
    expect(result.shifts).toHaveLength(fitted.shifts.length);
    for (const shiftOut of result.shifts) {
      const reference = fitted.shifts.find((item) => item.id === shiftOut.id);
      expect(reference).toBeTruthy();
      expect(Math.abs(shiftOut.dx - reference!.dx)).toBeLessThan(0.05);
      expect(Math.abs(shiftOut.dy - reference!.dy)).toBeLessThan(0.05);
    }
    expect(result.grid.res).toBeCloseTo(params.res);
    expect(result.preview.rgb.length).toBe(result.preview.width * result.preview.height * 3);
  });
});
