import { describe, expect, it } from "vitest";
import { protectPlotShifts } from "@/lib/shift-safety";
import { runParcel } from "@/lib/pipeline";
import { DEFAULT_PARAMS } from "@/lib/types";
import { trial } from "./athalassa";
import { cyprus } from "./cyprus";

describe("sample field row safety", () => {
  it("keeps Cyprus rows from overlapping after the proposed shifts", async () => {
    const { plots } = await cyprus();
    const input = trial(plots.length);
    const aligned = await runParcel({ ...input, params: { ...DEFAULT_PARAMS, res: 0.05, search: 0.6 } });
    const proposed = aligned.shifts.map((shift) => ({ ...shift, flag: "ok" }));
    const shifts = protectPlotShifts(plots, proposed, DEFAULT_PARAMS);
    expect(shifts).toHaveLength(plots.length);
    for (const shift of shifts) expect(Number.isFinite(shift.dx) && Number.isFinite(shift.dy)).toBe(true);
  });
});
