import { centroid } from "@/lib/geometry";
import type { Params, Plot, PlotShift } from "@/lib/types";

type Axis = { ux: number; uy: number; vx: number; vy: number };
type Box = { minU: number; maxU: number; minV: number; maxV: number };

function axes(plot: Plot): Axis {
  let dx = 1, dy = 0, longest = 0;
  const ring = plot.rings[0];
  for (let i = 1; i < ring.length; i++) {
    const x = ring[i][0] - ring[i - 1][0], y = ring[i][1] - ring[i - 1][1];
    const length = Math.hypot(x, y);
    if (length > longest) { dx = x / length; dy = y / length; longest = length; }
  }
  if (dx < 0 || (dx === 0 && dy < 0)) { dx = -dx; dy = -dy; }
  return { ux: dx, uy: dy, vx: -dy, vy: dx };
}

function box(plot: Plot, axis: Axis, dx = 0, dy = 0): Box {
  const result = { minU: Infinity, maxU: -Infinity, minV: Infinity, maxV: -Infinity };
  for (const [x, y] of plot.rings[0]) {
    const u = (x + dx) * axis.ux + (y + dy) * axis.uy;
    const v = (x + dx) * axis.vx + (y + dy) * axis.vy;
    result.minU = Math.min(result.minU, u); result.maxU = Math.max(result.maxU, u);
    result.minV = Math.min(result.minV, v); result.maxV = Math.max(result.maxV, v);
  }
  return result;
}

