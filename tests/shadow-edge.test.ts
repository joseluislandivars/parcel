import { expect, it } from "vitest";
import { fitV3 } from "@/lib/v3";
import { DEFAULT_PARAMS, type Plot } from "@/lib/types";

function plot(id: string, col: number, minX: number, minY: number, length: number, width: number): Plot {
  return {
    id,
    row: 1,
    col,
    rings: [[[minX, minY], [minX + length, minY], [minX + length, minY + width], [minX, minY + width], [minX, minY]]],
  };
}

it("does not pull a plot west into a dark shadow on the west end", () => {
  const res = 0.025;
  const originX = 0;
  const originY = 20;
  const width = Math.round(48 / res);
  const height = Math.round(16 / res);
  const length = 4;
  const plotWidth = 1.5;
  const gap = 1.2;
  const y0 = 7;
  const plots: Plot[] = [];
  for (let col = 1; col <= 8; col++) plots.push(plot(`p${col}`, col, 3 + (col - 1) * (length + gap), y0, length, plotWidth));
  const shadowed = plots[3];
  const west = shadowed.rings[0][0][0];
  const r = new Uint8Array(width * height);
  const g = new Uint8Array(width * height);
  const b = new Uint8Array(width * height);
  const dsm = new Float32Array(width * height);
  for (let row = 0; row < height; row++) {
    const y = originY - (row + 0.5) * res;
    for (let col = 0; col < width; col++) {
      const x = originX + (col + 0.5) * res;
      const i = row * width + col;
      const owner = plots.find((item) => x >= item.rings[0][0][0] && x <= item.rings[0][1][0] && y >= y0 && y <= y0 + plotWidth);
      const inShadow = x > west - 0.4 && x < west && y >= y0 - 0.1 && y <= y0 + plotWidth + 0.1;
      if (inShadow) {
        r[i] = 24;
        g[i] = 28;
        b[i] = 22;
        dsm[i] = 10.5;
      } else if (owner) {
        const n = ((col * 13 + row * 7) % 17) - 8;
        r[i] = 46 + n;
        g[i] = 118 + n;
        b[i] = 42 + n;
        dsm[i] = 10.55;
      } else {
        r[i] = 148;
        g[i] = 118;
        b[i] = 72;
        dsm[i] = 10;
      }
    }
  }
  const result = fitV3({
    plots,
    rgb: [r, g, b],
    dsm,
    dtm: null,
    grid: { originX, originY, res, width, height },
    params: { ...DEFAULT_PARAMS, res, search: 0.8 },
    rowFilter: null,
    protect: false,
  });
  const target = result.shifts.find((shift) => shift.id === "p4")!;
  const others = result.shifts.filter((shift) => shift.id !== "p4").map((shift) => shift.dx).sort((a, b) => a - b);
  const median = others[Math.floor(others.length / 2)];
  expect(target.dx - median).toBeGreaterThan(-0.03);
  expect(Math.abs(target.dx - median)).toBeLessThan(0.03);
  expect(target.flag).not.toMatch(/u_nb_outlier/);
  expect(result.shifts.filter((shift) => shift.flag.includes("u_nb_outlier"))).toHaveLength(0);
});
