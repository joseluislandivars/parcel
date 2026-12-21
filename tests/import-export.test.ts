import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { parseBoundary, reprojectGeoJson } from "@/lib/boundary";
import { crsFromParts } from "@/lib/crs";
import { csvText, geojsonText, geopackageBlob, shapefileZip, xlsxBlob } from "@/lib/export";

const source = { type: "FeatureCollection", crs: { type: "name", properties: { name: "urn:ogc:def:crs:OGC:1.3:CRS84" } }, features: [
  { type: "Feature", properties: { cultivar: "same", fid: 7, note: "hello" }, geometry: { type: "Polygon", coordinates: [[[-93,30],[-92.9999,30],[-92.9999,30.0001],[-93,30]]] } },
  { type: "Feature", properties: { cultivar: "same", fid: 8, note: "world" }, geometry: { type: "Polygon", coordinates: [[[-92.999,30],[-92.9989,30],[-92.9989,30.0001],[-92.999,30]]] } },
] };

describe("boundary import and export", () => {
  it("selects unique attributes and projects CRS84 to the mosaic CRS", async () => {
    const boundary = await parseBoundary("plots.geojson", new TextEncoder().encode(JSON.stringify(source)).buffer);
    expect(boundary.plots.map((plot) => plot.id)).toEqual(["7", "8"]);
    const projected = reprojectGeoJson(boundary, crsFromParts(32615, null));
    expect(projected.plots[0].rings[0][0][0]).toBeCloseTo(500000, 0);
    expect(JSON.parse(geojsonText(projected.plots, [], projected.crs)).features[0].properties.note).toBe("hello");
    expect(() => reprojectGeoJson(boundary, crsFromParts(12345, null))).toThrow("Could not reproject");
  });
  it("retains colliding input columns across exported formats", async () => {
    const boundary = await parseBoundary("plots.geojson", new TextEncoder().encode(JSON.stringify(source)).buffer);
    const plots = boundary.plots.map((plot) => ({ ...plot, properties: { ...plot.properties, dx: 91, row: "original" } }));
    const shifts = plots.map((plot) => ({ id: plot.id, row: 2, dx: 0.5, dy: 0, shiftM: 0.5, flag: "ok" }));
    const crs = crsFromParts(4326, null);
    const props = JSON.parse(geojsonText(plots, shifts, crs)).features[0].properties;
    expect(props).toMatchObject({ dx: 91, row: "original", parcel_dx: 0.5, parcel_row: 2 });
    expect(csvText(shifts, plots)).toContain("cultivar,fid,note,dx,row,plot_id,parcel_row,parcel_dx");
    const xlsx = await JSZip.loadAsync(await (await xlsxBlob(shifts, plots)).arrayBuffer());
    const sheet = await xlsx.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(sheet).toContain(">cultivar<");
    expect(sheet).toContain(">parcel_dx<");
    expect(sheet).toContain("<v>0.5</v>");
    const gpkg = await geopackageBlob(plots, shifts, crs);
    const g = await parseBoundary("plots.gpkg", await gpkg.arrayBuffer());
    expect(g.plots[0].properties).toMatchObject({ dx: 91, row: "original", parcel_dx: 0.5, parcel_row: 2 });
    const zip = await shapefileZip(plots, shifts, crs);
    const shp = await parseBoundary("plots.zip", await zip.arrayBuffer());
    expect(shp.plots[0].properties).toMatchObject({ dx: 91, row: "original", parcel_dx: 0.5, parcel_row: 2 });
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
    expect(Object.keys(zip.files).sort()).toEqual([
      "[Content_Types].xml",
      "_rels/",
      "_rels/.rels",
      "xl/",
      "xl/_rels/",
      "xl/_rels/workbook.xml.rels",
      "xl/workbook.xml",
      "xl/worksheets/",
      "xl/worksheets/sheet1.xml",
    ].sort());
    const sheet = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(sheet).toContain(">plot_id<");
    expect(sheet).toContain(">shift_m<");
    expect(sheet).toContain("A&amp;B");
    expect(sheet).toContain("<v>-0.3</v>");
    expect(sheet).toContain("<v>0.333</v>");
    expect(await zip.file("xl/workbook.xml")!.async("string")).toContain('name="Plots"');
  });
});

it("exports feet in every format while keeping native polygon coordinates", async () => {
  const plots = [{ id: "A", rings: [[[1, 1], [4, 1], [4, 3], [1, 1]]] }] as import("@/lib/types").Plot[];
  const shifts = [{ id: "A", row: 1, dx: 0.3048, dy: 0, shiftM: 0.3048, flag: "ok" }];
  const crs = crsFromParts(32615, null);
  const expected = { dx_ft: 1, dy_ft: 0, shift_ft: 1 };
  const rec = JSON.parse(geojsonText(plots, shifts, crs, "ft")).features[0];
  expect(rec.properties).toMatchObject(expected);
  expect(rec.geometry.coordinates[0][0]).toEqual([1.3048, 1]);
  expect(csvText(shifts, plots, "ft", crs)).toContain("dx_ft,dy_ft,shift_ft,flag\nA,1,1,0,1,ok");
  const workbook = await JSZip.loadAsync(await (await xlsxBlob(shifts, plots, "ft", crs)).arrayBuffer());
  expect(await workbook.file("xl/worksheets/sheet1.xml")!.async("string")).toContain("shift_ft");
  for (const [name, blob] of [
    ["plots.gpkg", await geopackageBlob(plots, shifts, crs, "ft")],
    ["plots.zip", await shapefileZip(plots, shifts, crs, "ft")],
  ] as const) {
    const result = await parseBoundary(name, await blob.arrayBuffer());
    expect(result.plots[0].properties).toMatchObject(expected);
  }
  expect(csvText([{ ...shifts[0], dx: 1 }], plots, "ft", { ...crs, unit: "ft" })).toContain("A,1,1,0,1,ok");
});
