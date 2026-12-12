// CEP requires both menu icon paths. Use the same transparent Blitframe artwork for each theme.
import fs from 'node:fs';
import { PNG } from 'pngjs';

const source = PNG.sync.read(fs.readFileSync('src/panel/components/blitframe-mark.png'));
const size = 23;
const icon = new PNG({ width: size, height: size });
const scale = source.width / size;
const shift = (source.width - source.height) / 2;
const samples = 24;

// Average premultiplied colours to preserve the thin, partially transparent rails.
for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    const rgb = [0, 0, 0];
    let alpha = 0;
    for (let sy = 0; sy < samples; sy++) {
      const row = Math.floor((y + (sy + 0.5) / samples) * scale - shift);
      if (row < 0 || row >= source.height) continue;
      for (let sx = 0; sx < samples; sx++) {
        const col = Math.floor((x + (sx + 0.5) / samples) * scale);
        const offset = (row * source.width + col) * 4;
        const a = source.data[offset + 3];
        alpha += a;
        for (let c = 0; c < 3; c++) rgb[c] += source.data[offset + c] * a;
      }
    }
    const i = (y * size + x) * 4;
    if (alpha) for (let c = 0; c < 3; c++) icon.data[i + c] = Math.round(rgb[c] / alpha);
    icon.data[i + 3] = Math.round(alpha / (samples * samples));
  }
}

fs.mkdirSync('src/icons', { recursive: true });
const png = PNG.sync.write(icon);
for (const theme of ['dark', 'light']) fs.writeFileSync('src/icons/panel-' + theme + '.png', png);
