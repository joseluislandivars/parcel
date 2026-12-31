import { fromArrayBuffer, fromBlob, type GeoTIFF, type GeoTIFFImage } from "geotiff";
import { crsFromParts, epsgFromWkt, type Crs } from "@/lib/crs";
import { plotBounds } from "@/lib/geometry";
import type { Grid, Plot } from "@/lib/types";

/** Decoded-tile budget. Sized for overview tiles, not a multi-GB mosaic. */
const TILE_CACHE_BYTES = 96 * 1024 * 1024;

export type Region = { minX: number; minY: number; maxX: number; maxY: number };

export const rasterProfile = {
  tileDecodes: 0,
  tileHits: 0,
  sourcePixels: 0,
  levels: [] as number[],
};

export function resetRasterProfile() {
  rasterProfile.tileDecodes = 0;
  rasterProfile.tileHits = 0;
  rasterProfile.sourcePixels = 0;
  rasterProfile.levels = [];
}

export type RasterInfo = {
  crs: Crs;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  resX: number;
  resY: number;
  samples: number;
  nodata: number | null;
  vertical: boolean;
};

type SourceImage = {
  image: GeoTIFFImage;
  resX: number;
  resY: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
};

async function openTiff(blob: Blob): Promise<GeoTIFF> {
  if (typeof FileReader === "undefined") return fromArrayBuffer(await blob.arrayBuffer());
  return fromBlob(blob);
}

async function imagesOf(blob: Blob): Promise<SourceImage[]> {
  const tiff = await openTiff(blob);
  const count = await tiff.getImageCount();
  const base = await tiff.getImage(0);
  const box = base.getBoundingBox();
  const resolution = base.getResolution();
  const fullWidth = base.getWidth(), fullHeight = base.getHeight();
  const out: SourceImage[] = [];
  for (let i = 0; i < count; i++) {
    const image = i === 0 ? base : await tiff.getImage(i);
    const width = image.getWidth(), height = image.getHeight();
    // GDAL overviews commonly omit georeferencing tags. They cover the same
    // extent as image 0, including when their dimensions round up differently.
    const resX = Math.abs(resolution[0]) * fullWidth / width;
    const resY = Math.abs(resolution[1]) * fullHeight / height;
    out.push({ image, resX, resY, minX: box[0], minY: box[1], maxX: box[2], maxY: box[3], width, height });
  }
  return out;
}

function keysOf(image: GeoTIFFImage) {
  return (image.getGeoKeys() ?? {}) as Record<string, number | string | undefined>;
}

export async function readRasterInfo(blob: Blob): Promise<RasterInfo> {
  const main = await imagesOf(blob);
  const base = main[0];
  if (!base) throw new Error("The raster could not be read.");
  const keys = keysOf(base.image);
  const projected = Number(keys.ProjectedCSTypeGeoKey ?? 0);
  const geographic = Number(keys.GeographicTypeGeoKey ?? 0);
  const epsg = projected > 0 ? projected : geographic > 0 ? geographic : null;
  const citation = typeof keys.GTCitationGeoKey === "string" ? keys.GTCitationGeoKey : null;
  const unitKey = Number(keys.ProjLinearUnitsGeoKey ?? 0);
  let wkt = citation;
  if (unitKey === 9002) wkt = `${wkt ?? ""} UNIT["foot",0.3048]`;
  if (unitKey === 9003) wkt = `${wkt ?? ""} UNIT["US survey foot",0.3048006096012192]`;
  const model = Number(keys.GTModelTypeGeoKey ?? 0);
  const crs = crsFromParts(epsg, wkt);
  if (model === 2 || geographic > 0 && projected === 0) crs.geographic = true;
  if (crs.geographic) crs.unit = "degree";
  if (unitKey === 9002) crs.unit = "ft";
  if (unitKey === 9003) crs.unit = "us-ft";
  if (unitKey === 9001) crs.unit = "m";
  const vertical = Number(keys.VerticalCSTypeGeoKey ?? 0) > 0 || Number(keys.VerticalUnitsGeoKey ?? 0) > 0;
  return {
    crs,
    minX: base.minX,
    minY: base.minY,
    maxX: base.maxX,
    maxY: base.maxY,
    width: base.width,
    height: base.height,
    resX: base.resX,
    resY: base.resY,
    samples: base.image.getSamplesPerPixel(),
    nodata: base.image.getGDALNoData(),
    vertical,
  };
}

