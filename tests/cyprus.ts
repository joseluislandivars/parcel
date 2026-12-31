import { readFileSync } from "node:fs";
import { parseBoundary, reprojectGeoJson } from "@/lib/boundary";
import { readRasterInfo } from "@/lib/raster";
import { withRowCol } from "@/lib/v3";
import { layer } from "./athalassa";

export async function cyprus() {
  const rgb = layer("public/sample/mosaic.tif");
  const info = await readRasterInfo(rgb);
  const bytes = readFileSync("public/sample/plots.geojson");
  const parsed = await parseBoundary("plots.geojson", bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const boundary = reprojectGeoJson(parsed, info.crs);
  const plots = withRowCol(boundary.plots);
  return { rgb, info, boundary, plots, geojson: JSON.parse(bytes.toString("utf8")) as GeoJSON.FeatureCollection };
}
