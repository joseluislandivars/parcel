import { readFileSync } from "node:fs";
import { DEFAULT_PARAMS } from "@/lib/types";

export const layer = (path: string) => new Blob([Uint8Array.from(readFileSync(path))]);
export const masked = () => layer("tests/fixtures/trial.tif");

export function trial(count = 8) {
  const data = JSON.parse(readFileSync("public/sample/plots.geojson", "utf8"));
  data.features = data.features.slice(0, count);
  return {
    boundaryName: "plots.geojson",
    boundary: new TextEncoder().encode(JSON.stringify(data)).buffer,
    rgb: layer("public/sample/mosaic.tif"),
    dsm: layer("public/sample/surface.tif"),
    params: { ...DEFAULT_PARAMS, res: 0.05, search: 0.6 },
  };
}