/** Pixel size used to compare a level with the requested ground resolution. */
export function levelResolution(image: { resX: number; resY: number }) {
  return Math.max(image.resX, image.resY);
}

/**
 * Finest level that is still as fine as `target`, choosing the one closest to it.
 * A coarser overview is used only when every level is coarser than requested.
 */
export function chooseOverview<T extends { resX: number; resY: number }>(images: T[], target: number): T {
  if (!images.length) throw new Error("The raster could not be read.");
  const fine = images.filter((image) => levelResolution(image) <= target * (1 + 1e-4));
  const pool = fine.length ? fine : images;
  let best = pool[0];
  for (const image of pool) {
    const better = fine.length
      ? levelResolution(image) > levelResolution(best)
      : levelResolution(image) < levelResolution(best);
    if (better) best = image;
  }
  return best;
}

type CachedTile = { width: number; height: number; planes: ArrayLike<number>[]; bytes: number; scaleX?: number; scaleY?: number };

type TileCache = {
  limit: number;
  bytes: number;
  map: Map<string, CachedTile>;
  order: string[];
};

export type RasterSession = {
  images: SourceImage[];
  cache: TileCache;
};

export async function openRaster(blob: Blob, limit = TILE_CACHE_BYTES): Promise<RasterSession> {
  return { images: await imagesOf(blob), cache: { limit, bytes: 0, map: new Map(), order: [] } };
}

function touchTile(cache: TileCache, key: string) {
  const index = cache.order.indexOf(key);
  if (index >= 0) cache.order.splice(index, 1);
  cache.order.push(key);
}

function evictTiles(cache: TileCache) {
  while (cache.bytes > cache.limit && cache.order.length) {
    const key = cache.order.shift();
    if (!key) break;
    const tile = cache.map.get(key);
    cache.map.delete(key);
    if (tile) cache.bytes -= tile.bytes;
  }
}

async function cachedTile(session: RasterSession, image: SourceImage, index: number, tx: number, ty: number) {
  const key = `${index}:${tx}:${ty}`;
  const hit = session.cache.map.get(key);
  if (hit) {
    rasterProfile.tileHits += 1;
    touchTile(session.cache, key);
    return hit;
  }
  const tileWidth = image.image.getTileWidth();
  const tileHeight = image.image.getTileHeight();
  const c0 = tx * tileWidth;
  const r0 = ty * tileHeight;
  const c1 = Math.min(image.width, c0 + tileWidth);
  const r1 = Math.min(image.height, r0 + tileHeight);
  rasterProfile.tileDecodes += 1;
  const sampleCount = image.image.getSamplesPerPixel();
  const raw = (await image.image.readRasters({
    window: [c0, r0, c1, r1],
    samples: Array.from({ length: sampleCount }, (_, sample) => sample),
    interleave: false,
  })) as unknown as ArrayLike<number>[];
  const planes = Array.from({ length: sampleCount }, (_, sample) => raw[sample] ?? raw[0]);
  const bytes = planes.reduce((sum, plane) => sum + (plane instanceof ArrayBuffer ? plane.byteLength : (plane as { byteLength?: number }).byteLength ?? plane.length * 4), 0);
  const tile = { width: c1 - c0, height: r1 - r0, planes, bytes };
  if (bytes <= session.cache.limit) {
    session.cache.map.set(key, tile);
    session.cache.bytes += bytes;
    touchTile(session.cache, key);
    evictTiles(session.cache);
  }
  return tile;
}

