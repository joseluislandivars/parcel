import { describe, expect, it } from "vitest";
import { formatCoordinates, formatFieldArea, summarizeAreas } from "@/lib/area-pill";
import { cyprus } from "./cyprus";

describe("boundary pill", () => {
  it("shows acres in English and hectares in Spanish and Portuguese", () => {
    expect(formatFieldArea(113, "en")).toBe("113 acres");
    expect(formatFieldArea(98.84, "es")).toBe("40 ha");
    expect(formatFieldArea(42.2, "pt")).toBe("17,1 ha");
  });

  it("keeps sub-hectare trials visible in the selected system regardless of language", () => {
    expect(formatFieldArea(0.1, "en", true)).toBe("0.04 ha");
    expect(formatFieldArea(0.1, "pt", false)).toBe("0,1 acres");
    expect(formatFieldArea(0.0001, "es", true)).toBe("<0,001 ha");
    expect(formatFieldArea(0, "en", true)).toBe("0 ha");
  });

  it("measures the Cyprus boundary area and its center", async () => {
    const { geojson } = await cyprus();
    const summary = summarizeAreas(geojson.features)!;
    expect(summary.center[0]).toBeGreaterThan(33.4);
    expect(summary.center[0]).toBeLessThan(33.41);
    expect(summary.center[1]).toBeGreaterThan(35.13);
    expect(summary.center[1]).toBeLessThan(35.14);
    expect(summary.acres).toBeGreaterThan(0);
    expect(summary.acres).toBeLessThan(5);
    expect(summarizeAreas([])).toBeNull();
  });

  it("formats the Cyprus plot coordinates with 5 decimals", async () => {
    const { geojson } = await cyprus();
    const ring = geojson.features[0].geometry.type === "Polygon" ? geojson.features[0].geometry.coordinates[0][0] : [0, 0];
    expect(formatCoordinates([ring[0], ring[1]])).toBe(`${ring[1].toFixed(5)}, ${ring[0].toFixed(5)}`);
  });
});
