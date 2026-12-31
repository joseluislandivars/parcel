"use client";
import { watchDetail } from "@/lib/detail";

import { GeoJSONSource, type ImageSource, Map, ScaleControl, setWorkerUrl } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { useT } from "@/components/locale";
import { BASEMAPS, type BasemapId } from "@/components/map/basemaps";
import { maxZoomForRasterScale, rasterPixelScale, rasterResampling, type RasterSize } from "@/lib/map-zoom";
import { styleKeepingCamera } from "@/lib/map-style";
import "maplibre-gl/dist/maplibre-gl.css";

setWorkerUrl("/maplibre-gl-worker.mjs");

export type MapImage = {
  complete?: boolean;
  url: string;
  coordinates: [[number, number], [number, number], [number, number], [number, number]];
};

// Reserve space for the controls and the results sheet, including on phones.
function fieldPadding() {
  const wide = window.innerWidth >= 768;
  const sheet = document.querySelector(".sheet-frame")?.getBoundingClientRect();
  const chrome = document.querySelector(".map-chrome")?.getBoundingClientRect();
  return {
    left: 24,
    top: Math.min((chrome?.bottom ?? 100) + 12, window.innerHeight * 0.32),
    right: wide && sheet ? window.innerWidth - sheet.left + 24 : 24,
    bottom: !wide && sheet ? window.innerHeight - sheet.top + 10 : 32,
  };
}