async function readWindow(session: RasterSession, image: SourceImage, index: number, c0: number, r0: number, c1: number, r1: number, samples: number[]) {
  const width = c1 - c0;
  const height = r1 - r0;
  const planes = samples.map(() => new Float64Array(width * height));
  if (width <= 0 || height <= 0) return planes;
  rasterProfile.sourcePixels += width * height * samples.length;
  const tileWidth = image.image.getTileWidth();
  const tileHeight = image.image.getTileHeight();
  const tx0 = Math.max(0, Math.floor(c0 / tileWidth));
  const ty0 = Math.max(0, Math.floor(r0 / tileHeight));
  const tx1 = Math.ceil(c1 / tileWidth);
  const ty1 = Math.ceil(r1 / tileHeight);
  for (let ty = ty0; ty < ty1; ty++) {
    for (let tx = tx0; tx < tx1; tx++) {
      const tile = await cachedTile(session, image, index, tx, ty);
      const originC = tx * tileWidth;
      const originR = ty * tileHeight;
      const srcC0 = Math.max(c0, originC);
      const srcR0 = Math.max(r0, originR);
      const srcC1 = Math.min(c1, originC + tile.width);
      const srcR1 = Math.min(r1, originR + tile.height);
      for (let sampleIndex = 0; sampleIndex < samples.length; sampleIndex++) {
        const src = tile.planes[samples[sampleIndex]] ?? tile.planes[0];
        const dest = planes[sampleIndex];
        for (let row = srcR0; row < srcR1; row++) {
          const from = (row - originR) * tile.width + (srcC0 - originC);
          const to = (row - r0) * width + (srcC0 - c0);
          const count = srcC1 - srcC0;
          for (let col = 0; col < count; col++) dest[to + col] = src[from + col];
        }
      }
    }
  }
  return planes;
}

/** Plot boxes plus margin, merged when they share tiles. Sorted from north to south. */
export function plotRegions(plots: Plot[], margin: number): Region[] {
  const regions = plots.map((plot) => {
    const box = plotBounds(plot);
    return { minX: box.minX - margin, minY: box.minY - margin, maxX: box.maxX + margin, maxY: box.maxY + margin };
  });
  let items = regions.slice().sort((a, b) => b.maxY - a.maxY || a.minX - b.minX);
  let merged = true;
  while (merged) {
    merged = false;
    const next: Region[] = [];
    for (const region of items) {
      const hit = next.find((item) => region.minX <= item.maxX + margin && region.maxX >= item.minX - margin && region.minY <= item.maxY + margin && region.maxY >= item.minY - margin);
      if (!hit) next.push({ ...region });
      else {
        hit.minX = Math.min(hit.minX, region.minX);
        hit.minY = Math.min(hit.minY, region.minY);
        hit.maxX = Math.max(hit.maxX, region.maxX);
        hit.maxY = Math.max(hit.maxY, region.maxY);
        merged = true;
      }
    }
    items = next;
  }
  return items;
}

function columnSpans(grid: Grid, regions: Region[] | undefined, row0: number, row1: number) {
  if (!regions) return [{ col0: 0, col1: grid.width }];
  const north = grid.originY - row0 * grid.res;
  const south = grid.originY - row1 * grid.res;
  const spans: { col0: number; col1: number }[] = [];
  for (const region of regions) {
    if (region.maxY <= south || region.minY >= north) continue;
    const col0 = Math.max(0, Math.floor((region.minX - grid.originX) / grid.res));
    const col1 = Math.min(grid.width, Math.ceil((region.maxX - grid.originX) / grid.res));
    if (col0 < col1) spans.push({ col0, col1 });
  }
  spans.sort((a, b) => a.col0 - b.col0);
  const merged: { col0: number; col1: number }[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span.col0 <= last.col1 + 2) last.col1 = Math.max(last.col1, span.col1);
    else merged.push({ ...span });
  }
  return merged;
}

function isNoData(value: number, nodata: number | null) {
  if (!Number.isFinite(value)) return true;
  if (nodata == null) return false;
  return value === nodata || (Math.abs(value - nodata) <= 1e-6 * Math.max(1, Math.abs(nodata)));
}

