import { expect, it } from "vitest";
import { suggestedParameters } from "@/lib/suggestions";
import { cyprus } from "./cyprus";

it("scales suggestions from the Cyprus mosaic resolution and plot gaps", async () => {
  const { plots, info } = await cyprus();
  const suggested = suggestedParameters(plots, info);
  expect(suggested.res).toBeGreaterThanOrEqual(0.025);
  expect(suggested.res).toBeGreaterThanOrEqual(info.resX);
  expect(suggested.search).toBeGreaterThan(0);
  expect(suggested.nbTol).toBeGreaterThan(0);
});

it("does not suggest below 2.5 cm or a coarser native pixel", async () => {
  const { plots, info } = await cyprus();
  expect(suggestedParameters(plots, { ...info, resX: 0.0035 }).res).toBe(0.025);
  expect(suggestedParameters(plots, { ...info, resX: 0.1 }).res).toBe(0.1);
});

it("accounts for the grid margin on the real Cyprus plots", async () => {
  const { makeGrid, MAX_GRID_CELLS } = await import("@/lib/grid");
  const { plots, info } = await cyprus();
  const res = suggestedParameters(plots, info).res as number;
  const grid = makeGrid(plots, res, 4.5);
  expect(grid.width * grid.height).toBeLessThanOrEqual(MAX_GRID_CELLS);
});
