# Confetti preview from full-size shop renders

The painting page checks for local files from the full-resolution shop cache. Analysis only runs when the user opens the preview. It uses the existing gallery and never requests another image from a shop. Missing files, personal photos and older thumbnail caches are excluded.

For each axis the app samples 79 lines and measures the colour difference between adjacent pixels. It searches for a repeating tile on both axes by testing whole numbers of drills. Each sample is grouped by its position within a tile, so fractional pixels per drill work across the full picture. For example, 421 columns can fit in 6,191 pixels. The two axes must agree on spacing to within 0.75 pixels across the shorter side. The detector uses the picture alone and leaves the kit’s recorded drill count unchanged.

The smallest tile scoring within 90% of the best match must span 5–64 pixels per drill. At least half the variation on each axis must follow the repeat, with an edge peak near a tile boundary of at least 1.35 times the mean (1.6 below 10 pixels to reduce JPEG block artefacts). A comparable finer repeat rules out grouping multiple drills together. The limits are 16 or more drills per side, 400,000 cells and 16,384 source pixels per side. The app skips an image when those checks fail.

A drill colour is the mean of nine samples in a 3 × 3 arrangement. The same method applies to the whole kit and every section.

- **Kit palette** uses the project’s existing drill list, including any swatches resolved from the local drill catalogue. At least two distinct six-digit RGB swatches are required. A kit with a count alone has no preview. Matching starts with the closest shade by squared RGB distance. Ties favour the lower RGB value. Identical swatches count once, even across finishes. Neighbours matched to the same shade normally count as unchanged. Different matches count as a change if any sampled RGB channel differs by at least 28. For smaller differences, the sample difference projected onto the line between the two swatches must span at least half the distance between them. This reduces false changes when sparkle or compression pushes a single colour either side of the midpoint, while still allowing two close swatches to count.
- **Partial palette** uses the available swatches and reports the number missing. The match count is the number of distinct available shades assigned to one or more visible drills. A missing shade may be mistaken for a nearby shade. Identical swatches across finishes appear once in the comparison.

**Quantity adjustment** uses recorded drill quantities only when all entries have counts and the total for usable swatches is within 5% of the detected grid size. Duplicate swatches share a count. Before masking cuts, the preview samples up to 4,096 drills at evenly distributed intervals, varying the position within each interval to avoid repeatedly sampling the same columns. A transparent sample disables the adjustment.

Overrepresented shades receive a higher distance cost and underrepresented ones a lower cost. Up to ten passes adjust each cost by the log of the ratio of observed to expected counts with half a drill added to both. The multiplier starts at 240 and decreases each pass. Each adjustment to the original squared RGB distance is limited to ±1,600. Exact swatches always win. The preview retains the pass with the smallest sum of absolute differences in shade proportions, including the original matches. It stops early below 0.1 total difference. This allows rounded counts and leaves missing colours unmatched.

**Glare filtering** works inside a cut. A sample within five RGB units (Euclidean distance) of its matched swatch stays unchanged. Otherwise the preview looks at the eight surrounding positions. A neighbour must be visible in the same cut, within 18 RGB units, with the largest and smallest signed channel differences at most eight apart. That last check favours brightness shifts over colour changes. With at least two such neighbours, the preview averages their original samples with the centre and matches it again. Changes never feed back into the next average. A drill surrounded by contrasting colours keeps its own sample.

When the quantity adjustment improves the sample, a channel difference of 23 qualifies as a clear change between different matches. Below 13, both samples must be within five RGB units of their respective swatches. The projection rule still applies below 23. If the adjustment mapped both samples to the same swatch, a change of at least 20 in one channel still separates their runs if the largest and smallest signed channel differences are also at least 20 apart. This protects distinct colours that share a match. It does not identify another swatch. Since the adjustment uses the recorded amounts, closer agreement with them alone cannot establish that individual drills were identified correctly.

All cut measurements are estimates from the render. The number of symbols, exact drill colours and time required cannot be inferred from it. Facets, compression and similar colours can bias the result. Regular textures can imitate a drill grid. Cropped or rescaled renders can fail detection.

## Measuring work within cuts

The preview uses saved sections, or temporary 10 × 10 cm cuts based on the kit dimensions. If dimensions are missing or the grid would exceed the supported limits, it uses an 8 × 8 preview. Drill centres determine membership, including the partial right and bottom cuts. Excluded sections and transparent samples are skipped. All four percentages use visible drill counts as their denominator. Whole-kit percentages sum the counts across cuts before dividing.

- **Confetti** counts drills in side-connected groups of one to three. **Colour blocking** counts drills in groups of at least nine containing a solid 2 × 2 square. These are working definitions. They leave some drills in neither category.
- A flood fill starts at the next unassigned drill in reading order. A drill must match both the adjacent drill and the starting drill, which limits drift across gradual colour changes. A group stops at a cut boundary.
- **Horizontal** and **vertical** coverage use independent runs across rows and down columns. Each drill must match the previous drill and the first drill of the run. Gaps and cut edges break a run. In a run of length L, a tool of size N covers N × floor(L / N) drills. Both directions may cover the same drill. The preview keeps run lengths in memory so changing the tool does not require another image read.

**Number of colours** counts distinct swatches supported by the connected patches in each cut. Each patch contributes its exact matches if present. Otherwise it contributes the most frequent match, breaking ties by lower RGB value. Even a single drill can contribute a shade. This stops a visually continuous patch from adding shades whenever its samples straddle a palette boundary. The separate palette match indicator includes all visible matches before this patch vote. The whole-kit figure comes from the saved kit count, falling back to distinct code and finish pairs in the drill list. A confirmed local list takes priority. A missing swatch still contributes to the kit total. The preview reports matched shades separately. It does not force the number of matches to agree with the list. Kit-wide quantities give no positions and can be rounded.

The translucent overlay uses actual section proportions over the uncropped render. Physical perforations can differ. Similar colours can merge separate symbols into one apparent block and overstate placement opportunities. A shop watermark may interrupt runs. The app saves no analysis or chart and changes no progress, sessions or pace data.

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