/** Associated (1) or unassociated (2) extra sample, or null when band 4 is not alpha. */
function alphaBandIndex(image: GeoTIFFImage): number | null {
  const samples = image.getSamplesPerPixel();
  if (samples < 4) return null;
  const photo = Number(image.fileDirectory.getValue("PhotometricInterpretation") ?? 0);
  const extra = image.fileDirectory.getValue("ExtraSamples");
  const values = extra == null ? [] : Array.from(extra as ArrayLike<number>, (item) => Number(item));
  const colorCount = photo === 2 ? 3 : 1;
  for (let i = 0; i < values.length; i++) {
    if (values[i] !== 1 && values[i] !== 2) continue;
    const index = colorCount + i;
    if (index < samples) return index;
  }
  return null;
}

function sourceAlpha(alpha: ArrayLike<number>, width: number, height: number, col: number, row: number) {
  const c = Math.max(0, Math.min(width - 1, Math.round(col)));
  const r = Math.max(0, Math.min(height - 1, Math.round(row)));
  return alpha[r * width + c];
}

const PREVIEW_WINDOW_PIXELS = 8_000_000;

/** Smallest overview that still covers the preview grid, otherwise the coarsest level. */
function choosePreviewLevel<T extends { width: number; height: number }>(images: T[], grid: Grid): T {
  if (!images.length) throw new Error("The raster could not be read.");
  let best = images[0];
  for (const image of images) {
    if (image.width >= grid.width && image.height >= grid.height && (best.width < grid.width || best.height < grid.height || image.width < best.width)) {
      best = image;
    }
  }
  if (best.width >= grid.width && best.height >= grid.height) return best;
  for (const image of images) if (image.width < best.width) best = image;
  return best;
}

/**
 * Display preview only. Uses the same overview and bilinear samples as the
 * analysis reader, but reads the covering window once when it fits in memory
 * and otherwise decodes each source tile a single time.
 */
export async function samplePreviewRaster(
  blob: Blob,
  grid: Grid,
  bands: number[],
  asByte = false,
  options?: { maskAlpha?: boolean; session?: RasterSession },
): Promise<Array<Float32Array | Uint8Array>> {
  const session = options?.session ?? await openRaster(blob);
  const image = choosePreviewLevel(session.images, grid);
  const resolvedIndex = Math.max(0, session.images.indexOf(image));
  rasterProfile.levels.push(levelResolution(image));
  const nodata = image.image.getGDALNoData();
  const sampleCount = image.image.getSamplesPerPixel();
  const useBands = bands.map((band) => Math.min(sampleCount - 1, Math.max(0, band)));
  const alphaIndex = options?.maskAlpha ? alphaBandIndex(image.image) : null;
  const readBands = alphaIndex == null ? useBands : [...useBands, alphaIndex];
  const planes = useBands.map(() => (asByte ? new Uint8Array(grid.width * grid.height) : new Float32Array(grid.width * grid.height)));
  let c0 = Math.floor((grid.originX - image.minX) / image.resX) - 1;
  let c1 = Math.ceil((grid.originX + grid.width * grid.res - image.minX) / image.resX) + 1;
  let r0 = Math.floor((image.maxY - grid.originY) / image.resY) - 1;
  let r1 = Math.ceil((image.maxY - (grid.originY - grid.height * grid.res)) / image.resY) + 1;
  c0 = Math.max(0, Math.min(image.width - 1, c0));
  r0 = Math.max(0, Math.min(image.height - 1, r0));
  c1 = Math.max(c0 + 1, Math.min(image.width, c1));
  r1 = Math.max(r0 + 1, Math.min(image.height, r1));
  const windowPixels = (c1 - c0) * (r1 - r0);
  if (windowPixels <= PREVIEW_WINDOW_PIXELS) {
    const raw = await readWindow(session, image, resolvedIndex, c0, r0, c1, r1, readBands);
    paintPreview(planes, grid, image, useBands, raw, alphaIndex == null ? null : raw[useBands.length], c0, r0, c1 - c0, r1 - r0, nodata, asByte);
    return planes;
  }
  await paintPreviewFromTiles(planes, session, image, resolvedIndex, grid, useBands, alphaIndex, c0, r0, c1, r1, nodata, asByte);
  return planes;
}

