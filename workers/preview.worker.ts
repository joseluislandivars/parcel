/// <reference lib="webworker" />
import { fromBlob } from "geotiff";
import { choosePreviewImage, mapPreviewSamples, previewOutputSize, readPreview } from "@/lib/preview";
import { stretchToBytes } from "@/lib/stretch";

self.onmessage = async ({ data }: MessageEvent<{ file: File; bands: number[]; multi: boolean }>) => {
  try {
    const tiff = await fromBlob(data.file);
    const base = await tiff.getImage();
    const { width, height } = previewOutputSize(base.getWidth(), base.getHeight());
    const image = await choosePreviewImage(tiff, width, height, data.bands);
    const extra = base.fileDirectory.getValue("ExtraSamples");
    const wantAlpha = !data.multi && base.getSamplesPerPixel() === 4 && (extra?.[0] === 1 || extra?.[0] === 2);
    const samples = mapPreviewSamples(wantAlpha ? [...data.bands, 3] : data.bands, image.getSamplesPerPixel());
    const alpha = wantAlpha && samples.length === data.bands.length + 1;
    const win = { col: 0, row: 0, width: image.getWidth(), height: image.getHeight() };
    function send(planes: Float32Array[], percent: number) {
      const rgb = data.multi ? stretchToBytes(planes) : planes;
      const rgba = new Uint8ClampedArray(width * height * 4);
      const mask = alpha && planes[data.bands.length]?.some(v => v > 0);
      for (let i = 0; i < width * height; i++) {
        if (!Number.isFinite(planes[0][i]) || (mask && !planes[data.bands.length][i])) continue;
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
