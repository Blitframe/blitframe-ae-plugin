import fs from 'node:fs';
import { winter } from './winter.mjs';
import os from 'node:os';
import path from 'node:path';

// The round-trip corpus, run by hand on a machine with After Effects and the development build installed (npm run build). Each case is a
// project folder holding data.json; the cases file lists one folder per line.
//
//   npm run corpus -- winter <before/data.json> <after/data.json>   check the existing Winter template after appending VIbex Deluxe
//   npm run corpus -- run <cases.txt> <out>                 imports each case into a fresh project and exports it to <out>/<name>
//   npm run corpus -- compare <cases.txt> <baseline> <out>  every exported file byte for byte against an earlier run
//   npm run corpus -- gradients <cases.txt> <out>           each gradient's end colours and opacities, case vs export
//   npm run corpus -- roundtrip <cases.txt> <out>           how each export renders against its case, ignoring naming and layout
//
// The development panel runs a job file when it opens; `run` writes the job, reloads the panel through its debug port (.debug) and
// waits for the last result.

const DEBUG_PORT = 8092;
const [command, ...args] = process.argv.slice(2);

function cases(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

const nameOf = (folder) => path.basename(folder.replace(/[\\/]+$/, ''));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

async function reloadPanel() {
  const targets = await (await fetch(`http://localhost:${DEBUG_PORT}/json`)).json();
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'location.reload()' } }));
  await new Promise((r) => setTimeout(r, 300));
  ws.close();
}