export function MapCanvas({ detailFile, metric,
  basemap,
  original,
  shifted,
  image,
  nativeRaster,
  zoom,
  showOriginal,
  showShifted,
}: {
  metric: boolean;
  basemap: BasemapId;
  showOriginal: boolean;
  showShifted: boolean;
  original: GeoJSON.FeatureCollection | null;
  shifted: GeoJSON.FeatureCollection | null;
  detailFile: File | null;
  image: MapImage | null;
  nativeRaster: RasterSize | null;
  zoom: { dir: 1 | -1; n: number } | null;
}) {
  const t = useT();
  const node = useRef<HTMLDivElement>(null);
  const [fallback, setFallback] = useState(false);
  const [fallbackZoom, setFallbackZoom] = useState(0);
  const mapRef = useRef<Map | null>(null);
  const scaleRef = useRef<ScaleControl | null>(null);
  const metricRef = useRef(metric);
  // Keep the latest unit available to the map setup effect without updating a ref during render.
  useEffect(() => { metricRef.current = metric; }, [metric]);
  const fitted = useRef<string>("");
  const dataRef = useRef({ original, shifted, image, nativeRaster, showOriginal, showShifted });
  useEffect(() => { dataRef.current = { original, shifted, image, nativeRaster, showOriginal, showShifted }; }, [original, shifted, image, nativeRaster, showOriginal, showShifted]);
  useEffect(() => { scaleRef.current?.setUnit(metric ? "metric" : "imperial"); }, [metric]);
  const appliedBasemap = useRef(basemap);
  const rasterSettings = useRef<{ opacity: number; visibility: "visible" | "none" }>({ opacity: 1, visibility: "visible" });

  useEffect(() => {
    if (!node.current || mapRef.current) return;
    let map: Map;
    try {
      map = new Map({
      container: node.current,
      style: BASEMAPS[basemap],
      center: [0, 20],
      zoom: 1.6,
      attributionControl: { compact: true },
      });
    } catch {
      // The renderer failed to initialize; switch to the SVG renderer.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFallback(true);
      return;
    }
    const scale = new ScaleControl({ maxWidth: 120, unit: metricRef.current ? "metric" : "imperial" });
    scaleRef.current = scale;
    map.addControl(scale, "bottom-left");
    map.on("style.load", () => { applyData(map, dataRef.current, rasterSettings.current); applyRasterView(map, dataRef.current); });
    map.on("load", () => { const bounds = boundsOf(dataRef.current.shifted ?? dataRef.current.original) ?? imageBounds(dataRef.current.image); if (bounds) map.fitBounds(bounds, { padding: fieldPadding(), duration: 0, maxZoom: 21 }); applyRasterView(map, dataRef.current); });
    map.on("zoom", () => applyRasterView(map, dataRef.current));
    map.on("moveend", () => applyRasterView(map, dataRef.current));
    map.on("resize", () => applyRasterView(map, dataRef.current));
    map.on("idle", () => applyRasterView(map, dataRef.current));
    // Set compact mode before style data arrives so MapLibre leaves the details closed.
    const credits = map.getContainer().querySelector<HTMLDetailsElement>(".maplibregl-ctrl-attrib");
    if (credits) {
      credits.classList.add("maplibregl-compact");
      credits.classList.remove("maplibregl-compact-show");
      credits.open = false;
    }
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
    // The map is created once. Basemap changes are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const creditsLabel = t("Map credits");
  useEffect(() => {
    const button = mapRef.current?.getContainer().querySelector(".maplibregl-ctrl-attrib-button");
    button?.setAttribute("aria-label", creditsLabel);
    button?.setAttribute("title", creditsLabel);
  }, [creditsLabel]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedBasemap.current === basemap) return;
    appliedBasemap.current = basemap;
    if (map.getLayer("ortho")) {
      const opacity = map.getPaintProperty("ortho", "raster-opacity");
      const visibility = map.getLayoutProperty("ortho", "visibility");
      rasterSettings.current = { opacity: typeof opacity === "number" ? opacity : 1, visibility: visibility === "none" ? "none" : "visible" };
    }
    map.setStyle(BASEMAPS[basemap], { transformStyle: (_previous, next) => styleKeepingCamera(next) });
  }, [basemap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getSource("original")) return;
    (map.getSource("original") as GeoJSONSource).setData(original ?? empty());
    (map.getSource("shifted") as GeoJSONSource).setData(shifted ?? empty());
    const bounds = boundsOf(shifted ?? original) ?? imageBounds(dataRef.current.image);
    const key = JSON.stringify(bounds);
    if (bounds && fitted.current !== key) map.fitBounds(bounds, { padding: fieldPadding(), duration: 400, maxZoom: 21 });
    fitted.current = key;
  }, [original, shifted]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getSource("original")) return;
    syncImage(map, image, rasterSettings.current);
    applyRasterView(map, dataRef.current);
    const bounds = boundsOf(dataRef.current.shifted ?? dataRef.current.original) ?? imageBounds(image);
    const key = JSON.stringify(bounds);
    if (bounds && fitted.current !== key) map.fitBounds(bounds, { padding: fieldPadding(), duration: 400, maxZoom: 21 });
    fitted.current = key;
  }, [image]);

  useEffect(() => {
    const map = mapRef.current;
    if (map?.getLayer("original-line")) map.setLayoutProperty("original-line", "visibility", showOriginal ? "visible" : "none");
    if (map?.getLayer("shifted-line")) map.setLayoutProperty("shifted-line", "visibility", showShifted ? "visible" : "none");
  }, [showOriginal, showShifted, basemap]);

  useEffect(() => {
    if (!zoom) return;
    if (fallback) {
      // The zoom event is supplied by the parent control.
      setFallbackZoom((level) => {
        const next = level + zoom.dir;
        const size = dataRef.current.nativeRaster;
        const overlay = dataRef.current.image;
        if (!overlay || !size) return Math.max(-5, Math.min(8, next));
        return Math.max(-5, Math.min(next, maxZoomForRasterScale(next, fallbackPixelScale(overlay, size, next))));
      });
      return;
    }
    if (!mapRef.current) return;
    mapRef.current.zoomTo(mapRef.current.getZoom() + zoom.dir, { duration: 200 });
  }, [zoom, fallback]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && image && detailFile) return watchDetail(map, detailFile, image.coordinates, "ortho");
  }, [image, detailFile]);

  useEffect(() => {
    const map = mapRef.current;
    if (map) applyRasterView(map, dataRef.current);
  }, [image, nativeRaster]);

  return fallback ? <FallbackMap original={original} shifted={shifted} image={image} nativeRaster={nativeRaster} zoom={fallbackZoom} showOriginal={showOriginal} showShifted={showShifted} /> : <div ref={node} className="map-root" style={{ position: "absolute", inset: 0 }} />;
}