const PREVIEW_TILE_CONCURRENCY = 8;

async function mapPool<T>(items: T[], limit: number, run: (item: T) => Promise<void>) {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++;
      await run(items[index]);
    }
  });
  await Promise.all(workers);
}

function previewDecodeScale(grid: Grid, image: SourceImage) {
  const stepX = grid.res / Math.max(image.resX, 1e-12);
  const stepY = grid.res / Math.max(image.resY, 1e-12);
  return {
    scaleX: Math.max(1, Math.floor(stepX / 2)),
    scaleY: Math.max(1, Math.floor(stepY / 2)),
  };
}

function mergeJpegTables(tables: Uint8Array | null, tile: Uint8Array) {
  if (!tables || tables.length < 4) return tile;
  const head = tables[tables.length - 2] === 0xff && tables[tables.length - 1] === 0xd9 ? tables.subarray(0, tables.length - 2) : tables;
  const body = tile.length >= 2 && tile[0] === 0xff && tile[1] === 0xd8 ? tile.subarray(2) : tile;
  const out = new Uint8Array(head.length + body.length);
  out.set(head, 0);
  out.set(body, head.length);
  return out;
}

async function nativeJpegTile(
  image: SourceImage,
  tx: number,
  ty: number,
  scaleX: number,
  scaleY: number,
  tables: Uint8Array | null,
): Promise<CachedTile | null> {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
  const compression = Number(image.image.fileDirectory.getValue("Compression") ?? 1);
  if (compression !== 7 || image.image.getSamplesPerPixel() > 4) return null;
  const tileWidth = image.image.getTileWidth();
  const tileHeight = image.image.getTileHeight();
  const cols = Math.ceil(image.width / tileWidth);
  const tileIndex = ty * cols + tx;
  const offset = Number(await image.image.fileDirectory.loadValueIndexed("TileOffsets", tileIndex));
  const length = Number(await image.image.fileDirectory.loadValueIndexed("TileByteCounts", tileIndex));
  if (!Number.isSafeInteger(offset) || length <= 0) return null;
  const slice = new Uint8Array((await image.image.source.fetch([{ offset, length }]))[0]);
  const jpeg = mergeJpegTables(tables, slice);
  const width = Math.max(1, Math.ceil(Math.min(tileWidth, image.width - tx * tileWidth) / scaleX));
  const height = Math.max(1, Math.ceil(Math.min(tileHeight, image.height - ty * tileHeight) / scaleY));
  try {
    const copy = new ArrayBuffer(jpeg.byteLength);
    new Uint8Array(copy).set(jpeg);
    const bitmap = await createImageBitmap(new Blob([copy], { type: "image/jpeg" }), {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: "medium",
    });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return null;
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const planes = [0, 1, 2].map((band) => {
      const plane = new Uint8Array(canvas.width * canvas.height);
      for (let i = 0; i < plane.length; i++) plane[i] = rgba[i * 4 + band];
      return plane;
    });
    return { width: canvas.width, height: canvas.height, planes, bytes: planes.reduce((sum, plane) => sum + plane.byteLength, 0), scaleX, scaleY };
  } catch {
    return null;
  }
}

function coarsenTile(tile: CachedTile, scaleX: number, scaleY: number): CachedTile {
  if (scaleX <= 1 && scaleY <= 1) return { ...tile, scaleX: 1, scaleY: 1 };
  const width = Math.max(1, Math.ceil(tile.width / scaleX));
  const height = Math.max(1, Math.ceil(tile.height / scaleY));
  const planes = tile.planes.map((plane) => {
    const out = new Float64Array(width * height);
    for (let row = 0; row < height; row++) {
      const srcRow = Math.min(tile.height - 1, row * scaleY);
      for (let col = 0; col < width; col++) {
        const srcCol = Math.min(tile.width - 1, col * scaleX);
        out[row * width + col] = plane[srcRow * tile.width + srcCol];
      }
    }
    return out;
  });
  return { width, height, planes, bytes: planes.reduce((sum, plane) => sum + plane.byteLength, 0), scaleX, scaleY };
}

