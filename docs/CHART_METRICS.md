# Confetti preview from full-size shop renders

The painting page checks for local files from the full-resolution shop cache. Analysis only runs when the user opens the preview. It uses the existing gallery and never requests another image from a shop. Missing files, personal photos and older thumbnail caches are excluded.

For each axis the app samples 79 lines and measures the colour difference between adjacent pixels. It looks for a common repeating tile on both axes. The first strong repeat within 90% of the best score must span 5–64 whole pixels per drill and tile the full image. At least half of the variation on each axis must follow the repeat, with an edge peak at least 1.6 times the mean near the tile boundary. The limits are 16 or more drills per side, 400,000 cells and 16,384 source pixels per side. The app skips an image when those checks fail.

A drill colour is the mean of nine samples in a 3 × 3 arrangement. A horizontal or vertical neighbour pair counts as visibly different if any averaged RGB channel differs by at least 28 on a 0–255 scale. This threshold is a heuristic. The percentage measures visible differences. The number of symbols, exact drill colours and time required cannot be inferred from it. Facets, compression and similar colours can bias the result. Regular textures can imitate a drill grid. Cropped or rescaled renders can fail detection.

Cell centres determine membership in saved sections. Transparent samples and excluded sections contribute no pairs. The overall figure includes pairs across section boundaries. Each map tile only counts its internal pairs. Without saved sections, an 8 × 8 map divides the picture for display. The app saves no analysis or chart and changes no progress, sessions, or pace data.

## Earlier labelled chart research

The original text-grid experiment remains available for reference in `app/core/confetti.js`. It has no input screen in the app.

For a rectangular grid of user-supplied symbols, each horizontal and vertical edge between two known, painted cells contributes one comparison. Switching fraction is the number of unlike pairs divided by the number compared. No pairs means unavailable. Shannon entropy is the sum of −p log₂ p over observed symbol fractions. The small-region statistic is the fraction of labelled cells in four-connected, same-label components of size one to three. Both measures are unavailable with no known cells.

A cell centre falls into the saved section containing that position on the canvas. Weighting at the right and bottom edges follows actual section widths and heights. A manually excluded section overrides labels. Coverage is known divided by known plus unknown, with blanks excluded. These measures depend on label accuracy and alignment. Region sizes depend on section boundaries.

| Synthetic 2 × 2 chart | Different edges | Entropy in bits | Small-region fraction |
|---|---:|---:|---:|
| Uniform | 0/4 | 0 | 0 |
| Two horizontal stripes | 2/4 | 1 | 1 |
| Checkerboard | 4/4 | 1 | 1 |

The experiment accepts no images. It makes no recognition, physical density or time claims. Timers currently belong to projects, so the available data cannot validate a section-specific effort model. Before considering such a model, collect consented, timed section pairs, split by whole project, fit using training projects only and compare absolute hour error against an area-only pace baseline on held-out projects of the same shape. Report sample sizes, missing data and error by painter. Keep the current pace model until an improvement is demonstrated on unseen projects.