function FallbackMap({ original, shifted, image, nativeRaster, zoom, showOriginal, showShifted }: { original: GeoJSON.FeatureCollection | null; shifted: GeoJSON.FeatureCollection | null; image: MapImage | null; nativeRaster: RasterSize | null; zoom: number; showOriginal: boolean; showShifted: boolean }) {
  const bounds = boundsOf(shifted ?? original) ?? imageBounds(image);
  if (!bounds) return <div className="map-root absolute inset-0" />;
  const level = image && nativeRaster ? Math.min(zoom, maxZoomForRasterScale(zoom, fallbackPixelScale(image, nativeRaster, zoom))) : Math.min(zoom, 8);
  const [[west, south], [east, north]] = bounds;
  const pad = Math.max(east - west, north - south, 0.00001) * 0.15;
  const width = (east - west + 2 * pad) / 2 ** level, height = (north - south + 2 * pad) / 2 ** level;
  const x = (west + east - width) / 2, y = (-north - south - height) / 2;
  const crisp = Boolean(image && nativeRaster && fallbackPixelScale(image, nativeRaster, level) > 1);
  const paths = (data: GeoJSON.FeatureCollection | null) => data?.features.flatMap((feature, index) => {
    if (feature.geometry?.type !== "Polygon") return [];
    return feature.geometry.coordinates.map((ring, i) => <path key={`${index}-${i}`} d={ring.map(([lon, lat], n) => `${n ? "L" : "M"}${lon} ${-lat}`).join(" ") + " Z"} fill="none" stroke={data === shifted ? "#0071e3" : "#f59e0b"} strokeWidth={width / 500} />);
  });
  return <svg className="map-root absolute inset-0 h-full w-full" viewBox={`${x} ${y} ${width} ${height}`} preserveAspectRatio="xMidYMid meet">
    {image ? <image href={image.url} x={image.coordinates[0][0]} y={-image.coordinates[0][1]} width={image.coordinates[1][0] - image.coordinates[0][0]} height={image.coordinates[0][1] - image.coordinates[3][1]} preserveAspectRatio="none" style={{ imageRendering: crisp ? "pixelated" : "auto" }} /> : null}
    {showOriginal && paths(original)}{showShifted && paths(shifted)}
  </svg>;
}

