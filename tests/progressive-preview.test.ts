import { beginRunExclusive, haltPreviewWorker } from "@/lib/preview-control";
import { readFileSync } from "node:fs";
import { fromArrayBuffer } from "geotiff";
import { expect, it, vi } from "vitest";
import { lzwReader, readPreview } from "@/lib/preview";

it.each(["lzw", "jpeg"])("progressively samples a tiled %s mosaic without changing bands", async codec => {
  const bytes = readFileSync(codec === "lzw" ? "public/sample/mosaic.tif" : "tests/fixtures/preview-jpeg.tif");
  const tiff = await fromArrayBuffer(Uint8Array.from(bytes).buffer);
  expect(await tiff.getImageCount()).toBe(1);
  const image = await tiff.getImage();
  const win = { col: 0, row: 0, width: image.getWidth(), height: image.getHeight() };
  const fetch = vi.spyOn(image.source, "fetch");
  const progress: number[] = [];
  const size = 1536;
  const planes = await readPreview(image, win, [2, 1, 0], size, size, (partial, pct) => {
    progress.push(pct);
    expect(partial[0].some(Number.isNaN)).toBe(true);
    expect(partial[0].some(Number.isFinite)).toBe(true);
  });
  expect(progress.length).toBeGreaterThan(0);
  expect(progress.length).toBeLessThanOrEqual(3);
  expect(progress.every((v, i) => v >= (progress[i - 1] ?? 0) && v < 100)).toBe(true);
  expect(fetch.mock.calls.length).toBeLessThan(20);
  expect(planes[0].every(Number.isFinite)).toBe(true);
  for (const [x, y] of [[0, 0], [400, 800], [768, 768], [1535, 1535]]) {
    const col = Math.floor((x + 0.5) * win.width / size);
    const row = Math.floor((y + 0.5) * win.height / size);
    const reference = await image.readRasters({ window: [col, row, col + 1, row + 1], samples: [2, 1, 0] });
    expect(planes.map(p => p[y * size + x])).toEqual(planes.map((_, b) => reference[b][0]));
  }
});

it("rejects a truncated Cyprus LZW tile instead of recycling pixels from the preceding tile", async () => {
  const bytes = readFileSync("public/sample/mosaic.tif");
  const tiff = await fromArrayBuffer(Uint8Array.from(bytes).buffer);
  const image = await tiff.getImage();
  const offsets = image.fileDirectory.actualizedFields.get(324) as unknown as Uint32Array;
  const counts = image.fileDirectory.actualizedFields.get(325) as unknown as Uint32Array;
  const tile = bytes.subarray(offsets[0], offsets[0] + counts[0]);
  const decode = lzwReader(image.getTileWidth() * image.getTileHeight() * image.getSamplesPerPixel());
  expect(decode(tile).length).toBe(image.getTileWidth() * image.getTileHeight() * image.getSamplesPerPixel());
  expect(() => decode(tile.subarray(0, 1))).toThrow(/incomplete/i);
});

it("samples a cropped window of the masked trial across Predictor-2 tiles", async () => {
  const bytes = readFileSync("tests/fixtures/trial.tif");
  const tiff = await fromArrayBuffer(Uint8Array.from(bytes).buffer);
  const image = await tiff.getImage();
  const win = { col: 43, row: 57, width: 731, height: 1301 };
  const [red, alpha] = await readPreview(image, win, [0, 3], 101, 73);
  const [r, a] = await image.readRasters({ samples: [0, 3] });
  expect(alpha).toContain(0);
  expect(alpha).toContain(255);
  expect(red.every((v, i) => {
    const x = win.col + Math.floor((i % 101 + 0.5) * win.width / 101);
    const y = win.row + Math.floor((Math.floor(i / 101) + 0.5) * win.height / 73);
    const j = y * image.getWidth() + x;
    return v === r[j] && alpha[i] === a[j];
  })).toBe(true);
});

it("stops the preview worker before a run starts", () => {
  const preview = { terminate: vi.fn() };
  const order: string[] = [];
  beginRunExclusive(preview, () => { order.push("run"); });
  expect(preview.terminate).toHaveBeenCalledOnce();
  expect(order).toEqual(["run"]);
  haltPreviewWorker(null);
});
