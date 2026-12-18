import fs from 'node:fs';
import path from 'node:path';

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ENTITIES[c]);
const num = (v, d = 1) => (typeof v === 'number' ? v.toFixed(d) : '');

const STYLE = `body{font:15px/1.5 system-ui;margin:2rem auto;max-width:1400px;padding:0 1rem;background:#fff;color:#1b1b1b}
section{border-left:5px solid #999;padding:.2rem 1rem;margin:1.5rem 0}
.pass{border-color:#2d8a4e}.fail{border-color:#c77700}.error{border-color:#b3261e}
h2{font-size:1.1rem;margin:.3rem 0}p{margin:.2rem 0}figure{margin:.5rem 0}
img{max-width:100%;max-height:520px}figcaption{color:#555}summary{cursor:pointer}`;

const video = (r, name) => encodeURI(`file:///${r.folder}/${name}`);

function list(title, items) {
  if (!items?.length) return '';
  return `<details><summary>${title}: ${items.length}</summary><ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>`;
}

function section(r, threshold) {
  const s = r.compare;
  const at = encodeURIComponent(r.name);
  const state = r.error ? 'error' : s?.vmaf >= threshold ? 'pass' : 'fail';
  const score = s
    ? `VMAF <b>${num(s.vmaf)}</b>, lowest frame ${num(s.vmafMin)}, ${s.below} of ${s.frames} frames under ${threshold}. SSIM Y ${num(s.ssim?.y, 3)} U ${num(s.ssim?.u, 3)} V ${num(s.ssim?.v, 3)}`
    : 'Not compared';
  const images = (s?.worst ?? []).map(
    (w) =>
      `<figure><img loading="lazy" src="${at}/worst_${String(w.frame).padStart(4, '0')}.png"><figcaption>Frame ${w.frame}, VMAF ${num(w.vmaf)}</figcaption></figure>`,
  );
  return `<section class="${state}"><h2>${esc(r.name)}</h2>
<p>${r.error ? esc(r.error) : score}</p>
<p>${r.width} x ${r.height}, ${r.fps} fps, ${r.durationFrames} frames, ${r.import?.layers ?? '?'} layers. <a href="${video(r, 'render_ae.mp4')}">After Effects</a> <a href="${video(r, 'render_engine.mp4')}">Engine</a></p>
${list(
  'Differences between data.json and the imported project',
  r.audit?.map((a) => `${a.comp} / ${a.layer}: ${a.text}`),
)}
${list(
  'Importer errors and warnings',
  r.import?.notes?.map((n) => `${n.severity}: ${n.comp} / ${n.layer}: ${n.message}`),
)}
${list('Importer log lines not counted as warnings', r.import?.uncounted)}
${list('Problems in data.json', r.dataProblems)}
${list('Engine crashes and debug breaks', r.engine?.stacks)}
${list('Engine messages', r.engine?.messages)}
<details ${state === 'pass' ? '' : 'open'}><summary>Worst frames: After Effects, engine, difference x3</summary>${images.join('')}</details></section>`;
}

export function writeReport(out, threshold) {
  const results = fs
    .readdirSync(out, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(out, e.name, 'result.json')))
    .map((e) => JSON.parse(fs.readFileSync(path.join(out, e.name, 'result.json'), 'utf8')))
    .sort((a, b) => (a.compare?.vmaf ?? -1) - (b.compare?.vmaf ?? -1));
  const passed = results.filter((r) => !r.error && r.compare?.vmaf >= threshold).length;
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(results, null, 1));
  fs.writeFileSync(
    path.join(out, 'index.html'),
    `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>Import stress test</title><style>${STYLE}</style>
<h1>After Effects import against MivEngine</h1>
<p>${results.length} projects, ${passed} at VMAF ${threshold} or higher. Lowest scores first.</p>
${results.map((r) => section(r, threshold)).join('\n')}</html>`,
  );
}
