# Parcel

Parcel realigns plot boundaries on each drone orthomosaic for more accurate phenotyping. Georeferencing errors can shift a plot boundary onto the wrong plants, and the offset can vary between flights. Parcel moves each polygon without changing its size or shape.

Run Parcel locally on a desktop or laptop. Processing large images uses your computer’s memory and CPU.


## Map detail

Pause after zooming in to see a sharper window on compatible 8-bit RGB GeoTIFFs. The app uses the available processor and memory hints to limit the window to 1,280–2,304 pixels per side. It reads only the needed region, using a suitable overview when available. If the source blocks are too large, the overview stays visible. Zoom in further or use a tiled GeoTIFF with overviews for very large mosaics. The detail layer is for viewing only and pauses during processing.

## Run locally

[Download Parcel v1.3.1 for macOS or Windows](https://github.com/joseluislandivars/parcel/releases/download/v1.3.1/parcel-1.3.1.zip) and extract the ZIP. The launcher sets up Node.js 24 automatically. The first launch needs internet and may take a few minutes.

- **Windows** — Double-click **Start.cmd** in the extracted folder.
- **macOS** — In Finder, right-click the extracted folder, choose **Open in Terminal** and run the command below.

```sh
bash start.sh
```

Keep the terminal open. If your browser doesn’t open automatically, use the address next to **Ready at**. Press **Ctrl+C** to stop. Repeat the same steps to reopen the app.

Your files stay on your computer. Choose **Map style → None** to work without online basemaps.

Large mosaics without built-in previews appear in sections as they load. The map shows preview progress separately from processing. For faster loading, copy files from a network drive to local storage. The preview does not change the source files or the data used for analysis.

Choose **Align plots** to use the suggested values. Open **Advanced** to review or adjust them.

Measurements default to feet, square feet and acres. Choose **Units** to switch to metres, square metres and hectares. Switch at any time to update settings, results and downloads. Parcel converts the shift distances and keeps map coordinates in their original projection.

## Cyprus sample

Open the plot outlines, RGB mosaic, surface and terrain models from [public/sample](public/sample). Inspect the proposed shifts before accepting them. The original outlines have no added offset. Ordinary 8-bit RGB values retain their byte scale during resampling.

## Data tips

- For best results, fly within about 2 hours of solar noon. Low morning or afternoon sun casts long shadows beside the rows, and Parcel can mistake shadow for canopy, which shifts plots toward the shadow side.

## How Parcel aligns plots

Each worker reuses decoded imagery between rows of the same run, with up to 96 MiB of cached tiles across its input layers. Other arrays for alignment use additional memory. The row search computes only the valid correlation region and reuses its transform buffers. These are local implementation choices.

1. **Load the layers.** Choose a zipped shapefile, GeoPackage, or GeoJSON, an RGB or multispectral orthomosaic, and a digital surface model (DSM). Use aligned GeoTIFFs in the same projected coordinate system. Parcel can reproject WGS84 GeoJSON. Check RGB band order and ground control first.
2. **Estimate canopy height.** Parcel uses a supplied canopy height model (CHM) first. Otherwise it subtracts an aligned digital terrain model (DTM) from the DSM. If the DTM is missing or registration fails, it subtracts the local fifth percentile of surface height in a 3 m window.
3. **[Fit the rows and plots](lib/v3.ts).** A linear discriminant uses color and texture to separate plants from alleys. Parcel combines standardized height and plant probability with NDVI and NDRE when the required bands are available. It moves each row together, then fits opposite plot edges along and across the row.
4. **[Check the shifts](lib/shift-safety.ts).** Parcel limits the combined row and plot shift along the long axis to the chosen limit. It rejects jumps beyond half the plot length and moves that push a boundary farther outside the mosaic (mosaic_edge). It checks neighbors and overlaps. Touching plots may stay fixed because there is no free space between them. Review warnings and compare **Original** with **Re-centered** before using the results.

**RGB alignment.** Parcel locates paired green edges along the plot. For plots at least three times as long as they are wide, it also checks 11 cross-sections for a single plant band. At least six sections must agree, with support from both halves. Parcel uses their median center only when the move improves centering in a majority of usable sections and preserves sampled green cover.

If the sections are inconclusive, Parcel uses the paired-edge fit across the plot. Neighboring plots can veto these fallback moves. A disagreement no longer resets an entire RGB row. Limits on movement, mosaic extent and overlap still apply. Each plot keeps its shape, orientation and identifiers.

The method assumes no particular sun direction. Sparse plants, dry vegetation and weeds can still confuse the fit. A DSM is still required. Multispectral runs with NIR retain the previous fit. Review the overlay before using the results. [Previous release v1.2.9](https://github.com/joseluislandivars/parcel/releases/tag/v1.2.9).

**Row assignment.** Parcel respects supplied row and column numbers. When inferring rows, it limits how far a group of centers can spread across the field. If staggered centers would join several rows together, Parcel checks whether the columns have equal counts, consistent spacing and little drift. Only then does it match plots by their position within each column. Check inferred numbering before applying a row filter.

**Local processing.** Parcel fits independent rows with up to six workers. The number depends on estimated grid size, processors and available browser hardware information. Failed helpers can retry a row, with a serial fallback. Registration uses the full analysis tile even when its side length is not a power of two. It refines the correlation peak to a tenth of a pixel in both directions. Actual accuracy depends on image alignment and terrain detail.

For a large trial, enter a few **Rows** such as `1-4, 8` first. Leave the box empty for the full field. Export the adjusted polygons as a zipped shapefile, GeoPackage, or GeoJSON. The CSV and Excel files report `dx` and `dy` in the working coordinate system and `shift_m` in meters.

<details>
<summary>Development and tests</summary>

Run `npm run dev` for development. For the Python comparison test, activate a Python 3.12 virtual environment and run `python3 -m pip install -r requirements-dev.txt`. Then run `npm test` and `npm run lint`. With the production server running, use `npx playwright install chromium` and `npm run test:sample` for the browser test.

</details>

[Explore all field tools](https://joseluislandivars.github.io/field-tools/)

## Credits

Developed by **Jose L. Landivar Scott**. Parcel is a personal project and is not affiliated with or endorsed by Texas A&M AgriLife Research. [MIT license](LICENSE).

## Research and sources

### Papers and books

- Bluestein, L. (1970). [A linear filtering approach to the computation of discrete Fourier transform](https://doi.org/10.1109/TAU.1970.1162132). *IEEE Transactions on Audio and Electroacoustics*, 18(4), 451–455.

  **DTM registration.** Parcel uses chirp convolution to compute a fast transform for arbitrary tile sizes while keeping the original sampling grid.

- Guizar-Sicairos, M., Thurman, S. T., & Fienup, J. R. (2008). [Efficient subpixel image registration algorithms](https://doi.org/10.1364/OL.33.000156). *Optics Letters*, 33(2), 156–158.

  **Subpixel shifts.** Parcel evaluates a local upsampled transform around the correlation peak. Tile placement, acceptance checks and the elevation plane fit are local choices.

- Fisher, R. A. (1936). [The use of multiple measurements in taxonomic problems](https://doi.org/10.1111/j.1469-1809.1936.tb02137.x). *Annals of Eugenics*, 7(2), 179–188.

  **Plant classification.** Background on linear discriminant analysis. Parcel [classifies plant and soil pixels](lib/v3.ts) from color and texture. The row alignment and [shift checks](lib/shift-safety.ts) are Parcel’s own implementation.

- Otsu, N. (1979). [A threshold selection method from gray-level histograms](https://doi.org/10.1109/TSMC.1979.4310076). *IEEE Transactions on Systems, Man, and Cybernetics*, 9(1), 62–66.

  Parcel adapts Trace’s 128-bin threshold for normalized excess green. The sample cap of 65,536 grid cells and the sensitivity settings are local choices.

- Patrignani, A., & Ochsner, T. E. (2015). [Canopeo: A powerful new tool for measuring fractional green canopy cover](https://doi.org/10.2134/agronj15.0150). *Agronomy Journal*, 107(6), 2312–2320.

  Parcel uses the RGB ratios and excess green test to estimate cover. The alignment rules are local to Parcel and require independent field validation.

### Data

- Sajjad, N., Kamilaris, A., Pallides, A., & Padubidri, C. (2026). [UAV-LiDAR Dataset for High-Throughput Phenotyping of Triticale and Durum Wheat Genotypes in Athalassa, Cyprus (2024–2025)](https://doi.org/10.5281/zenodo.23529043). *Zenodo*, record 23529043. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

  The video shifts outlines 25 cm north for illustration. Sample outlines retain their source positions. See [sample processing](public/sample).

### Software

- Landivar Scott, J. L. (2026). [Trace v1.2.6](https://github.com/joseluislandivars/trace/tree/v1.2.6). GitHub, MIT.

  Parcel adapts Trace’s automatic vegetation mask to sample existing plots.

- Schindler, F., & contributors. [GeoTIFF.js](https://github.com/geotiffjs/geotiff.js), v3.0.5. GitHub, MIT.

  Reads image windows for plot alignment.

## How to cite

Jose L. Landivar Scott (2026). *Parcel* ([v1.3.1](https://github.com/joseluislandivars/parcel/releases/tag/v1.3.1)).

## Support

- **Stars:** If you find this tool useful, please click the ⭐ **Star** button at the top of this GitHub page!
