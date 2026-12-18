import fs from 'node:fs';
import path from 'node:path';

const still = (k) => ({ a: 0, k });
const TRANSFORM_DEFAULTS = { p: [0, 0], a: [0, 0], s: [100, 100], r: 0, o: 100, sk: 0, sa: 0 };
const SHAPE_FIELDS = {
  gr: ['it'],
  sh: ['ks'],
  rc: ['s', 'p', 'r'],
  el: ['s', 'p'],
  sr: ['p', 'pt', 'r', 'or', 'sy'],
  fl: ['c', 'o'],
  st: ['c', 'o', 'w'],
  gf: ['g', 's', 'e', 'o', 't'],
  gs: ['g', 's', 'e', 'o', 't', 'w'],
  tm: ['s', 'e', 'o'],
};
const LAYER_FIELDS = ['ty', 'nm', 'ind', 'ip', 'op', 'st'];
const DRAWN_LAYERS = new Set([0, 1, 2, 4, 5, 9]);

function pngSize(file) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(24);
  fs.readSync(fd, head, 0, 24, 0);
  fs.closeSync(fd);
  return head.toString('latin1', 1, 4) === 'PNG' ? [head.readUInt32BE(16), head.readUInt32BE(20)] : null;
}

const PATHS = new Set(['sh', 'rc', 'el', 'sr']);

function hasSharedTrim(group) {
  if (group.ty !== 'gr') return false;
  const trim = group.it.findIndex((s) => s.ty === 'tm');
  return trim !== -1 && group.it.slice(0, trim).filter((s) => PATHS.has(s.ty)).length > 1;
}

function splitSharedTrim(group) {
  const paths = group.it.filter((s) => PATHS.has(s.ty));
  const rest = group.it.filter((s) => !PATHS.has(s.ty));
  return paths.map((p, i) => ({ ...group, nm: `${group.nm ?? 'Group'} ${i + 1}`, it: [p, ...structuredClone(rest)] }));
}

const MAX_STOPS = 16;
const MAX_PATHS = 10;

function reduceStops(stops, tolerance) {
  const kept = [stops[0]];
  for (let i = 0; i < stops.length - 1;) {
    let j = stops.length - 1;
    const onLine = (m) => {
      const span = stops[j][0] - stops[i][0];
      const f = span ? (stops[m][0] - stops[i][0]) / span : 0;
      return [1, 2, 3].every((c) => Math.abs(stops[i][c] + (stops[j][c] - stops[i][c]) * f - stops[m][c]) <= tolerance);
    };
    while (j > i + 1 && !Array.from({ length: j - i - 1 }, (_, n) => i + 1 + n).every(onLine)) j--;
    kept.push(stops[j]);
    i = j;
  }
  return kept;
}

function reduceGradient(g) {
  const values = g.k.k;
  const stops = Array.from({ length: g.p }, (_, i) => values.slice(i * 4, i * 4 + 4));
  const kept = [0.002, 0.004].map((t) => reduceStops(stops, t)).find((r) => r.length <= MAX_STOPS);
  if (!kept) return false;
  g.k.k = [...kept.flat(), ...values.slice(g.p * 4)];
  g.p = kept.length;
  return true;
}

