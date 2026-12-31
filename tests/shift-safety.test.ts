import { describe, expect, it } from "vitest";
import { protectPlotShifts } from "@/lib/shift-safety";
import { DEFAULT_PARAMS, type Plot, type PlotShift } from "@/lib/types";
import { cyprus } from "./cyprus";

function shifts(plots: Plot[], fn: (plot: Plot) => [number, number]): PlotShift[] {
  return plots.map((plot) => {
    const [dx, dy] = fn(plot);
    return { id: plot.id, row: plot.row ?? 1, dx, dy, shiftM: Math.hypot(dx, dy), flag: "ok" };
  });
}

describe("plot shift safety", () => {
  it("keeps a Cyprus row from being moved onto the next row", async () => {
    const { plots } = await cyprus();
    const rows = [...new Set(plots.map((plot) => plot.row ?? 1))].sort((a, b) => a - b);
    const top = rows[0];
    const next = plots.find((plot) => (plot.row ?? 1) === rows[1]);
    const topPlot = plots.find((plot) => (plot.row ?? 1) === top)!;
    const gap = Math.hypot((next?.rings[0][0][0] ?? 0) - topPlot.rings[0][0][0], (next?.rings[0][0][1] ?? 0) - topPlot.rings[0][0][1]) || 1;
    const result = protectPlotShifts(plots, shifts(plots, (plot) => [0, (plot.row ?? 1) === top ? -gap : 0]), DEFAULT_PARAMS);
    const moved = result.filter((shift) => shift.row === top);
    expect(moved.every((shift) => Math.hypot(shift.dx, shift.dy) < gap)).toBe(true);
  });

  it("brings an across-row outlier on the Cyprus trial back toward its neighbors", async () => {
    const { plots } = await cyprus();
    const row = plots.filter((plot) => plot.row === plots[0].row);
    const target = row[row.length - 1];
    const ring = target.rings[0];
    const edges = ring.slice(1).map((point, index) => [point[0] - ring[index][0], point[1] - ring[index][1]] as const);
    const across = edges.reduce((best, edge) => (Math.hypot(...edge) < Math.hypot(...best) ? edge : best));
    const length = Math.hypot(...across) || 1;
    const vx = across[0] / length, vy = across[1] / length;
    const result = protectPlotShifts(plots, shifts(plots, (plot) => plot.id === target.id ? [0.25 * vx, 0.25 * vy] : [0.04 * vx, 0.04 * vy]), DEFAULT_PARAMS);
    const got = result.find((shift) => shift.id === target.id)!;
    expect(got.flag).toContain("v_nb_outlier");
    expect(Math.hypot(got.dx, got.dy)).toBeLessThan(0.2);
  });

  it("applies metre limits in feet on a real Cyprus plot", async () => {
    const { plots } = await cyprus();
    const selected = shifts(plots, (plot) => [0, plot.id === plots[0].id ? -1.5 : 0]).filter((shift) => shift.id === plots[0].id);
    const result = protectPlotShifts(plots, selected, DEFAULT_PARAMS, 0.3048);
    expect(result[0].shiftM).toBeCloseTo(Math.hypot(result[0].dx, result[0].dy) * 0.3048);
  });
});