async function decodePreviewTile(
  session: RasterSession,
  image: SourceImage,
  index: number,
  tx: number,
  ty: number,
  scaleX: number,
  scaleY: number,
  tables: Uint8Array | null,
) {
  const native = await nativeJpegTile(image, tx, ty, scaleX, scaleY, tables);
  if (native) {
    rasterProfile.tileDecodes += 1;
    return native;
  }
  return coarsenTile(await cachedTile(session, image, index, tx, ty), scaleX, scaleY);
}

async function paintPreviewFromTiles(
  planes: Array<Float32Array | Uint8Array>,
  session: RasterSession,
  image: SourceImage,
  index: number,
  grid: Grid,
  useBands: number[],
  alphaIndex: number | null,
  c0: number,
  r0: number,
  c1: number,
  r1: number,
  nodata: number | null,
  asByte: boolean,
) {
  const tileWidth = image.image.getTileWidth();
  const tileHeight = image.image.getTileHeight();
  const { scaleX, scaleY } = previewDecodeScale(grid, image);
  const compression = Number(image.image.fileDirectory.getValue("Compression") ?? 1);
  const tables = compression === 7 ? await image.image.fileDirectory.loadValue("JPEGTables") as Uint8Array | undefined : undefined;
  const jpegTables = tables ? Uint8Array.from(tables) : null;
  const held = new Map<string, CachedTile>();
  const sample = (band: number, col: number, row: number) => {
    const c = Math.max(c0, Math.min(c1 - 1, col));
    const r = Math.max(r0, Math.min(r1 - 1, row));
    const tx = Math.floor(c / tileWidth);
    const ty = Math.floor(r / tileHeight);
    const tile = held.get(`${tx}:${ty}`);
    if (!tile) return NaN;
    const src = tile.planes[band] ?? tile.planes[0];
    const localC = Math.max(0, Math.min(tile.width - 1, Math.round((c - tx * tileWidth) / (tile.scaleX ?? 1))));
    const localR = Math.max(0, Math.min(tile.height - 1, Math.round((r - ty * tileHeight) / (tile.scaleY ?? 1))));
    return src[localR * tile.width + localC];
  };
  for (let row = 0; row < grid.height; row++) {
    const y = grid.originY - (row + 0.5) * grid.res;
    const srcRow = (image.maxY - y) / image.resY - 0.5;
    const rA = Math.max(r0, Math.min(r1 - 1, Math.floor(srcRow)));
    const rB = Math.max(r0, Math.min(r1 - 1, rA + 1));
    const needed = new Set<string>();
    for (let col = 0; col < grid.width; col++) {
      const x = grid.originX + (col + 0.5) * grid.res;
      const srcCol = (x - image.minX) / image.resX - 0.5;
      const cA = Math.max(c0, Math.min(c1 - 1, Math.floor(srcCol)));
      const cB = Math.max(c0, Math.min(c1 - 1, cA + 1));
      for (const srcR of [rA, rB]) {
        for (const srcC of [cA, cB]) {
          needed.add(`${Math.floor(srcC / tileWidth)}:${Math.floor(srcR / tileHeight)}`);
        }
      }
    }
    const missing = [...needed].filter((key) => !held.has(key));
    await mapPool(missing, PREVIEW_TILE_CONCURRENCY, async (key) => {
      const [tx, ty] = key.split(":").map(Number);
      held.set(key, await decodePreviewTile(session, image, index, tx, ty, scaleX, scaleY, jpegTables));
    });
    for (const key of [...held.keys()]) if (!needed.has(key)) held.delete(key);
    for (let col = 0; col < grid.width; col++) {
      const x = grid.originX + (col + 0.5) * grid.res;
      const srcCol = (x - image.minX) / image.resX - 0.5;
      const dest = row * grid.width + col;
      const masked = alphaIndex != null && sample(alphaIndex, Math.round(srcCol), Math.round(srcRow)) === 0;
      for (let band = 0; band < useBands.length; band++) {
        const value = masked ? null : bilinearFromTiles(sample, useBands[band], srcCol, srcRow, nodata, image.width, image.height);
        if (asByte) {
          const byte = value == null ? 0 : Math.round(value);
          (planes[band] as Uint8Array)[dest] = Math.max(0, Math.min(255, byte));
        } else {
          (planes[band] as Float32Array)[dest] = value == null ? NaN : value;
        }
      }
    }
  }
}