function splitManyPaths(group) {
  const paths = group.it.filter((s) => PATHS.has(s.ty));
  const rest = group.it.filter((s) => !PATHS.has(s.ty));
  if (paths.some((s) => s.ty !== 'sh' || s.ks.a === 1) || rest.some((s) => s.ty !== 'fl' && s.ty !== 'tr')) return [group];
  const boxes = paths.map((s) => {
    const { v, i, o } = s.ks.k;
    const points = v.flatMap((q, n) => [q, [q[0] + i[n][0], q[1] + i[n][1]], [q[0] + o[n][0], q[1] + o[n][1]]]);
    const [xs, ys] = [0, 1].map((c) => points.map((q) => q[c]));
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  });
  const cluster = paths.map((_, n) => n);
  boxes.forEach((a, m) =>
    boxes.forEach((b, n) => {
      if (n <= m || a[0] > b[2] || b[0] > a[2] || a[1] > b[3] || b[1] > a[3]) return;
      const [from, to] = [cluster[n], cluster[m]];
      cluster.forEach((c, q) => (cluster[q] = c === from ? to : c));
    }),
  );
  const areas = paths.map(({ ks }) => ks.k.v.reduce((sum, q, n, v) => sum + q[0] * v[(n + 1) % v.length][1] - q[1] * v[(n + 1) % v.length][0], 0));
  const fills = rest.filter((s) => s.ty === 'fl');
  const solid = fills.every((s) => s.r === 1 && s.o.k === 100) && rest.find((s) => s.ty === 'tr')?.o?.k === 100;
  const noHoles = areas.every((v) => v > 0) || areas.every((v) => v < 0);
  if (solid && noHoles) paths.forEach((_, n) => (cluster[n] = n));
  const parts = [];
  for (const id of new Set(cluster)) {
    const members = paths.filter((_, n) => cluster[n] === id);
    if (members.length > MAX_PATHS) return [group];
    const last = parts[parts.length - 1];
    if (last && last.length + members.length <= MAX_PATHS) last.push(...members);
    else parts.push([...members]);
  }
  return parts.map((part, n) => ({ ...group, nm: `${group.nm ?? 'Group'} ${n + 1}`, it: [...part, ...structuredClone(rest)] }));
}

