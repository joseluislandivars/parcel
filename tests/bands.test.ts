import { describe, expect, it } from "vitest";
import { vegetationIndex } from "@/lib/v3";
import { describeBands, roleOfName, rolesFromNames } from "@/lib/bands";
import { stretchToBytes } from "@/lib/stretch";
import { sampleRaster } from "@/lib/raster";
import { masked } from "./athalassa";
import { cyprus } from "./cyprus";

describe("band names", () => {
  it("recognises common sensor names", () => {
    expect(roleOfName("Red")).toBe("red");
    expect(roleOfName("RedEdge")).toBe("rededge");
    expect(roleOfName("Red Edge")).toBe("rededge");
    expect(roleOfName("red_668")).toBe("red");
    expect(roleOfName("NIR")).toBe("nir");
    expect(roleOfName("Near Infrared")).toBe("nir");
    expect(roleOfName("Blue (475 nm)")).toBe("blue");
    expect(roleOfName("green_560")).toBe("green");
    expect(roleOfName("Alpha")).toBe("alpha");
    expect(roleOfName("")).toBe(null);
    expect(roleOfName("Band 4")).toBe(null);
  });

  it("finds red, green and blue in any order, or none", () => {
    expect(rolesFromNames(["Blue", "Green", "Red", "RedEdge", "NIR"])).toEqual({ red: 2, green: 1, blue: 0 });
    expect(rolesFromNames(["NIR", "RedEdge", "Red", "Green", "Blue", "Alpha"])).toEqual({ red: 2, green: 3, blue: 4 });
    expect(rolesFromNames(["", "", "", "", ""])).toBeNull();
    expect(rolesFromNames(["Green", "Red", "RedEdge", "NIR"])).toBeNull();
    expect(rolesFromNames(["Red", "Red", "Green", "Blue"])).toBeNull();
  });
});

describe("orthomosaic kind", () => {
  it("reads an ordinary 8-bit RGBA mosaic as RGB, with no choices", async () => {
    const info = await describeBands(masked());
    expect(info.kind).toBe("rgb");
    expect(info.count).toBe(4);
  });
});

describe("stretch", () => {
  it("maps the Cyprus mosaic and a scaled copy to the same bytes", async () => {
    const { rgb, info } = await cyprus();
    const grid = { originX: info.minX, originY: info.maxY, res: info.resX, width: 64, height: 64 };
    const planes = (await sampleRaster(rgb, grid, [0, 1, 2], false)) as Float32Array[];
    const scaled = planes.map((plane) => Float32Array.from(plane, (value) => value / 32768));
    const a = stretchToBytes(planes);
    const b = stretchToBytes(scaled);
    expect(Math.max(...a[2])).toBeLessThanOrEqual(250);
    for (let band = 0; band < 3; band++) expect(Array.from(a[band])).toEqual(Array.from(b[band]));
  });
});

it("uses real Cyprus red and green planes for a vegetation index", async () => {
  const { rgb, info } = await cyprus();
  const grid = { originX: info.minX, originY: info.maxY, res: info.resX, width: 8, height: 1 };
  const planes = (await sampleRaster(rgb, grid, [0, 1], false)) as Float32Array[];
  const index = vegetationIndex(planes[1], planes[0]);
  expect(index).toHaveLength(8);
  expect(Array.from(index).every((value) => Number.isFinite(value))).toBe(true);
});
