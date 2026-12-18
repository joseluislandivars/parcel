/// <reference lib="webworker" />
import { fromBlob } from "geotiff";
import { readPreview } from "@/lib/preview";
import { stretchToBytes } from "@/lib/stretch";

self.onmessage = async ({ data }: MessageEvent<{ file: File; bands: number[]; multi: boolean }>) => {
  try {
    const tiff = await fromBlob(data.file);
    const base = await tiff.getImage();
    const factor = Math.max(1, base.getWidth() / 1536, base.getHeight() / 1536);
    const width = Math.ceil(base.getWidth() / factor), height = Math.ceil(base.getHeight() / factor);
    let image = base;
    const count = await tiff.getImageCount();
    for (let i = 1; i < count; i++) {
      const candidate = await tiff.getImage(i);
      if (candidate.getSamplesPerPixel() !== base.getSamplesPerPixel()
        || candidate.getWidth() >= base.getWidth() || candidate.getHeight() >= base.getHeight()) continue;
      const score = (w: number) => Math.abs(Math.log(w / width));
      if (score(candidate.getWidth()) < score(image.getWidth())) image = candidate;
    }
    const extra = base.fileDirectory.getValue("ExtraSamples");
    const alpha = !data.multi && base.getSamplesPerPixel() === 4 && (extra?.[0] === 1 || extra?.[0] === 2);
    const samples = alpha ? [...data.bands, 3] : data.bands;
    const win = { col: 0, row: 0, width: image.getWidth(), height: image.getHeight() };
    function send(planes: Float32Array[], percent: number) {
      const rgb = data.multi ? stretchToBytes(planes) : planes;
      const rgba = new Uint8ClampedArray(width * height * 4);
      const mask = alpha && planes[3].some(v => v > 0);
      for (let i = 0; i < width * height; i++) {
        if (!Number.isFinite(planes[0][i]) || (mask && !planes[3][i])) continue;
        for (let b = 0; b < 3; b++) rgba[i * 4 + b] = rgb[b][i];
        rgba[i * 4 + 3] = 255;
      }
      self.postMessage({ width, height, rgba, percent }, [rgba.buffer]);
    }
    send(await readPreview(image, win, samples, width, height, send), 100);
  } catch {
    self.postMessage(null);
  }
};