export function checkProject(folder, data, fix = false) {
  const problems = new Map();
  const add = (kind, where, fixable = false) => {
    const entry = problems.get(kind) ?? { kind, count: 0, where, fixable };
    entry.count++;
    problems.set(kind, entry);
  };

  const keyframes = (prop, where) => {
    if (!prop || typeof prop !== 'object' || !Array.isArray(prop.k) || prop.k[0]?.t === undefined) return;
    if (prop.a !== undefined && prop.a !== 1) add('keyframes on a property marked static', where);
    prop.k.forEach((key, i) => {
      if (typeof key.t !== 'number') add('keyframe without a time', where);
      if (key.s === undefined && i < prop.k.length - 1) add('keyframe without a value', where);
      if (i && key.t < prop.k[i - 1].t) add('keyframes out of order', where);
      if (i && key.t === prop.k[i - 1].t) add('two keyframes at the same time', where);
    });
  };

  const properties = (node, where) => {
    if (!node || typeof node !== 'object') return;
    if (!Array.isArray(node) && node.k !== undefined) keyframes(node, where);
    for (const [key, v] of Object.entries(node)) {
      if (typeof v === 'number' && !Number.isFinite(v)) add('a number that is not finite', where);
      if (v === null && key !== 'cl') add(`null in "${key}"`, where);
      if (v && typeof v === 'object') properties(v, where);
    }
  };

  const shapes = (items, where) => {
    for (const s of items) {
      if (s.ty === 'tr') {
        for (const [key, value] of Object.entries(TRANSFORM_DEFAULTS)) {
          if (s[key] !== undefined) continue;
          add(`shape transform without "${key}"`, where, true);
          if (fix) s[key] = still(value);
        }
        continue;
      }
      if (s.g?.p > MAX_STOPS) {
        add('gradient with more than 16 stops', where, s.g.k.a !== 1);
        if (fix && s.g.k.a !== 1) reduceGradient(s.g);
      }
      for (const key of SHAPE_FIELDS[s.ty] ?? []) if (s[key] === undefined) add(`shape "${s.ty}" without "${key}"`, where);
      if (!SHAPE_FIELDS[s.ty]) add(`shape type "${s.ty}"`, where);
      if (s.ty === 'gr') {
        if (!s.it?.some((x) => x.ty === 'tr')) add('shape group without a transform', where);
        shapes(s.it ?? [], where);
      }
    }
  };

  const assets = new Map((data.assets ?? []).map((a) => [a.id, a]));
  if (assets.size !== (data.assets ?? []).length) add('two assets with the same id', '');
  const fonts = new Set((data.fonts?.list ?? []).map((f) => f.fName));

  const checkLayers = (layers, comp) => {
    const inds = new Set(layers.map((l) => l.ind));
    if (inds.size !== layers.length) add('two layers with the same ind', comp);
    for (const l of layers) {
      const where = `${comp} / ${l.nm}`;
      for (const key of LAYER_FIELDS) if (l[key] === undefined) add(`layer without "${key}"`, where);
      for (const key of ['p', 'a', 's', 'o']) if (l.ty !== 13 && l.ks?.[key] === undefined) add(`layer transform without "${key}"`, where);
      if (l.ty !== 13 && l.ks?.r === undefined && l.ks?.rz === undefined) add('layer transform without rotation', where);
      if (l.parent !== undefined && !inds.has(l.parent)) add('parent that does not exist', where);
      if (l.parent !== undefined && l.parent === l.ind) add('layer that is its own parent', where);
      if (l.tp !== undefined && !inds.has(l.tp)) add('track matte source that does not exist', where);
      if (l.refId !== undefined && !assets.has(l.refId)) add('asset that does not exist', where);
      if (l.op <= l.ip) add('layer that ends before it starts', where);
      if (DRAWN_LAYERS.has(l.ty) && l.bm === undefined) {
        add('layer without "bm"', where, true);
        if (fix) l.bm = 0;
      }
      if (l.hasMask && !l.masksProperties) add('hasMask without masks', where);
      if (l.ty === 4) {
        shapes(l.shapes ?? [], where);
        const crowded = (g) => g.ty === 'gr' && g.it.filter((x) => PATHS.has(x.ty)).length > MAX_PATHS;
        for (const g of (l.shapes ?? []).filter(crowded)) add('shape group with more than 10 paths', where, splitManyPaths(g).length > 1);
        if (fix && l.shapes?.some(crowded)) l.shapes = l.shapes.flatMap((g) => (crowded(g) ? splitManyPaths(g) : [g]));
        const shared = (l.shapes ?? []).filter(hasSharedTrim);
        for (const g of shared) add('trim over several paths', where, g.it.find((x) => x.ty === 'tm').m === 1);
        if (fix && shared.length)
          l.shapes = l.shapes.flatMap((g) => (hasSharedTrim(g) && g.it.find((x) => x.ty === 'tm').m === 1 ? splitSharedTrim(g) : [g]));
        if ((l.shapes ?? []).some((s) => s.ty !== 'gr' && s.ty !== 'tm')) add('shape outside a group', where);
      }
      if (l.ty === 5) {
        for (const key of l.t?.d?.k ?? []) if (!fonts.has(key.s?.f)) add(`font "${key.s?.f}" missing from the font list`, where);
        if (!l.t?.d?.k?.length) add('text layer without text', where);
        if (!Array.isArray(l.t?.a)) add('text layer without an animator list', where);
      }
      for (const m of l.masksProperties ?? []) if (!m.pt || !m.mode || !m.o) add('incomplete mask', where);
      for (const style of l.sy ?? []) {
        for (const [key, value] of Object.entries(style)) {
          if (key === 'ty' || typeof value !== 'number') continue;
          add(`layer style "${key}" that is a bare number`, where, true);
          if (fix) style[key] = still(value);
        }
      }
      properties([l.ks, l.shapes, l.ef, l.masksProperties, l.t, l.sy, l.tm], where);
    }
  };

  for (const key of ['w', 'h', 'fr', 'ip', 'op', 'layers']) if (data[key] === undefined) add(`composition without "${key}"`, '');
  for (const key of ['w', 'h']) if (!Number.isInteger(data[key])) add(`composition "${key}" is not a whole number`, '');
  checkLayers(data.layers, data.nm ?? 'main');
  for (const a of data.assets ?? []) {
    if (a.layers) {
      checkLayers(a.layers, a.nm ?? a.id);
      continue;
    }
    for (const key of ['w', 'h', 'u', 'p', 'id']) if (a[key] === undefined) add(`asset without "${key}"`, a.id);
    if (String(a.p).startsWith('data:')) continue;
    const file = path.join(folder, a.u ?? '', a.p);
    if (!fs.existsSync(file)) {
      add('asset file that is missing', `${a.u}${a.p}`);
      continue;
    }
    if (a.w > 4096 || a.h > 4096) add('asset larger than 4096 pixels', a.p);
    const size = pngSize(file);
    if (size && (size[0] !== a.w || size[1] !== a.h))
      add('image whose size differs from data.json', `${a.p}: file ${size.join(' x ')}, data ${a.w} x ${a.h}`);
  }
  return [...problems.values()];
}
