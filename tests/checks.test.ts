import { describe, expect, it } from "vitest";
import { parseBoundary } from "@/lib/boundary";
import { assertLayers, parseRows } from "@/lib/checks";
import { crsFromParts } from "@/lib/crs";
import { geopackageBlob, geojsonText } from "@/lib/export";
import { ParcelError, type PlotShift } from "@/lib/types";
import { cyprus } from "./cyprus";

describe("checks", () => {
  it("blocks a missing boundary CRS and a plot outside the Cyprus mosaic", async () => {
    const { info, plots } = await cyprus();
    expect(() => assertLayers(crsFromParts(null, null), info, info, null, plots)).toThrow(ParcelError);
    const outside = plots.map((plot) => ({
      ...plot,
      rings: plot.rings.map((ring) => ring.map(([x, y]) => [x + 1e6, y + 1e6])),
    }));
    expect(() => assertLayers(info.crs, info, info, null, outside)).toThrow(/outside the orthomosaic/);
  });

  it("warns when the Cyprus orthomosaic is coarser than typical", async () => {
    const { info, plots } = await cyprus();
    const warnings = assertLayers(info.crs, { ...info, resX: 0.08 }, info, null, plots);
    expect(warnings.some((warning) => warning.code === "gsd-ortho")).toBe(true);
  });

  it("numbers plots when every id column repeats, and rejects a self-crossing Cyprus ring", async () => {
    const { geojson, info } = await cyprus();
    const dup = {
      type: "FeatureCollection",
      features: geojson.features.slice(0, 2).map((feature) => ({
        ...feature,
        properties: Object.fromEntries(Object.keys(feature.properties ?? {}).map((key) => [key, "9"])),
      })),
    };
    const parsed = await parseBoundary("plots.geojson", new TextEncoder().encode(JSON.stringify(dup)).buffer);
    expect(parsed.plots.map((plot) => plot.id)).toEqual(["1", "2"]);
    const ring = geojson.features[0].geometry.type === "Polygon" ? geojson.features[0].geometry.coordinates[0] : [];
    const bowtie = {
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        properties: { plot_id: "a" },
        geometry: { type: "Polygon", coordinates: [[ring[0], ring[2], ring[1], ring[3], ring[0]]] },
      }],
    };
    await expect(parseBoundary("plots.geojson", new TextEncoder().encode(JSON.stringify(bowtie)).buffer)).rejects.toThrow(/crosses itself/);
    void info;
  });

  it("reads a row subset and round-trips a GeoPackage of Cyprus plots", async () => {
    const { plots, info } = await cyprus();
    expect([...parseRows("2, 4-5")!]).toEqual([2, 4, 5]);
    const plot = plots[0];
    const shifts: PlotShift[] = [{ id: plot.id, row: plot.row ?? 1, dx: 0.2, dy: -0.1, shiftM: 0.224, flag: "ok" }];
    const blob = await geopackageBlob([plot], shifts, info.crs);
    const back = await parseBoundary("plots.gpkg", await blob.arrayBuffer());
    expect(back.plots).toHaveLength(1);
    expect(back.plots[0].rings[0][0][0]).toBeCloseTo(plot.rings[0][0][0] + 0.2, 2);
    expect(geojsonText([plot], shifts, info.crs)).toContain(String(info.crs.epsg));
  });
});
