# Parcel

Parcel realigns plot boundaries on each drone orthomosaic for more accurate phenotyping. Georeferencing errors can shift a plot boundary onto the wrong plants, and the offset can vary between flights. Parcel moves each polygon without changing its size or shape.

Run Parcel locally on a desktop or laptop. Processing large images uses your computer’s memory and CPU.

## Run locally

[Download Parcel v1.0.0 for macOS or Windows](https://github.com/joseluislandivars/parcel/releases/download/v1.0.0/parcel-1.0.0.zip) and extract the ZIP before starting the app.

- **macOS** — Double-click the ZIP in Finder, then run the command below in Terminal if the folder is in Downloads. If you moved the folder, open Terminal there and run `bash start.sh`.
- **Windows** — Double-click **Start.cmd** in the extracted folder.

```sh
cd "$HOME/Downloads/parcel-1.0.0" && bash start.sh
```

Keep the terminal open while you work. Press **Ctrl+C** to stop.

The first launch needs internet access and can take several minutes. The launcher uses Node.js 24 if installed. Otherwise it downloads and verifies a copy in this folder. Reopen the same launcher to use the saved build.

**Manual setup** requires [Node.js 24](https://nodejs.org/). With nvm, run `nvm use 24` before `npm ci` in each new terminal. If needed, run `nvm install 24` first.

```sh
npm ci
npm run build
npm start
```

Open [127.0.0.1:3847](http://127.0.0.1:3847). If this port is busy, use the alternative address printed in the terminal. On later visits, run `npm start`. Your files stay in your browser. Set **Map style → None** to work without online basemaps.

## Example output

In the local app, choose **Load sample field → Run**. The [synthetic field](public/sample/) has 12 plots with a known offset of 0.30 m east and 0.15 m south. Parcel estimates a median shift of **0.338 m**. Compare the blue outlines with the green canopy.

![Original plot outlines and the same 12 polygons after Parcel moved them over the canopy.](docs/images/alignment.png)

<details>
<summary>Compare the original and adjusted outlines on the map</summary>

![Parcel sample run with dashed orange outlines before alignment, solid blue outlines after alignment, and a shift summary.](docs/images/sample-run.png)

</details>

## How Parcel aligns plots

1. **Load the layers.** Choose a zipped shapefile, GeoPackage, or GeoJSON, an RGB or multispectral orthomosaic, and a digital surface model (DSM). Use aligned GeoTIFFs in the same projected coordinate system. Parcel can reproject WGS84 GeoJSON. Check RGB band order and [ground control](https://agrilifelearn.tamu.edu/s/product/unmanned-aircraft-system-uas-manual/01t4x000005G3ZxAAK) first.
2. **Estimate canopy height.** Parcel uses a supplied canopy height model (CHM) first. Otherwise it subtracts an aligned digital terrain model (DTM) from the DSM. If the DTM is missing or registration fails, it subtracts the local fifth percentile of surface height in a 3 m window.
3. **[Fit the rows and plots](lib/v3.ts).** A linear discriminant uses color and texture to separate plants from alleys. Parcel combines standardized height and plant probability with NDVI and NDRE when the required bands are available. It moves each row together, then fits opposite plot edges along and across the row.
4. **[Check the shifts](lib/shift-safety.ts).** Parcel limits extreme offsets and checks neighbors and overlaps. Review warnings and compare **Original** with **Re-centered** before using the results.

For a large trial, enter a few **Rows** such as `1-4, 8` first. Leave the box empty for the full field. Export the adjusted polygons as a zipped shapefile, GeoPackage, or GeoJSON. The CSV reports `dx` and `dy` in the working coordinate system and `shift_m` in meters. The summary reports flags and shift statistics.

<details>
<summary>Development and tests</summary>

Run `npm run dev` for development. For the Python comparison test, activate a Python 3.12 virtual environment and run `python3 -m pip install -r requirements-dev.txt`. Then run `npm test` and `npm run lint`. With the production server running, use `npx playwright install chromium` and `npm run test:sample` for the browser test.

</details>

[Explore all field tools](https://joseluislandivars.github.io/field-tools/)

## Credits

Developed by **Jose L. Landivar Scott**. Parcel is a personal project and is not affiliated with or endorsed by Texas A&M AgriLife Research. [MIT license](LICENSE).

## How to cite

Jose L. Landivar Scott (2026). *Parcel* ([v1.0.0](https://github.com/joseluislandivars/parcel/releases/tag/v1.0.0)).
