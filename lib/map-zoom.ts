/** One native raster pixel may fill this many screen pixels, matching QGIS-style close inspection. */
export const MAX_RASTER_PIXEL_SCALE = 16;

export type RasterSize = { width: number; height: number };
export type RasterCorner = [number, number];
export type ScreenPoint = { x: number; y: number };

/** Screen pixels covered by one native raster pixel, using the larger image axis. */
export function rasterPixelScale(
  project: (corner: RasterCorner) => ScreenPoint,
  coordinates: [RasterCorner, RasterCorner, RasterCorner, RasterCorner],
  size: RasterSize,
) {
  if (!(size.width > 0 && size.height > 0)) return 0;
  const [nw, ne, , sw] = coordinates.map(project);
  const across = Math.hypot(ne.x - nw.x, ne.y - nw.y) / size.width;
  const down = Math.hypot(sw.x - nw.x, sw.y - nw.y) / size.height;
  return Math.max(across, down);
}

/** Map zoom at which one native pixel fills `maxScale` screen pixels. */
export function maxZoomForRasterScale(zoom: number, scale: number, maxScale = MAX_RASTER_PIXEL_SCALE) {
  if (!(scale > 0) || !Number.isFinite(zoom) || !(maxScale > 0)) return zoom;
  return zoom + Math.log2(maxScale / scale);
}

export function rasterResampling(scale: number): "nearest" | "linear" {
  return scale > 1 ? "nearest" : "linear";
}