function bilinearFromTiles(
  sample: (band: number, col: number, row: number) => number,
  band: number,
  col: number,
  row: number,
  nodata: number | null,
  width: number,
  height: number,
) {
  if (width <= 0 || height <= 0) return null;
  const c = Math.max(0, Math.min(width - 1, col));
  const r = Math.max(0, Math.min(height - 1, row));
  const c0 = Math.floor(c);
  const r0 = Math.floor(r);
  const c1 = Math.min(width - 1, c0 + 1);
  const r1 = Math.min(height - 1, r0 + 1);
  const v00 = sample(band, c0, r0);
  const v10 = sample(band, c1, r0);
  const v01 = sample(band, c0, r1);
  const v11 = sample(band, c1, r1);
  if ([v00, v10, v01, v11].some((value) => isNoData(value, nodata))) {
    const finite = [v00, v10, v01, v11].filter((value) => !isNoData(value, nodata));
    if (!finite.length) return null;
    return finite.reduce((sum, value) => sum + value, 0) / finite.length;
  }
  const tx = c - c0;
  const ty = r - r0;
  return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
}

function paintPreview(
  planes: Array<Float32Array | Uint8Array>,
  grid: Grid,
  image: SourceImage,
  useBands: number[],
  raw: Float64Array[],
  alpha: Float64Array | null,
  c0: number,
  r0: number,
  rw: number,
  rh: number,
  nodata: number | null,
  asByte: boolean,
) {
  const arrays = useBands.map((_, index) => raw[index] ?? raw[0]);
  for (let row = 0; row < grid.height; row++) {
    const y = grid.originY - (row + 0.5) * grid.res;
    const srcRow = (image.maxY - y) / image.resY - r0 - 0.5;
    for (let col = 0; col < grid.width; col++) {
      const x = grid.originX + (col + 0.5) * grid.res;
      const srcCol = (x - image.minX) / image.resX - c0 - 0.5;
      const dest = row * grid.width + col;
      const masked = alpha != null && sourceAlpha(alpha, rw, rh, srcCol, srcRow) === 0;
      for (let band = 0; band < useBands.length; band++) {
        const value = masked ? null : bilinear(arrays[band], rw, rh, srcCol, srcRow, nodata);
        if (asByte) {
          const byte = value == null ? 0 : Math.round(value);
          (planes[band] as Uint8Array)[dest] = Math.max(0, Math.min(255, byte));
        } else {
          (planes[band] as Float32Array)[dest] = value == null ? NaN : value;
        }
      }
    }
  }
}

