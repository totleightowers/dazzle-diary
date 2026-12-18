# Labelled chart experiment

For a rectangular grid of user-supplied symbols, each horizontal and vertical edge between two known, painted cells contributes one comparison. Switching fraction is the number of unlike pairs divided by the number compared. No pairs means unavailable. Shannon entropy is the sum of −p log₂ p over observed symbol fractions. The small-region statistic is the fraction of labelled cells in four-connected, same-label components of size one to three. Both measures are unavailable with no known cells.

A cell centre falls into the saved section containing that position on the canvas. Weighting at the right and bottom edges follows actual section widths and heights. A manually excluded section overrides labels. Coverage is known divided by known plus unknown, with blanks excluded. These measures depend on label accuracy and alignment. Region sizes depend on section boundaries.

| Synthetic 2 × 2 chart | Different edges | Entropy in bits | Small-region fraction |
|---|---:|---:|---:|
| Uniform | 0/4 | 0 | 0 |
| Two horizontal stripes | 2/4 | 1 | 1 |
| Checkerboard | 4/4 | 1 | 1 |

The experiment accepts no images. It makes no recognition, physical density or time claims. Timers currently belong to projects, so the available data cannot validate a section-specific effort model. Before considering such a model, collect consented, timed section pairs, split by whole project, fit using training projects only and compare absolute hour error against an area-only pace baseline on held-out projects of the same shape. Report sample sizes, missing data and error by painter. Keep the current pace model until an improvement is demonstrated on unseen projects.
