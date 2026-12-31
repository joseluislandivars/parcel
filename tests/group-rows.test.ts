import { expect, it } from "vitest";
import { withRowCol } from "@/lib/v3";
import { cyprus } from "./cyprus";

it("keeps the Cyprus trial in separate rows when row numbers are absent", async () => {
  const { plots } = await cyprus();
  const unlabeled = plots.map((plot) => ({ id: plot.id, rings: plot.rings, properties: plot.properties }));
  const result = withRowCol(unlabeled);
  expect(new Set(result.map((plot) => plot.row)).size).toBeGreaterThan(1);
  expect(result.every((plot) => plot.row != null && plot.col != null)).toBe(true);
  expect(withRowCol(plots.map((plot) => ({ ...plot, row: 7, col: 8 }))).every((plot) => plot.row === 7 && plot.col === 8)).toBe(true);
});