export async function sampleRaster(
  blob: Blob,
  grid: Grid,
  bands: number[],
  asByte = false,
  options?: { maskAlpha?: boolean; regions?: Region[]; session?: RasterSession },
): Promise<Array<Float32Array | Uint8Array>> {
  const session = options?.session ?? await openRaster(blob);
  const image = chooseOverview(session.images, grid.res);
  const resolvedIndex = Math.max(0, session.images.indexOf(image));
  rasterProfile.levels.push(levelResolution(image));
  const nodata = image.image.getGDALNoData();
  const sampleCount = image.image.getSamplesPerPixel();
  const useBands = bands.map((band) => Math.min(sampleCount - 1, Math.max(0, band)));
  const alphaIndex = options?.maskAlpha ? alphaBandIndex(image.image) : null;
  const readBands = alphaIndex == null ? useBands : [...useBands, alphaIndex];
  const planes = useBands.map(() => {
    if (asByte) return new Uint8Array(grid.width * grid.height);
    const out = new Float32Array(grid.width * grid.height);
    if (options?.regions) out.fill(NaN);
    return out;
  });
  const block = 64;
  for (let row0 = 0; row0 < grid.height; row0 += block) {
    const row1 = Math.min(grid.height, row0 + block);
    const spans = columnSpans(grid, options?.regions, row0, row1);
    for (const span of spans) {
      const north = grid.originY - row0 * grid.res;
      const south = grid.originY - row1 * grid.res;
      const west = grid.originX + span.col0 * grid.res;
      const east = grid.originX + span.col1 * grid.res;
      let c0 = Math.floor((west - image.minX) / image.resX) - 1;
      let c1 = Math.ceil((east - image.minX) / image.resX) + 1;
      let r0 = Math.floor((image.maxY - north) / image.resY) - 1;
      let r1 = Math.ceil((image.maxY - south) / image.resY) + 1;
      if (image.width < 1 || image.height < 1) continue;
      c0 = Math.max(0, Math.min(image.width - 1, c0));
      r0 = Math.max(0, Math.min(image.height - 1, r0));
      c1 = Math.max(c0 + 1, Math.min(image.width, c1));
      r1 = Math.max(r0 + 1, Math.min(image.height, r1));
      const raw = await readWindow(session, image, resolvedIndex, c0, r0, c1, r1, readBands);
      const rw = c1 - c0;
      const rh = r1 - r0;
      const arrays = useBands.map((_, index) => raw[index] ?? raw[0]);
      const alpha = alphaIndex == null ? null : raw[useBands.length];
      for (let row = row0; row < row1; row++) {
        const y = grid.originY - (row + 0.5) * grid.res;
        const srcRow = (image.maxY - y) / image.resY - r0 - 0.5;
        for (let col = span.col0; col < span.col1; col++) {
          const x = grid.originX + (col + 0.5) * grid.res;
          const srcCol = (x - image.minX) / image.resX - c0 - 0.5;
          const dest = row * grid.width + col;
          const masked = alpha != null && sourceAlpha(alpha, rw, rh, srcCol, srcRow) === 0;
          for (let band = 0; band < useBands.length; band++) {
            const value = masked ? null : bilinear(arrays[band], rw, rh, srcCol, srcRow, nodata);
            if (asByte) {
              // Ordinary RGB is already in byte units, including dark values near 1.
              const byte = value == null ? 0 : Math.round(value);
              (planes[band] as Uint8Array)[dest] = Math.max(0, Math.min(255, byte));
            } else {
              (planes[band] as Float32Array)[dest] = value == null ? NaN : value;
            }
          }
        }
      }
    }
  }
  return planes;
}

function bilinear(data: ArrayLike<number>, width: number, height: number, col: number, row: number, nodata: number | null) {
  if (width <= 0 || height <= 0) return null;
  const c = Math.max(0, Math.min(width - 1, col));
  const r = Math.max(0, Math.min(height - 1, row));
  const c0 = Math.floor(c);
  const r0 = Math.floor(r);
  const c1 = Math.min(width - 1, c0 + 1);
  const r1 = Math.min(height - 1, r0 + 1);
  const v00 = data[r0 * width + c0];
  const v10 = data[r0 * width + c1];
  const v01 = data[r1 * width + c0];
  const v11 = data[r1 * width + c1];
  if ([v00, v10, v01, v11].some((value) => isNoData(value, nodata))) {
    const finite = [v00, v10, v01, v11].filter((value) => !isNoData(value, nodata));
    if (!finite.length) return null;
    return finite.reduce((sum, value) => sum + value, 0) / finite.length;
  }
  const tx = c - c0;
  const ty = r - r0;
  return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
}

export function worldEpsg(wkt: string | null, fallback: number | null) {
  return epsgFromWkt(wkt) ?? fallback;
}
