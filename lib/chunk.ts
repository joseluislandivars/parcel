import { describeBands, type BandRoles } from "@/lib/bands";
import { GridTooLargeError, MAX_GRID_CELLS, minimumGridResolution } from "@/lib/grid";
import { boundsOf } from "@/lib/geometry";
import { recenterField } from "@/lib/recenter";
import { openRaster, plotRegions, samplePreviewRaster, sampleRaster, type RasterSession, type Region } from "@/lib/raster";
import { stretchToBytes } from "@/lib/stretch";
import { ParcelError, type Grid, type Params, type Plot, type PlotShift, type ChmMethod } from "@/lib/types";

export type ChunkRequest = {
  rows: number[];
  plots: Plot[];
  frame: Grid;
  rgb: Blob;
  multi: boolean;
  bands: BandRoles | null;
  dsm: Blob;
  chm: Blob | null;
  dtm: Blob | null;
  params: Params;
  metrePerUnit: number;
};

export type ChunkResult = {
  shifts: PlotShift[];
  baseline?: PlotShift[];
  method: ChmMethod;
  alleyMedian: number;
  canopyMedian: number;
};

/** Row window on the same pixel phase as the full-field grid. */
export function snappedGrid(plots: Plot[], frame: Grid, margin: number, metresPerUnit: number): Grid {
  const box = boundsOf(plots);
  const col0 = Math.floor((box.minX - margin - frame.originX) / frame.res);
  const col1 = Math.ceil((box.maxX + margin - frame.originX) / frame.res);
  const row0 = Math.floor((frame.originY - (box.maxY + margin)) / frame.res);
  const row1 = Math.ceil((frame.originY - (box.minY - margin)) / frame.res);
  const width = col1 - col0;
  const height = row1 - row0;
  if (width < 2 || height < 2) throw new ParcelError("The plots do not cover any ground.");
  if (width * height > MAX_GRID_CELLS) throw new GridTooLargeError(minimumGridResolution(plots, margin) * metresPerUnit);
  return { originX: frame.originX + col0 * frame.res, originY: frame.originY - row0 * frame.res, res: frame.res, width, height };
}

export async function sampleFieldRgb(rgb: Blob, multi: boolean, bands: BandRoles | null, grid: Grid, regions?: Region[], session?: RasterSession) {
  const sampled = session ? { session, regions, maskAlpha: true as const } : { regions, maskAlpha: true as const };
  if (multi) {
    if (!bands || [bands.red, bands.green, bands.blue].some((band) => !Number.isInteger(band) || band < 0)) throw new ParcelError("Choose which bands are red, green and blue.");
    const planes = (await sampleRaster(rgb, grid, [bands.red, bands.green, bands.blue], false, sampled)) as Float32Array[];
    return stretchToBytes(planes);
  }
  const planes = (await sampleRaster(rgb, grid, [0, 1, 2], true, sampled)) as Uint8Array[];
  return [
    planes[0],
    planes[Math.min(1, planes.length - 1)] ?? planes[0],
    planes[Math.min(2, planes.length - 1)] ?? planes[0],
  ] as [Uint8Array, Uint8Array, Uint8Array];
}

/** Result preview. Same RGB bytes as a full-window sample, without re-reading plot tiles. */
export async function samplePreviewRgb(rgb: Blob, multi: boolean, bands: BandRoles | null, grid: Grid) {
  const session = await openRaster(rgb);
  if (multi) {
    if (!bands || [bands.red, bands.green, bands.blue].some((band) => !Number.isInteger(band) || band < 0)) throw new ParcelError("Choose which bands are red, green and blue.");
    const planes = (await samplePreviewRaster(rgb, grid, [bands.red, bands.green, bands.blue], false, { maskAlpha: true, session })) as Float32Array[];
    return stretchToBytes(planes);
  }
  const planes = (await samplePreviewRaster(rgb, grid, [0, 1, 2], true, { maskAlpha: true, session })) as Uint8Array[];
  return [
    planes[0],
    planes[Math.min(1, planes.length - 1)] ?? planes[0],
    planes[Math.min(2, planes.length - 1)] ?? planes[0],
  ] as [Uint8Array, Uint8Array, Uint8Array];
}

// One pool belongs to one field run. Each worker handles its jobs serially,
// so adjacent rows can reuse decoded tiles without transferring raster arrays.
type Layer = "rgb" | "dsm" | "chm" | "dtm";
export function rowSessions() {
  const sessions = new Map<Layer, Promise<RasterSession>>();
  return (layer: Layer, blob: Blob) => {
    let session = sessions.get(layer);
    if (!session) {
      // At most 96 MiB of retained tiles per worker across all four layers.
      const mib = layer === "rgb" ? 40 : layer === "dsm" ? 24 : 16;
      session = openRaster(blob, mib * 1024 * 1024);
      sessions.set(layer, session);
    }
    return session;
  };
}

