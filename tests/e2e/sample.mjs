// Run with npm start in another terminal. No network or private imagery required.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("https://**", (route) => route.abort());
  await page.goto(process.env.PARCEL_BASE_URL ?? "http://127.0.0.1:3847");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.getByText("Running locally").waitFor();
  const units = page.getByRole("combobox", { name: "Units", exact: true });
  assert.equal(await units.inputValue(), "ft");
  assert.deepEqual(await units.locator("option").allTextContents(), ["ft · ft² · acres", "m · m² · ha"]);
  await units.selectOption("m");
  assert.equal(await button("Load sample field").count(), 0);
  assert.equal(await page.getByRole("heading", { name: "Parcel", exact: true }).count(), 1);
  assert.equal(await page.locator(".language-pill p").count(), 0);
  assert.equal(await page.getByText("Re-center plot boundaries on the orthomosaic.").count(), 0);
  for (const lang of ["pt", "es", "en"]) {
    await page.locator(".language-pill button").filter({ hasText: lang }).click();
    await page.waitForFunction((id) => document.documentElement.lang === id, lang);
    assert.equal(await page.locator(".language-pill [aria-pressed=true]").count(), 1);
    assert.equal(await page.locator("footer strong").textContent(), "Jose L. Landivar Scott");
    assert.match(await page.locator("footer").textContent(), /Texas A&M AgriLife Research/);
  }
  const credits = page.locator("details.maplibregl-ctrl-attrib");
  const toggle = credits.locator("summary");
  await toggle.waitFor();
  assert.equal(await credits.evaluate(el => el.open), false);
  const legend = await page.locator(".map-legend").boundingBox();
  const info = await toggle.boundingBox();
  assert.ok(Math.abs(legend.y + legend.height / 2 - info.y - info.height / 2) < 2);
  await toggle.click();
  assert.equal(await credits.evaluate(el => el.open), true);
  await toggle.click();
  await page.getByLabel("Boundary", { exact: true }).setInputFiles("public/sample/plots.geojson");
  await page.getByLabel("Orthomosaic", { exact: true }).setInputFiles("public/sample/mosaic.tif");
  await page.getByLabel("DSM", { exact: true }).setInputFiles("public/sample/surface.tif");
  await page.getByText("plots.geojson", { exact: true }).waitFor();
  await page.getByText("mosaic.tif", { exact: true }).waitFor();
  await page.getByText("surface.tif", { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector("fieldset")?.disabled);
  const run = button("Align plots");
  await run.click();
  await button("Cancel").click();
  assert.equal(await button("CSV").count(), 0);
  await run.click();
  await page.getByRole("heading", { name: "Downloads" }).waitFor();
  await button("CSV").waitFor();
  assert.equal(await page.locator(".alignment-summary").count(), 0);
  assert.ok(await page.locator(".map-root.maplibregl-map").evaluate((el) => el.clientHeight > 300));
  for (const format of ["CSV", "Excel", "GeoJSON", "Shapefile", "GeoPackage"]) {
    const [file] = await Promise.all([page.waitForEvent("download"), button(format).click()]);
    const bytes = await readFile(await file.path());
    assert.ok(bytes.length > 0);
    if (format === "GeoJSON") {
      const { features } = JSON.parse(bytes.toString());
      assert.equal(features.filter((f) => f.geometry.type === "Polygon").length, 80);
    }
    if (format === "CSV") {
      const [header, ...rows] = bytes.toString().trim().split(/\r?\n/);
      assert.equal(rows.length, 80);
      const column = (key) => rows.map((r) => Number(r.split(",")[header.split(",").indexOf(key)]));
      const dx = column("dx"), dy = column("dy");
      assert.ok(column("shift_m").every((m, i) => Math.abs(m - Math.hypot(dx[i], dy[i])) < 0.002));
    }
    if (format === "Excel") assert.equal(file.suggestedFilename(), "plots_recentered.xlsx");
  }
  for (const [lang, heading] of [["es", "Descargas"], ["pt", "Downloads"], ["en", "Downloads"]]) {
    await page.locator(".language-pill button").filter({ hasText: lang }).click();
    await page.getByRole("heading", { name: heading }).waitFor();
    assert.equal(await button("Excel").count(), 1);
  }
  const advanced = page.locator("details").filter({ has: page.getByText("Advanced", { exact: true }) });
  assert.equal(await advanced.evaluate(node => node.open), false);
  await advanced.locator("summary").click();
  const first = page.locator(".field input").first();
  const metres = await first.inputValue();
  assert.equal(await units.inputValue(), "m");
  await units.selectOption("ft");
  assert.ok(Math.abs(Number(await first.inputValue()) - Number(metres) / 0.3048) < 0.00001);
  assert.equal(await page.locator(".unit-picker option:checked").count(), 1);
  const [download] = await Promise.all([page.waitForEvent("download"), button("CSV").click()]);
  const data = await readFile(await download.path(), "utf8");
  assert.match(await page.getByText(/^Median shift/).innerText(), / ft$/);
  assert.match(data, /dx_ft,dy_ft,shift_ft/);
  await units.selectOption("m");
  assert.equal(await first.inputValue(), metres);
  assert.equal(await button("CSV").count(), 1);
  await units.selectOption("ft");
  await first.fill("1");
  await units.selectOption("m");
  assert.equal(Number(await first.inputValue()), 0.3048);
  await page.locator(".field input").first().fill("0.1");
  assert.equal(await button("CSV").count(), 0);
  await button("Clear").click();
  await page.getByText("mosaic.tif", { exact: true }).waitFor({ state: "hidden" });
  assert.equal(await button("Load sample field").count(), 0);
  const headerHeights = [];
  for (const width of [1280, 820, 375]) {
    await page.setViewportSize({ width, height: 760 });
    const sheet = await page.locator(".results-sheet").boundingBox();
    const bar = await page.locator(".language-pill").boundingBox();
    assert.ok(bar.width < 150 && bar.height <= 44);
    assert.equal(await page.locator(".language-pill button").count(), 3);
    const langSwitch = await page.locator(".language-pill [role=group]").boundingBox();
    headerHeights.push(bar.height);
    assert.equal(await page.locator(".language-pill p").count(), 0);
    assert.ok(Math.abs(langSwitch.height - 32) < 1);
    assert.ok(Math.abs((bar.y + bar.height / 2) - (langSwitch.y + langSwitch.height / 2)) < 2);
    if (width !== 1280) assert.ok(bar.x + bar.width <= sheet.x || bar.y + bar.height <= sheet.y);
    assert.ok(await page.locator(".results-sheet").evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  assert.ok(headerHeights.every((height) => Math.abs(height - headerHeights[0]) < 1));
  assert.deepEqual(errors, []);
  console.log("Sample field, cancellation, exports, languages and responsive controls passed.");
} finally {
  await browser.close();
}
