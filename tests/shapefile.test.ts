import JSZip from "jszip";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertBoundaryFiles, parseBoundary, SHAPEFILE_ZIP_MESSAGE } from "@/lib/boundary";
import { crsFromParts, epsgFromWkt } from "@/lib/crs";
import { shapefileZip } from "@/lib/export";
import { cyprus } from "./cyprus";

const ESRI_UTM15 =
  'PROJCS["WGS_1984_UTM_Zone_15N",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-93.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';
const UTM15_WKT =
  'PROJCS["WGS 84 / UTM zone 15N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-93],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1],AUTHORITY["EPSG","32615"]]';

describe("zipped shapefile boundaries", () => {
  it("rejects loose shapefile components, including mixed drops", async () => {
    for (const ext of ["shp", "shx", "dbf", "prj", "cpg", "qmd", "qix", "sbn", "xml"]) {
      expect(() => assertBoundaryFiles([{ name: `TeSt.${ext.toUpperCase()}` }])).toThrow(SHAPEFILE_ZIP_MESSAGE);
      await expect(parseBoundary(`test.${ext}`, new ArrayBuffer(0))).rejects.toThrow(SHAPEFILE_ZIP_MESSAGE);
      expect(() => assertBoundaryFiles([{ name: "valid.zip" }, { name: `test.${ext}` }])).toThrow(SHAPEFILE_ZIP_MESSAGE);
    }
    for (const name of ["test.zip", "test.geojson", "test.json", "test.gpkg"]) expect(() => assertBoundaryFiles([{ name }])).not.toThrow();
  });

  it("keeps Cyprus plot coordinates when the zip has the mosaic CRS", async () => {
    const { plots, info } = await cyprus();
    const selected = plots.slice(0, 2);
    const blob = await shapefileZip(selected, [], info.crs);
    const parsed = await parseBoundary("plots.zip", await blob.arrayBuffer());
    expect(parsed.crs.geographic).toBe(false);
    expect(parsed.plots.map((plot) => plot.id)).toEqual(selected.map((plot) => plot.id));
    expect(parsed.plots[0].rings[0][0][0]).toBeCloseTo(selected[0].rings[0][0][0], 3);
  });

  it("recognises an ESRI-style UTM .prj that has no EPSG authority", () => {
    expect(epsgFromWkt(ESRI_UTM15)).toBe(32615);
    expect(epsgFromWkt('PROJCS["WGS_1984_UTM_Zone_33S",GEOGCS["x"]]')).toBe(32733);
    expect(epsgFromWkt('PROJCS["NAD_1983_UTM_Zone_14N",GEOGCS["x"]]')).toBe(26914);
    expect(epsgFromWkt('PROJCS["NAD_1983_StatePlane_Texas_Central_FIPS_4203_Feet",GEOGCS["x"]]')).toBeNull();
  });

  it("matches mixed-case sidecars by shapefile basename and ignores extras", async () => {
    const { plots, info } = await cyprus();
    const source = await JSZip.loadAsync(await (await shapefileZip(plots.slice(0, 1), [], info.crs)).arrayBuffer());
    const zip = new JSZip();
    for (const extension of ["shp", "shx", "dbf", "prj", "cpg"]) {
      const entry = source.file(`plots_recentered.${extension}`);
      if (entry) zip.file(`TEST.${extension.toUpperCase()}`, await entry.async("uint8array"));
    }
    for (const ext of ["qmd", "qix", "sbn", "xml"]) zip.file(`test.${ext}`, "metadata");
    const parsed = await parseBoundary("test.zip", await zip.generateAsync({ type: "arraybuffer" }));
    expect(parsed.crs.geographic).toBe(false);
    expect(parsed.plots[0].rings[0][0][0]).toBeCloseTo(plots[0].rings[0][0][0], 3);
  });

  it("infers UTM from projection parameters and keeps nested authorities out of the result", () => {
    const unnamed = ESRI_UTM15.replace("WGS_1984_UTM_Zone_15N", "custom");
    expect(epsgFromWkt(unnamed)).toBe(32615);
    expect(epsgFromWkt(ESRI_UTM15.replace("Scale_Factor\",0.9996", "Scale_Factor\",1.0"))).toBeNull();
    expect(epsgFromWkt(unnamed.replace("False_Northing\",0.0", "False_Northing\",10000000.0"))).toBe(32715);
    expect(epsgFromWkt(unnamed.replaceAll("WGS_1984", "North_American_1983"))).toBe(26915);
    expect(epsgFromWkt(unnamed.replace("SPHEROID[\"WGS_1984\",6378137.0,298.257223563]", "SPHEROID[\"WGS_1984\",6378137.0,298.257223563,AUTHORITY[\"EPSG\",\"7030\"]]"))).toBe(32615);
    expect(epsgFromWkt(UTM15_WKT)).toBe(32615);
  });

  it("reads OGC WKT2 and infers UTM without a root EPSG ID", async () => {
    const wkt = readFileSync("tests/fixtures/utm15-wkt2.prj", "utf8").trim();
    const withoutRoot = wkt.replace(/,ID\["EPSG",32615\]\]$/, "]");
    expect(epsgFromWkt(wkt)).toBe(32615);
    expect(epsgFromWkt(withoutRoot)).toBe(32615);
  });

  it("uses proj4js for NAD83 State Plane definitions", () => {
    const statePlane = 'PROJCS["NAD_1983_StatePlane_Texas_Central_FIPS_4203_Feet",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]],PROJECTION["Lambert_Conformal_Conic"],PARAMETER["False_Easting",2296583.333333333],PARAMETER["False_Northing",9842500],PARAMETER["Central_Meridian",-100.3333333333333],PARAMETER["Standard_Parallel_1",31.88333333333333],PARAMETER["Standard_Parallel_2",30.11666666666667],PARAMETER["Latitude_Of_Origin",29.66666666666667],UNIT["Foot_US",0.3048006096012192]]';
    const crs = crsFromParts(epsgFromWkt(statePlane), statePlane);
    expect(crs.epsg).toBe(2277);
    expect(crs.proj4).toContain("+proj=lcc");
    expect(crsFromParts(2277, null).proj4).toContain("+proj=lcc");
    expect(crsFromParts(2277, null).unit).toBe("us-ft");
    expect(epsgFromWkt(statePlane.replace("Central_Meridian\",-100.3333333333333", "Central_Meridian\",-101"))).toBeNull();
    expect(crs.unit).toBe("us-ft");
    expect(crsFromParts(null, statePlane.replace("Foot_US\",0.3048006096012192", "Foot\",0.3048")).unit).toBe("ft");
  });

  it("keeps lon/lat coordinates from the Cyprus GeoJSON", async () => {
    const { geojson } = await cyprus();
    const parsed = await parseBoundary("plots.geojson", new TextEncoder().encode(JSON.stringify(geojson)).buffer);
    expect(parsed.crs.geographic).toBe(true);
    const ring = geojson.features[0].geometry.type === "Polygon" ? geojson.features[0].geometry.coordinates[0][0] : [0, 0];
    expect(parsed.plots[0].rings[0][0][0]).toBeCloseTo(ring[0], 6);
  });

  it("reads back a zip that Parcel exported from Cyprus plots", async () => {
    const { plots, info } = await cyprus();
    const blob = await shapefileZip(plots.slice(0, 1), [], crsFromParts(info.crs.epsg, null));
    const parsed = await parseBoundary("out.zip", await blob.arrayBuffer());
    expect(parsed.crs.epsg).toBe(info.crs.epsg);
    expect(parsed.plots[0].rings[0][0][0]).toBeCloseTo(plots[0].rings[0][0][0], 3);
  });

  it("uses unique Cyprus plot ids when species names repeat", async () => {
    const { plots, info } = await cyprus();
    const blob = await shapefileZip(plots, [], info.crs);
    const parsed = await parseBoundary("plot_boundary.zip", await blob.arrayBuffer());
    expect(parsed.plots).toHaveLength(plots.length);
    expect(new Set(parsed.plots.map((plot) => plot.id)).size).toBe(plots.length);
  });
});
