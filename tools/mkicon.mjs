// Render the same SVG for the web, legacy launchers and Android adaptive masks.
// Uses the optional Playwright installation shared with performance.mjs.
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = new URL('../', import.meta.url);
const svg = await readFile(new URL('app/icon.svg', root), 'utf8');
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(svg);
  async function render(path, size, layer = 'full') {
    await page.setViewportSize({ width: size, height: size });
    await page.evaluate(layer => {
      const icon = document.querySelector('svg');
      icon.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
      const bg = document.getElementById('background');
      const mark = document.getElementById('foreground');
      bg.setAttribute('rx', layer === 'full' ? 117 : 0);
      bg.style.display = layer === 'foreground' ? 'none' : '';
      mark.style.display = layer === 'background' ? 'none' : '';
      // Android exposes the central 72 of 108 dp, with a 66 dp safe circle.
      const scale = layer === 'foreground' ? 0.66 : layer === 'maskable' ? 0.85 : 1;
      mark.setAttribute('transform', 'translate(256 256) scale(' + scale + ') translate(-256 -256)');
    }, layer);
    const png = await page.screenshot({ omitBackground: true });
    await writeFile(new URL(path, root), png);
  }
  for (const size of [192, 512]) await render('app/icon-' + size + '.png', size);
  await render('app/icon-maskable.png', 512, 'maskable');
  for (const [density, scale] of Object.entries({mdpi:1, hdpi:1.5, xhdpi:2, xxhdpi:3, xxxhdpi:4})) {
    const prefix = 'android/res/mipmap-' + density + '/ic_launcher';
    await render(prefix + '.png', 48 * scale);
    for (const layer of ['background', 'foreground'])
      await render(prefix + '_' + layer + '.png', 108 * scale, layer);
  }
} finally {
  await browser.close();
}
