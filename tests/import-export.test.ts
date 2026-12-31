import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { parseBoundary, reprojectGeoJson } from "@/lib/boundary";
import { csvText, geojsonText, geopackageBlob, shapefileZip, xlsxBlob } from "@/lib/export";
import { cyprus } from "./cyprus";

describe("boundary import and export", () => {
  it("selects unique attributes and projects the Cyprus GeoJSON to the mosaic CRS", async () => {
    const { geojson, info } = await cyprus();
    const boundary = await parseBoundary("plots.geojson", new TextEncoder().encode(JSON.stringify(geojson)).buffer);
    expect(boundary.plots).toHaveLength(geojson.features.length);
    const projected = reprojectGeoJson(boundary, info.crs);
    expect(projected.plots[0].rings[0][0][0]).toBeGreaterThan(info.minX - 50);
    expect(projected.plots[0].rings[0][0][0]).toBeLessThan(info.maxX + 50);
    expect(JSON.parse(geojsonText(projected.plots, [], projected.crs)).features[0].properties.species_name).toBeTruthy();
  });

  it("retains colliding input columns across exported formats", async () => {
    const { plots, info } = await cyprus();
    const selected = plots.slice(0, 2).map((plot) => ({ ...plot, properties: { ...plot.properties, dx: 91, row: "original" } }));
    const shifts = selected.map((plot) => ({ id: plot.id, row: plot.row ?? 1, dx: 0.5, dy: 0, shiftM: 0.5, flag: "ok" }));
    const props = JSON.parse(geojsonText(selected, shifts, info.crs)).features[0].properties;
    expect(props).toMatchObject({ dx: 91, row: "original", parcel_dx: 0.5 });
    expect(csvText(shifts, selected)).toContain("parcel_dx");
    const xlsx = await JSZip.loadAsync(await (await xlsxBlob(shifts, selected)).arrayBuffer());
    const sheet = await xlsx.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(sheet).toContain(">parcel_dx<");
    const gpkg = await geopackageBlob(selected, shifts, info.crs);
    const g = await parseBoundary("plots.gpkg", await gpkg.arrayBuffer());
    expect(g.plots[0].properties).toMatchObject({ dx: 91, parcel_dx: 0.5 });
    const zip = await shapefileZip(selected, shifts, info.crs);
    const shp = await parseBoundary("plots.zip", await zip.arrayBuffer());
    expect(shp.plots[0].properties).toMatchObject({ dx: 91, parcel_dx: 0.5 });
  });

  it("keeps negative offsets numeric while escaping text", () => {
    const shifts = [{ id: "-A", row: 1, dx: -0.3, dy: -0.145, shiftM: 0.333, flag: "ok" }];
    expect(csvText(shifts).split("\n")[1]).toBe("'-A,1,-0.3,-0.145,0.333,ok");
  });

  it("escapes spreadsheet formulas in CSV cells", () => {
    const shifts = ["=1+1", "+x", "-x", "@x", "\tx", "safe"].map((id) => ({ id, row: 1, dx: 0, dy: 0, shiftM: 0, flag: "ok" }));
    const lines = csvText(shifts).split("\n").slice(1);
    expect(lines.map((line) => line.split(",")[0])).toEqual(["'=1+1", "'+x", "'-x", "'@x", "'\tx", "safe"]);
  });

  it("writes an Excel workbook with the same columns as the CSV", async () => {
    const shifts = [{ id: "A&B", row: 1, dx: -0.3, dy: -0.145, shiftM: 0.333, flag: "ok" }];
    const zip = await JSZip.loadAsync(await (await xlsxBlob(shifts)).arrayBuffer());
    const sheet = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(sheet).toContain(">plot_id<");
    expect(sheet).toContain("A&amp;B");
    expect(sheet).toContain("<v>-0.3</v>");
  });
});

it("exports feet in every format while keeping native Cyprus polygon coordinates", async () => {
  const { plots, info } = await cyprus();
  const plot = plots[0];
  const shifts = [{ id: plot.id, row: plot.row ?? 1, dx: 0.3048, dy: 0, shiftM: 0.3048, flag: "ok" }];
  const expected = { dx_ft: 1, dy_ft: 0, shift_ft: 1 };
  const rec = JSON.parse(geojsonText([plot], shifts, info.crs, "ft")).features[0];
  expect(rec.properties).toMatchObject(expected);
  expect(rec.geometry.coordinates[0][0][0]).toBeCloseTo(plot.rings[0][0][0] + 0.3048, 5);
  expect(csvText(shifts, [plot], "ft", info.crs)).toContain(",1,0,1,ok");
  for (const [name, blob] of [
    ["plots.gpkg", await geopackageBlob([plot], shifts, info.crs, "ft")],
    ["plots.zip", await shapefileZip([plot], shifts, info.crs, "ft")],
  ] as const) {
    const result = await parseBoundary(name, await blob.arrayBuffer());
    expect(result.plots[0].properties).toMatchObject(expected);
  }
});
