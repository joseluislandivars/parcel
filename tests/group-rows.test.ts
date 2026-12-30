import { expect, it } from "vitest";
import { withRowCol } from "@/lib/v3";

it("keeps staggered columns of a complete trial from collapsing into a single row", () => {
  const plots = Array.from({ length: 48 }, (_, i) => {
    const x = (i % 6) * 7, y = Math.floor(i / 6) + (i % 6) * 0.2;
    return { id: String(i), rings: [[[x,y],[x+6,y],[x+6,y+1],[x,y+1],[x,y]]] };
  });
  const result = withRowCol(plots);
  expect(result.map(p => p.row)).toEqual(plots.map((_,i) => 1 + Math.floor(i/6)));
  expect(result.map(p => p.col)).toEqual(plots.map((_,i) => 1 + i%6));
  const incomplete = withRowCol(plots.slice(1));
  expect(new Set(incomplete.map(p => p.row)).size).toBeGreaterThan(1);
  expect(withRowCol(plots.map(p => ({...p, row: 7, col: 8}))).every(p => p.row === 7 && p.col === 8)).toBe(true);
});