async function run(casesFile, out) {
  const list = cases(casesFile);
  const resultPath = path.join(os.tmpdir(), 'blitframe-corpus-result.json');
  fs.rmSync(resultPath, { force: true });
  const steps = list.map((c) => ({
    action: 'import',
    freshProject: true,
    source: path.resolve(c),
    exportTo: path.join(path.resolve(out), nameOf(c), 'data.json'),
  }));
  fs.writeFileSync(path.join(os.tmpdir(), 'blitframe-panel-job.json'), JSON.stringify({ steps, resultPath }));
  try {
    await reloadPanel();
  } catch {
    console.log(`No panel on debug port ${DEBUG_PORT}; open Window > Extensions > Blitframe for After Effects (dev) in After Effects.`);
  }
  let shown = 0;
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    if (!fs.existsSync(resultPath)) continue;
    let result;
    try {
      result = readJson(resultPath);
    } catch {
      continue;
    }
    for (const r of result.results.slice(shown)) {
      const o = r.outcome ?? {};
      const ok = o.import ? o.import.ok && o.export?.ok : o.ok;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${nameOf(r.step.source)} ${(r.ms / 1000).toFixed(1)} s${ok ? '' : ' ' + JSON.stringify(o).slice(0, 300)}`);
    }
    shown = result.results.length;
    if (result.final) break;
  }
  console.log(`${shown} of ${list.length} cases ran`);
}

function filesUnder(root) {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else out.push(r);
    }
  };
  if (fs.existsSync(root)) walk(root, '');
  return out.sort();
}

function compare(casesFile, baseline, out) {
  let same = 0;
  const different = [];
  for (const c of cases(casesFile)) {
    const name = nameOf(c);
    const a = path.join(baseline, name);
    const b = path.join(out, name);
    const fa = filesUnder(a);
    const fb = filesUnder(b);
    const problems = [];
    for (const f of new Set([...fa, ...fb])) {
      if (!fa.includes(f)) problems.push('only in new: ' + f);
      else if (!fb.includes(f)) problems.push('missing: ' + f);
      else if (!fs.readFileSync(path.join(a, f)).equals(fs.readFileSync(path.join(b, f)))) problems.push('differs: ' + f);
    }
    if (problems.length) different.push(name + '\n   ' + problems.slice(0, 8).join('\n   '));
    else same++;
  }
  for (const d of different) console.log(d);
  console.log(`${same} identical, ${different.length} different`);
  if (different.length) process.exitCode = 1;
}

function gradientsOf(data) {
  const found = [];
  const walk = (x, where) => {
    if (Array.isArray(x)) return x.forEach((v) => walk(v, where));
    if (!x || typeof x !== 'object') return;
    if ((x.ty === 'gf' || x.ty === 'gs') && x.g) found.push({ where: where + '/' + x.nm, g: x.g });
    for (const [k, v] of Object.entries(x)) walk(v, k === 'it' || k === 'shapes' ? where + '/' + x.nm : where);
  };
  for (const l of data.layers ?? []) walk(l, 'root/' + l.nm);
  for (const a of data.assets ?? []) for (const l of a.layers ?? []) walk(l, (a.nm ?? a.id) + '/' + l.nm);
  return found;
}

function gradientEnds(g) {
  let k = g.k && typeof g.k === 'object' && !Array.isArray(g.k) ? g.k.k : g.k;
  if (k?.[0] && typeof k[0] === 'object') k = k[0].s;
  const colours = Array.from({ length: g.p }, (_, i) => k.slice(i * 4 + 1, i * 4 + 4));
  const opacities = k.slice(g.p * 4).filter((_, i) => i % 2 === 1);
  return [...colours[0], ...colours[g.p - 1], opacities[0] ?? 1, opacities[opacities.length - 1] ?? 1];
}

function gradients(casesFile, out) {
  let total = 0;
  let wrong = 0;
  for (const c of cases(casesFile)) {
    const name = nameOf(c);
    const exported = new Map();
    let data;
    try {
      data = readJson(path.join(out, name, 'data.json'));
    } catch {
      wrong++;
      console.log(`${name} export missing or not JSON`);
      continue;
    }
    for (const { where, g } of gradientsOf(data)) {
      const key = where.split('/').slice(0, 2).join('/');
      exported.set(key, [...(exported.get(key) ?? []), g]);
    }
    for (const { where, g } of gradientsOf(readJson(path.join(c, 'data.json')))) {
      total++;
      const candidate = exported.get(where.split('/').slice(0, 2).join('/'))?.shift();
      if (!candidate) {
        wrong++;
        console.log(`${name} MISSING ${where}`);
        continue;
      }
      const a = gradientEnds(g);
      const b = gradientEnds(candidate);
      if (a.some((v, i) => Math.abs(v - b[i]) >= 0.02)) {
        wrong++;
        console.log(`${name} DIFF ${where}\n   case   ${a.join(', ')}\n   export ${b.join(', ')}`);
      }
    }
  }
  console.log(`gradients ${total}, wrong ${wrong}`);
  if (wrong) process.exitCode = 1;
}

// Names, ids, asset order and keys holding their default value do not change how a file renders, so they are left out of the comparison.
const DROP = new Set([
  'ix',
  'np',
  'cix',
  'mn',
  'nm',
  'cl',
  'ln',
  'hasMask',
  'bounds',
  'l',
  'id',
  'refId',
  'u',
  'p_file',
  'e',
  'props',
  'meta',
  'v',
  'markers',
  'fonts',
  'chars',
  'dir',
  'ip_asset',
]);
const DEFAULTS = { ao: 0, bm: 0, ddd: 0, hd: false, sr: 1, ct: 0, mb: false, td: 0, tt: 0, ca: 0, st: 0, rn: 0, sh: 1, r: 1, b: 1 };

function strip(o) {
  if (Array.isArray(o)) return o.length === 1 && typeof o[0] === 'number' ? o[0] : o.map(strip);
  if (!o || typeof o !== 'object') return o;
  const out = {};
  for (const [k, v] of Object.entries(o)) {
    if (DROP.has(k) || (k in DEFAULTS && v === DEFAULTS[k])) continue;
    out[k] = strip(v);
  }
  const keys = Object.keys(out);
  if ((keys.length === 2 && 'a' in out && 'k' in out && out.a === 0) || (keys.length === 1 && 'k' in out)) return strip(out.k);
  return out;
}

function inline(data) {
  const assets = new Map((data.assets ?? []).map((a) => [a.id, a]));
  const layers = (list, depth) => {
    const pos = new Map(list.map((l, i) => [l.ind, i]));
    return list.map((l) => {
      const copy = { ...l };
      for (const k of ['ind', 'parent', 'tp']) if (k in copy) copy[k] = pos.get(copy[k]) ?? -1;
      const a = assets.get(l.refId);
      if (a) {
        const p = String(a.p ?? '');
        copy._src =
          a.layers && depth < 12
            ? { w: a.w, h: a.h, layers: layers(a.layers, depth + 1) }
            : { w: a.w, h: a.h, file: p.startsWith('data:') ? 'embedded' : path.extname(p).toLowerCase() };
      }
      return copy;
    });
  };
  return { w: data.w, h: data.h, fr: data.fr, ip: data.ip, op: data.op, layers: layers(data.layers ?? [], 0) };
}

function diff(a, b, at, out) {
  const general = at.replace(/\[\d+\]/g, '[]');
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return out.push([general, `length ${a.length} vs ${b.length}`]);
    a.forEach((x, i) => diff(x, b[i], `${at}[${i}]`, out));
  } else if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in a) || !(k in b)) out.push([general + '/' + k, 'only in ' + (k in a ? 'case' : 'export')]);
      else diff(a[k], b[k], at + '/' + k, out);
    }
  } else if (typeof a === 'number' && typeof b === 'number') {
    if (Math.abs(a - b) > Math.max(0.01, 0.005 * Math.abs(a))) out.push([general, `${a} vs ${b}`]);
  } else if (a !== b) {
    out.push([general, `${JSON.stringify(a)?.slice(0, 50)} vs ${JSON.stringify(b)?.slice(0, 50)}`]);
  }
}

function roundtrip(casesFile, out) {
  const kinds = new Map();
  for (const c of cases(casesFile)) {
    const name = nameOf(c);
    let exported;
    try {
      exported = readJson(path.join(out, name, 'data.json'));
    } catch {
      console.log(`${name}: export missing or not JSON`);
      continue;
    }
    const found = [];
    diff(strip(inline(readJson(path.join(c, 'data.json')))), strip(inline(exported)), '', found);
    const differences = found.filter(([p]) => !p.endsWith('/s/f'));
    const byPath = new Map();
    for (const [p, example] of differences) byPath.set(p, { count: (byPath.get(p)?.count ?? 0) + 1, example: byPath.get(p)?.example ?? example });
    for (const p of byPath.keys()) kinds.set(p, (kinds.get(p) ?? 0) + 1);
    const top = [...byPath].sort((x, y) => y[1].count - x[1].count).slice(0, 6);
    console.log(`${name}: ${differences.length} differences` + top.map(([p, v]) => `\n   ${v.count}x ${p}  e.g. ${v.example}`).join(''));
  }
  console.log('\nacross cases:');
  for (const [p, n] of [...kinds].sort((x, y) => y[1] - x[1]).slice(0, 40)) console.log(`  ${n} ${p}`);
}

const commands = {
  winter: () => winter(args[0], args[1]),
  run: () => run(args[0], args[1]),
  compare: () => compare(args[0], args[1], args[2]),
  gradients: () => gradients(args[0], args[1]),
  roundtrip: () => roundtrip(args[0], args[1]),
};
if (!commands[command] || args.some((a) => !a)) {
  console.log('npm run corpus -- run|compare|gradients|roundtrip <cases.txt> [<baseline>] <out>');
  process.exit(2);
}
await commands[command]();