function area(b: Box) { return Math.max(0, b.maxU - b.minU) * Math.max(0, b.maxV - b.minV); }
function overlap(a: Box, b: Box) {
  return Math.max(0, Math.min(a.maxU, b.maxU) - Math.max(a.minU, b.minU)) * Math.max(0, Math.min(a.maxV, b.maxV) - Math.max(a.minV, b.minV));
}
function flag(shift: PlotShift, code: string) {
  const flags = shift.flag === "ok" || !shift.flag ? [] : shift.flag.split(";");
  if (!flags.includes(code)) flags.push(code);
  shift.flag = flags.join(";");
}
function median(values: number[]) {
  const sorted = values.slice().sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

/** Per-direction limits in CRS units. Keep at least 55% of each original inter-row gap. */
export function acrossLimits(plot: Plot, allPlots: Plot[], clamp: number): { axis: Axis; negative: number; positive: number } {
  const axis = axes(plot), own = box(plot, axis);
  const center = centroid(plot);
  const centerV = center.x * axis.vx + center.y * axis.vy;
  let negative = clamp, positive = clamp;
  for (const other of allPlots) {
    if (other.id === plot.id || other.row === plot.row) continue;
    const b = box(other, axis);
    if (Math.min(own.maxU, b.maxU) <= Math.max(own.minU, b.minU)) continue;
    const otherCenter = centroid(other);
    const otherV = otherCenter.x * axis.vx + otherCenter.y * axis.vy;
    if (otherV > centerV) positive = Math.min(positive, Math.max(0, b.minV - own.maxV) * 0.45);
    else negative = Math.min(negative, Math.max(0, own.minV - b.maxV) * 0.45);
  }
  return { axis, negative, positive };
}

/** Apply constraints to total shifts, including the row-level search, in source CRS units. */
export function protectPlotShifts(plots: Plot[], proposed: PlotShift[], params: Pick<Params, "clampU" | "clampV" | "nbTol">, metresPerUnit = 1, extent?: { minX: number; minY: number; maxX: number; maxY: number }, baseline: PlotShift[] = []): PlotShift[] {
  const outside = (plot: Plot, dx: number, dy: number) => extent && plot.rings[0].some(([x, y]) =>
    x + dx < Math.min(x, extent.minX) || x + dx > Math.max(x, extent.maxX) ||
    y + dy < Math.min(y, extent.minY) || y + dy > Math.max(y, extent.maxY));
  const originals = new Map(baseline.map((s) => [s.id, s]));
  const shifts = proposed.map((candidate) => {
    const shift = originals.get(candidate.id) ?? candidate;
    return { ...shift, flag: [...new Set(shift.flag.split(";"))].join(";") };
  });
  const byId = new Map(shifts.map((shift) => [shift.id, shift]));
  const plotById = new Map(plots.map((plot) => [plot.id, plot]));
  const limits = new Map<string, ReturnType<typeof acrossLimits>>();
  const setAcross = (s: PlotShift, axis: Axis, value: number) => {
    const before = s.dx * axis.vx + s.dy * axis.vy;
    s.dx += (value - before) * axis.vx; s.dy += (value - before) * axis.vy;
  };
  for (const shift of shifts) {
    const plot = plotById.get(shift.id); if (!plot) continue;
    const limit = acrossLimits(plot, plots, params.clampV / metresPerUnit);
    limits.set(plot.id, limit);
    const { axis, negative, positive } = limit;
    const v = shift.dx * axis.vx + shift.dy * axis.vy;
    const limited = Math.max(-negative, Math.min(positive, v));
    if (Math.abs(v - limited) > 1e-10) { setAcross(shift, axis, limited); flag(shift, "v_clamped"); }
  }
  const rows = new Map<number, PlotShift[]>();
  for (const shift of shifts) rows.set(shift.row, [...(rows.get(shift.row) ?? []), shift]);
  for (const group of rows.values()) {
    const first = plotById.get(group[0].id); if (!first || group.length < 2) continue;
    const axis = axes(first);
    const middle = median(group.map((s) => s.dx * axis.vx + s.dy * axis.vy));
    for (const shift of group) {
      const value = shift.dx * axis.vx + shift.dy * axis.vy;
      if (Math.abs(value - middle) > params.nbTol / metresPerUnit) { setAcross(shift, axis, middle); flag(shift, "v_nb_outlier"); }
    }
  }
  // A row median can exceed an individual plot's safe gap; enforce its own limit again.
  for (const shift of shifts) {
    const plot = plotById.get(shift.id); if (!plot) continue;
    const { axis, negative, positive } = limits.get(plot.id)!;
    const value = shift.dx * axis.vx + shift.dy * axis.vy;
    const limited = Math.max(-negative, Math.min(positive, value));
    if (Math.abs(value - limited) > 1e-10) { setAcross(shift, axis, limited); flag(shift, "v_clamped"); }
  }
  // The initial row translation and the edge fit both contribute to the
  // final displacement. A local fit limit alone cannot bound their sum.
  for (const shift of shifts) {
    const plot = plotById.get(shift.id);
    if (!plot) continue;
    const axis = axes(plot);
    const own = box(plot, axis);
    const along = shift.dx * axis.ux + shift.dy * axis.uy;
    const maxAlong = Math.min(params.clampU / metresPerUnit, (own.maxU - own.minU) / 2);
    if (!Number.isFinite(along) || Math.abs(along) > (own.maxU - own.minU) / 2) {
      // A jump to a different plot is not a usable direction estimate.
      shift.dx = shift.dy = 0;
      flag(shift, "u_clamped");
    } else if (Math.abs(along) > maxAlong + 1e-10) {
      const correction = Math.sign(along) * maxAlong - along;
      shift.dx += correction * axis.ux;
      shift.dy += correction * axis.uy;
      flag(shift, "u_clamped");
    }
    if (outside(plot, shift.dx, shift.dy)) {
      shift.dx = shift.dy = 0;
      flag(shift, "mosaic_edge");
    }
  }
  // Reject a move that creates box overlap beyond a numerical tolerance.
  // Restart after a rejection because restoring an original can affect another proposal.
  let changed = true;
  while (changed) {
    changed = false;
    for (const shift of shifts) {
      if (shift.dx === 0 && shift.dy === 0) continue;
      const plot = plotById.get(shift.id); if (!plot) continue;
      const axis = axes(plot), original = box(plot, axis), moved = box(plot, axis, shift.dx, shift.dy);
      for (const other of plots) {
        if (other.id === plot.id) continue;
        const originalOther = box(other, axis), otherShift = byId.get(other.id);
        const adjustedOther = otherShift ? box(other, axis, otherShift.dx, otherShift.dy) : originalOther;
        const allowed = overlap(original, originalOther) + 1e-9 * Math.min(area(original), area(originalOther));
        if (overlap(moved, originalOther) > allowed || overlap(moved, adjustedOther) > allowed) {
          shift.dx = 0; shift.dy = 0; flag(shift, "v_clamped"); changed = true; break;
        }
      }
    }
  }
  // If a collision rejection or a tighter local gap breaks row consistency, restoring
  // the whole row is safer than reintroducing an overlap by forcing its previous median.
  for (const group of rows.values()) {
    const first = plotById.get(group[0].id); if (!first || group.length < 2) continue;
    const axis = axes(first);
    const middle = median(group.map((s) => s.dx * axis.vx + s.dy * axis.vy));
    if (group.some((s) => Math.abs(s.dx * axis.vx + s.dy * axis.vy - middle) > params.nbTol / metresPerUnit)) {
      for (const shift of group) { if (shift.dx || shift.dy) flag(shift, "v_nb_outlier"); shift.dx = 0; shift.dy = 0; }
    }
  }
  // Apply only the along-axis increment on top of the fully protected
  // baseline. Re-running the whole guard could displace unrelated plots.
  for (const candidate of proposed) {
    const before = originals.get(candidate.id), current = byId.get(candidate.id);
    const plot = plotById.get(candidate.id);
    if (!before || !current || !plot || current.flag.includes("mosaic_edge")) continue;
    const axis = limits.get(plot.id)!.axis;
    const du = (candidate.dx - before.dx) * axis.ux + (candidate.dy - before.dy) * axis.uy;
    const dv = (candidate.dx - before.dx) * axis.vx + (candidate.dy - before.dy) * axis.vy;
    const along = current.dx * axis.ux + current.dy * axis.uy;
    const own = box(plot, axis);
    // The minimum-area rectangle and the longest polygon edge can differ
    // slightly after projection. Keep the increment on the protected axis.
    if (!(du > 0) || Math.abs(dv) > 0.01 * du ||
        Math.abs(along - before.dx * axis.ux - before.dy * axis.uy) > 1e-8 ||
        Math.abs(along + du) > Math.min(params.clampU / metresPerUnit, (own.maxU - own.minU) / 2)) continue;
    const dx = current.dx + du * axis.ux, dy = current.dy + du * axis.uy;
    if (outside(plot, dx, dy)) continue;
    const group = rows.get(current.row)!;
    const rowAxis = limits.get(group[0].id)?.axis;
    if (rowAxis && group.length > 1) {
      const across = group.map((s) => s === current ? dx * rowAxis.vx + dy * rowAxis.vy :
        s.dx * rowAxis.vx + s.dy * rowAxis.vy);
      const middle = median(across);
      if (across.some((v) => Math.abs(v - middle) > params.nbTol / metresPerUnit)) continue;
    }
    const moved = box(plot, axis, dx, dy);
    const collides = plots.some((other) => {
      if (other.id === plot.id) return false;
      const original = box(other, axis), peer = byId.get(other.id);
      const allowed = overlap(own, original) + 1e-9 * Math.min(area(own), area(original));
      if (overlap(moved, original) > allowed) return true;
      if (!peer || (!peer.dx && !peer.dy)) return false;
      if (overlap(moved, box(other, axis, peer.dx, peer.dy)) > allowed) return true;
      // Also protect the neighbor's view of a skewed pair.
      const reverse = limits.get(other.id)!.axis;
      const a = box(other, reverse), b = box(plot, reverse);
      return overlap(box(other, reverse, peer.dx, peer.dy), box(plot, reverse, dx, dy)) >
        overlap(a, b) + 1e-9 * Math.min(area(a), area(b));
    });
    if (collides) continue;
    current.dx = dx;
    current.dy = dy;
    current.flag = current.flag.split(";").filter((code) => code !== "u_nb_outlier").join(";") || "ok";
  }
  for (const shift of shifts) shift.shiftM = Math.hypot(shift.dx, shift.dy) * metresPerUnit;
  return shifts;
}