function imageBounds(image: MapImage | null): [[number, number], [number, number]] | null {
  if (!image) return null;
  const xs = image.coordinates.map((p) => p[0]), ys = image.coordinates.map((p) => p[1]);
  return [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
}

function empty(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

const DEFAULT_MAX_ZOOM = 22;

function applyData(
  map: Map,
  data: { original: GeoJSON.FeatureCollection | null; shifted: GeoJSON.FeatureCollection | null; image: MapImage | null; nativeRaster: RasterSize | null; showOriginal: boolean; showShifted: boolean },
  rasterSettings: { opacity: number; visibility: "visible" | "none" },
) {
  if (!map.getSource("original")) {
    map.addSource("original", { type: "geojson", data: data.original ?? empty() });
    map.addSource("shifted", { type: "geojson", data: data.shifted ?? empty() });
    map.addLayer({
      id: "original-line",
      type: "line",
      source: "original",
      paint: { "line-color": "#f59e0b", "line-width": 1.5, "line-dasharray": [2, 1.4] },
    });
    map.addLayer({
      id: "shifted-line",
      type: "line",
      source: "shifted",
      paint: { "line-color": "#0071e3", "line-width": 2 },
    });
  } else {
    (map.getSource("original") as GeoJSONSource).setData(data.original ?? empty());
    (map.getSource("shifted") as GeoJSONSource).setData(data.shifted ?? empty());
  }
  map.setLayoutProperty("original-line", "visibility", data.showOriginal ? "visible" : "none");
  map.setLayoutProperty("shifted-line", "visibility", data.showShifted ? "visible" : "none");
  syncImage(map, data.image, rasterSettings);
}

function syncImage(map: Map, image: MapImage | null, settings: { opacity: number; visibility: "visible" | "none" }) {
  const current = map.getSource<ImageSource>("ortho");
  if (image && current) {
    const spec = current.serialize();
    if (spec.type !== "image" || spec.url !== image.url || JSON.stringify(spec.coordinates) !== JSON.stringify(image.coordinates)) current.updateImage(image);
    return;
  }
  if (map.getLayer("ortho")) {
    const opacity = map.getPaintProperty("ortho", "raster-opacity");
    const visibility = map.getLayoutProperty("ortho", "visibility");
    settings.opacity = typeof opacity === "number" ? opacity : 1;
    settings.visibility = visibility === "none" ? "none" : "visible";
    map.removeLayer("ortho");
  }
  if (map.getSource("ortho")) map.removeSource("ortho");
  if (!image) return;
  map.addSource("ortho", { type: "image", url: image.url, coordinates: image.coordinates });
  const before = map.getLayer("original-line") ? "original-line" : undefined;
  map.addLayer({ id: "ortho", type: "raster", source: "ortho", paint: { "raster-opacity": settings.opacity, resampling: "linear" }, layout: { visibility: settings.visibility } }, before);
}

let applyingRasterView = false;

function applyRasterView(
  map: Map,
  data: { image: MapImage | null; nativeRaster: RasterSize | null },
) {
  if (applyingRasterView) return;
  applyingRasterView = true;
  try {
    const size = data.nativeRaster;
    if (!data.image || !size) {
      if (map.getMaxZoom() !== DEFAULT_MAX_ZOOM) map.setMaxZoom(DEFAULT_MAX_ZOOM);
      setRasterResampling(map, "linear");
      return;
    }
    const scale = rasterPixelScale((corner) => map.project(corner), data.image.coordinates, size);
    if (!(scale > 0)) return;
    const maxZoom = maxZoomForRasterScale(map.getZoom(), scale);
    if (Math.abs(map.getMaxZoom() - maxZoom) > 1e-6) map.setMaxZoom(maxZoom);
    setRasterResampling(map, rasterResampling(scale));
  } finally {
    applyingRasterView = false;
  }
}

function setRasterResampling(map: Map, resampling: "nearest" | "linear") {
  for (const id of ["ortho", "mosaic-detail"]) {
    if (map.getLayer(id) && map.getPaintProperty(id, "resampling") !== resampling) map.setPaintProperty(id, "resampling", resampling);
  }
}

function fallbackPixelScale(image: MapImage, size: RasterSize, zoom: number) {
  const bounds = imageBounds(image);
  if (!bounds || !(size.width > 0 && size.height > 0)) return 0;
  const [[west, south], [east, north]] = bounds;
  const pad = Math.max(east - west, north - south, 0.00001) * 0.15;
  const viewWidth = (east - west + 2 * pad) / 2 ** zoom;
  const viewHeight = (north - south + 2 * pad) / 2 ** zoom;
  const imageWidth = Math.max(image.coordinates[1][0] - image.coordinates[0][0], 1e-12);
  const imageHeight = Math.max(image.coordinates[0][1] - image.coordinates[3][1], 1e-12);
  const screenWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
  const screenHeight = typeof window === "undefined" ? 1024 : window.innerHeight;
  const pxPerUnit = Math.min(screenWidth / viewWidth, screenHeight / viewHeight);
  return Math.max(imageWidth * pxPerUnit / size.width, imageHeight * pxPerUnit / size.height);
}

function boundsOf(data: GeoJSON.FeatureCollection | null): [[number, number], [number, number]] | null {
  if (!data?.features.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (coords: unknown) => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === "number") {
      minX = Math.min(minX, coords[0] as number);
      minY = Math.min(minY, coords[1] as number);
      maxX = Math.max(maxX, coords[0] as number);
      maxY = Math.max(maxY, coords[1] as number);
      return;
    }
    coords.forEach(visit);
  };
  for (const feature of data.features) visit(feature.geometry && "coordinates" in feature.geometry ? feature.geometry.coordinates : null);
  if (!Number.isFinite(minX)) return null;
  return [
    [minX, minY],
    [maxX, maxY],
  ];
}
