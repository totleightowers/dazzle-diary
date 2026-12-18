// Dimensions are stored in cm, row-major from the upper left. null = unpainted background.
export function geometry(g) {
  const { width, height, stepX, stepY } = g;
  if (g.version !== 1 || ![width, height, stepX, stepY].every(x => Number.isFinite(x) && x >= .001 && x <= 10000))
    throw new Error('Enter positive canvas and section dimensions.');
  const count = (size, step) => Math.max(1, Math.ceil(size / step - 1e-9));
  const cols = count(width, stepX), rows = count(height, stepY);
  if (cols * rows > 1600) throw new Error('Choose larger sections (maximum 1,600).');
  const spans = (n, size, step) => Array.from({ length: n }, (_, i) => Math.min(size - i * step, step));
  return { cols, rows, widths: spans(cols, width, stepX), heights: spans(rows, height, stepY) };
}

export function makeGrid(width, height, stepX, stepY, unit = 'cm') {
  const k = unit === 'in' ? 2.54 : 1;
  const g = { version: 1, width: width * k, height: height * k,
    stepX: (stepX ?? width) * k, stepY: stepY * k };
  const { cols, rows } = geometry(g);
  return { ...g, cells: Array(cols * rows).fill(0) };
}

export function gridProgress(g) {
  const { cols, rows, widths, heights } = geometry(g);
  if (!Array.isArray(g.cells) || g.cells.length !== cols * rows) throw new Error('Invalid section count.');
  let done = 0, area = 0, full = true;
  for (const [i, value] of g.cells.entries()) {
    if (value === null) continue;
    if (![0, 25, 50, 75, 100].includes(value)) throw new Error('Invalid section progress.');
    const weight = widths[i % cols] * heights[Math.floor(i / cols)];
    area += weight;
    done += weight * value;
    if (value !== 100) full = false;
  }
  if (!area) throw new Error('Include at least one section.');
  return full ? 100 : Math.min(99.99, Math.round(100 * done / area) / 100);
}