export async function runChunk(
  request: ChunkRequest,
  onPhase?: (label: string) => void,
  onPlot?: (done: number, total: number) => void,
  session = rowSessions(),
): Promise<ChunkResult> {
  const wanted = new Set(request.rows);
  const targets = request.plots.filter((plot) => wanted.has(plot.row ?? 1));
  const margin = (request.params.search + 3) / request.metrePerUnit;
  const grid = snappedGrid(targets, request.frame, margin, request.metrePerUnit);
  const regions = plotRegions(targets, margin);
  onPhase?.("Reading the orthomosaic");
  const rgbSession = await session("rgb", request.rgb);
  const roles = request.bands;
  let rgb: [Uint8Array, Uint8Array, Uint8Array];
  let spectral: { nir: Float32Array; red: Float32Array; rededge: Float32Array | null } | null = null;
  if (request.multi) {
    if (!roles || [roles.red, roles.green, roles.blue].some((band) => !Number.isInteger(band) || band < 0)) throw new ParcelError("Choose which bands are red, green and blue.");
    if (new Set([roles.red, roles.green, roles.blue]).size < 3) throw new ParcelError("Red, green and blue need three different bands.");
    const samples = [roles.red, roles.green, roles.blue];
    if (roles.nir != null) samples.push(roles.nir);
    if (roles.rededge != null) samples.push(roles.rededge);
    const planes = (await sampleRaster(request.rgb, grid, samples, false, { maskAlpha: true, regions, session: rgbSession })) as Float32Array[];
    rgb = stretchToBytes(planes.slice(0, 3));
    if (roles.nir != null) {
      let cursor = 3;
      const nir = planes[cursor++];
      const rededge = roles.rededge != null ? planes[cursor] : null;
      spectral = { nir, red: planes[0], rededge };
    }
  } else {
    rgb = await sampleFieldRgb(request.rgb, false, null, grid, regions, rgbSession);
    if (roles?.nir != null) {
      const samples = [roles.nir, roles.red];
      if (roles.rededge != null) samples.push(roles.rededge);
      const planes = (await sampleRaster(request.rgb, grid, samples, false, { maskAlpha: true, regions, session: rgbSession })) as Float32Array[];
      spectral = { nir: planes[0], red: planes[1], rededge: roles.rededge != null ? planes[2] : null };
    }
  }
  onPhase?.("Reading the DSM");
  const dsm = ((await sampleRaster(request.dsm, grid, [0], false, { regions, session: await session("dsm", request.dsm) })) as Float32Array[])[0];
  let dtm: Float32Array | null = null;
  if (request.dtm) {
    onPhase?.("Reading the DTM");
    dtm = ((await sampleRaster(request.dtm, grid, [0], false, { regions, session: await session("dtm", request.dtm) })) as Float32Array[])[0];
  }
  const chm = request.chm ? ((await sampleRaster(request.chm, grid, [0], false, { regions, session: await session("chm", request.chm) })) as Float32Array[])[0] : null;
  const fitted = recenterField({
    plots: request.plots,
    rgb,
    spectral,
    dsm,
    chm,
    dtm,
    grid,
    params: request.params,
    metrePerUnit: request.metrePerUnit,
    rowFilter: wanted,
    protect: false,
    onPlot,
    onProgress: (_pct, label) => onPhase?.(label),
  });
  return { shifts: fitted.shifts, baseline: fitted.baseline, method: fitted.method, alleyMedian: fitted.alleyMedian, canopyMedian: fitted.canopyMedian };
}

/** Band roles for a chunk request. Validates multispectral choices the same way a full run does. */
export async function orthoRequest(rgb: Blob, bands: BandRoles | null) {
  const ortho = await describeBands(rgb);
  if (ortho.kind === "multi") {
    const roles = bands ?? ortho.roles;
    if (!roles || [roles.red, roles.green, roles.blue].some((band) => !Number.isInteger(band) || band < 0 || band >= ortho.count)) throw new ParcelError("Choose which bands are red, green and blue.");
    if (new Set([roles.red, roles.green, roles.blue]).size < 3) throw new ParcelError("Red, green and blue need three different bands.");
    return { multi: true, bands: roles };
  }
  return { multi: false, bands: bands ?? ortho.roles };
}
