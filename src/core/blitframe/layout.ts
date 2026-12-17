interface Key {
  t: number;
  s?: unknown;
  e?: unknown;
  h?: number;
}
interface Prop {
  k?: unknown;
  s?: unknown;
  x?: unknown;
  y?: Prop;
}
interface TextDoc {
  t?: unknown;
  f?: unknown;
  s?: unknown;
  lh?: unknown;
  j?: unknown;
  sz?: unknown;
  ps?: unknown;
}
interface Layer {
  ty?: number;
  ind?: number;
  nm?: string;
  refId?: string;
  ip?: number;
  op?: number;
  parent?: number;
  ks?: Record<string, Prop | undefined>;
  w?: number;
  h?: number;
  sw?: number;
  sh?: number;
  sc?: string;
  hd?: boolean;
  td?: number;
  tp?: number;
  ddd?: number;
  tm?: unknown;
  ef?: unknown;
  t?: { d?: { k?: { s?: TextDoc }[] } };
}
interface Asset {
  id?: string;
  nm?: string;
  u?: string;
  p?: string;
  w?: number;
  h?: number;
  layers?: Layer[];
}
interface Comp {
  id: string;
  name: string;
  w: number;
  h: number;
  layers: Layer[];
}
type Box = [number, number, number, number];
type Matrix = [number, number, number, number, number, number];

const num = (v: unknown, fallback = 0) => (typeof v === 'number' && isFinite(v) ? v : fallback);
const vec = (v: unknown) => (Array.isArray(v) ? v.map((n) => num(n)) : [num(v)]);
const keysOf = (p?: Prop): Key[] | null => {
  const k = p?.k;
  return Array.isArray(k) && k[0] && typeof k[0] === 'object' && 't' in k[0] ? (k as Key[]) : null;
};

// ponytail: straight lines between keyframes. Easing and expressions are ignored, so a value between two keys is approximate.
function valueAt(p: Prop | undefined, t: number): number[] {
  const keys = keysOf(p);
  if (!keys) return p ? vec(p.k) : [];
  if (t <= num(keys[0].t)) return vec(keys[0].s);
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t >= num(b.t)) continue;
    const from = vec(a.s);
    if (a.h === 1) return from;
    const to = vec(b.s ?? a.e ?? a.s);
    const f = (t - num(a.t)) / (num(b.t) - num(a.t) || 1);
    return from.map((v, j) => v + ((to[j] ?? v) - v) * f);
  }
  const last = keys[keys.length - 1];
  const prev = keys[keys.length - 2];
  return vec(last.s ?? prev?.e ?? prev?.s);
}

const split = (p?: Prop) => (p?.s === true ? [p.x as Prop | undefined, p.y] : null);

function positionAt(layer: Layer, t: number): number[] {
  const p = layer.ks?.p;
  const parts = split(p);
  return parts ? [valueAt(parts[0], t)[0] ?? 0, valueAt(parts[1], t)[0] ?? 0] : valueAt(p, t);
}

function local(layer: Layer, t: number): Matrix {
  const ks = layer.ks ?? {};
  const [px = 0, py = 0] = positionAt(layer, t);
  const [ax = 0, ay = 0] = valueAt(ks.a, t);
  const [sx = 100, sy = sx] = valueAt(ks.s, t);
  const r = ((valueAt(ks.r ?? ks.rz, t)[0] ?? 0) * Math.PI) / 180;
  const m = [(Math.cos(r) * sx) / 100, (Math.sin(r) * sx) / 100, (-Math.sin(r) * sy) / 100, (Math.cos(r) * sy) / 100];
  return [m[0], m[1], m[2], m[3], px - (m[0] * ax + m[2] * ay), py - (m[1] * ax + m[3] * ay)];
}

const mul = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[2] * b[1],
  a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4],
  a[1] * b[4] + a[3] * b[5] + a[5],
];

function chain(layer: Layer, byInd: Map<number, Layer>): Layer[] {
  const out = [layer];
  for (let p = byInd.get(layer.parent ?? NaN); p && !out.includes(p); p = byInd.get(p.parent ?? NaN)) out.push(p);
  return out;
}

const textOf = (layer: Layer) => layer.t?.d?.k?.[0]?.s;

// ponytail: the size of a text is a guess from its length and font size, since only the renderer measures the font. Shapes have no size here.
function ownBox(layer: Layer, assets: Map<string, Asset>): Box | null {
  if (layer.ty === 0) return layer.w && layer.h ? [0, 0, layer.w, layer.h] : null;
  if (layer.ty === 1) return layer.sw && layer.sh ? [0, 0, layer.sw, layer.sh] : null;
  if (layer.ty === 2 || layer.ty === 9) {
    const a = assets.get(layer.refId ?? '');
    return a?.w && a.h ? [0, 0, a.w, a.h] : null;
  }
  if (layer.ty !== 5) return null;
  const doc = textOf(layer);
  const size = num(doc?.s);
  const lines = String(doc?.t ?? '').split(/\r\n|\r|\n/);
  if (!doc || !size || !lines.join('').trim()) return null;
  if (Array.isArray(doc.sz)) {
    const [w, h] = vec(doc.sz);
    const [x = 0, y = 0] = vec(doc.ps);
    return [x, y, x + w, y + h];
  }
  const w = Math.max(...lines.map((l) => l.length)) * size * 0.55;
  const x = doc.j === 1 ? -w : doc.j === 2 ? -w / 2 : 0;
  return [x, -size * 0.8, x + w, -size * 0.8 + lines.length * num(doc.lh, size * 1.2)];
}

function compositions(data: unknown): { comps: Comp[]; assets: Map<string, Asset> } {
  const root = data as { nm?: string; w?: number; h?: number; layers?: Layer[]; assets?: Asset[] } | null;
  const assets = new Map<string, Asset>();
  if (!root || typeof root !== 'object' || !Array.isArray(root.layers)) return { comps: [], assets };
  const list = Array.isArray(root.assets) ? root.assets.filter((a) => a && typeof a.id === 'string') : [];
  for (const a of list) assets.set(a.id!, a);
  const nested = list.filter((a) => Array.isArray(a.layers));
  const sizes = new Map<string, [number, number]>();
  for (const layers of [root.layers, ...nested.map((a) => a.layers!)])
    for (const l of layers) if (l?.ty === 0 && l.refId && l.w && l.h && !sizes.has(l.refId)) sizes.set(l.refId, [l.w, l.h]);
  const rootSize: [number, number] = [num(root.w), num(root.h)];
  const comp = (id: string, name: string, [w, h]: [number, number], layers: Layer[]): Comp => ({
    id,
    name,
    w,
    h,
    layers: layers.filter((l) => l && typeof l === 'object'),
  });
  return {
    comps: [
      comp('root', root.nm ?? '', rootSize, root.layers),
      ...nested.map((a) => comp(a.id!, a.nm ?? a.id!, sizes.get(a.id!) ?? rootSize, a.layers!)),
    ],
    assets,
  };
}

const TYPES: Record<number, string> = {
  0: 'precomp',
  1: 'solid',
  2: 'image',
  3: 'null',
  4: 'shape',
  5: 'text',
  9: 'video',
  13: 'camera',
  16: 'model',
};
const round = (values: number[]) => values.map((v) => Math.round(v * 10) / 10).join(',');
const clip = (text: string, max = 80) => (text.length > max ? text.slice(0, max) + '…' : text);

function describe(p: Prop | undefined, take = 2): string {
  const parts = split(p);
  if (parts) return 'x ' + describe(parts[0], 1) + ' y ' + describe(parts[1], 1);
  const keys = keysOf(p);
  const cut = (v: number[]) => round(v.slice(0, take));
  if (!keys) return cut(valueAt(p, 0));
  const first = num(keys[0].t);
  const last = num(keys[keys.length - 1].t);
  return cut(valueAt(p, first)) + ' → ' + cut(valueAt(p, last)) + ' (' + keys.length + ' keys, frames ' + first + '-' + last + ')';
}

const animated = (p?: Prop) => !!keysOf(p) || !!split(p);
const hasExpression = (ks: Layer['ks']) => Object.values(ks ?? {}).some((p) => typeof p?.x === 'string');

/** A short text map of a data.json: every composition and layer with its text, files, size, place and timing. */
export function outline(data: unknown): string {
  const { comps, assets } = compositions(data);
  if (!comps.length) return '';
  const root = data as { fr?: number; ip?: number; op?: number };
  const lines = [
    'Outline of data.json. Smaller ind is in front. Times are frames. A layer line reads: ind type "name" in-out, then what is set.',
    'Frame rate ' + num(root.fr) + ', frames ' + num(root.ip) + '-' + num(root.op) + '.',
  ];
  for (const c of comps) {
    lines.push('', (c.id === 'root' ? 'Main composition' : 'Precomposition ' + c.id) + ' "' + c.name + '" ' + c.w + 'x' + c.h);
    for (const l of [...c.layers].sort((a, b) => num(a.ind) - num(b.ind))) {
      const ks = l.ks ?? {};
      const scale = describe(ks.s);
      const rotation = describe(ks.r ?? ks.rz, 1);
      const opacity = describe(ks.o, 1);
      const file = assets.get(l.refId ?? '');
      const doc = textOf(l);
      const captions = l.t?.d?.k?.length ?? 0;
      lines.push(
        [
          '  ' + num(l.ind) + ' ' + (TYPES[l.ty ?? -1] ?? 'type ' + l.ty) + ' "' + (l.nm ?? '') + '" ' + num(l.ip) + '-' + num(l.op),
          l.parent ? 'parent ' + l.parent : '',
          'pos ' + describe(ks.p),
          ks.a && describe(ks.a) !== '0,0' ? 'anchor ' + describe(ks.a) : '',
          scale !== '100,100' ? 'scale ' + scale : '',
          rotation !== '0' ? 'rot ' + rotation : '',
          opacity !== '100' ? 'opacity ' + opacity : '',
          l.ty === 0 ? '-> ' + l.refId + ' ' + num(l.w) + 'x' + num(l.h) : '',
          l.ty === 1 ? num(l.sw) + 'x' + num(l.sh) + ' ' + (l.sc ?? '') : '',
          (l.ty === 2 || l.ty === 9 || l.ty === 16) && file ? 'file ' + (file.u ?? '') + (file.p ?? '') + ' ' + num(file.w) + 'x' + num(file.h) : '',
          doc ? 'text ' + JSON.stringify(clip(String(doc.t ?? ''))) + ' font ' + String(doc.f ?? '') + ' size ' + num(doc.s) : '',
          captions > 1 ? captions + ' captions' : '',
          l.tp ? 'matte from ' + l.tp : '',
          l.td ? 'is a matte' : '',
          l.hd ? 'hidden' : '',
          l.ddd ? '3D' : '',
          l.tm ? 'time remap' : '',
          Array.isArray(l.ef) && l.ef.length ? l.ef.length + ' effects' : '',
          hasExpression(ks) ? 'expressions' : '',
          animated(ks.p) || animated(ks.s) || animated(ks.r) || animated(ks.o) ? '' : 'static',
        ]
          .filter(Boolean)
          .join(' · '),
      );
    }
  }
  return lines.join('\n') + '\n';
}

interface Placed {
  name: string;
  key: string;
  ind: number;
  times: number[];
  at: (t: number) => Box;
  area: number;
  inside: boolean;
  visible: boolean;
}

const MAX_SAMPLES = 32;

function place(comp: Comp, assets: Map<string, Asset>): Map<number, Placed> {
  const byInd = new Map<number, Layer>();
  for (const l of comp.layers) if (typeof l.ind === 'number') byInd.set(l.ind, l);
  const placed = new Map<number, Placed>();
  for (const layer of byInd.values()) {
    const own = ownBox(layer, assets);
    const ip = num(layer.ip);
    const op = num(layer.op, ip);
    if (!own || op <= ip || layer.hd || layer.td || layer.ddd) continue;
    const parents = chain(layer, byInd);
    const set = new Set([ip, op - 1]);
    for (const l of parents)
      for (const p of Object.values(l.ks ?? {}))
        for (const part of split(p) ?? [p]) for (const k of keysOf(part) ?? []) if (num(k.t) >= ip && num(k.t) < op) set.add(num(k.t));
    const all = [...set].sort((a, b) => a - b);
    const step = Math.max(1, Math.ceil(all.length / MAX_SAMPLES));
    const times = all.filter((_, i) => i % step === 0 || i === all.length - 1);
    const seen = new Map<number, Box>();
    const at = (t: number): Box => seen.get(t) ?? (seen.set(t, boxAt(t)), seen.get(t)!);
    const boxAt = (t: number): Box => {
      const m = parents.reduce<Matrix | null>((world, l) => (world ? mul(local(l, t), world) : local(l, t)), null)!;
      const xs = [own[0], own[2]].flatMap((x) => [own[1], own[3]].map((y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]));
      return [Math.min(...xs.map((p) => p[0])), Math.min(...xs.map((p) => p[1])), Math.max(...xs.map((p) => p[0])), Math.max(...xs.map((p) => p[1]))];
    };
    const boxes = times.map(at);
    placed.set(layer.ind!, {
      name: layer.nm ?? '',
      key: layer.ty + '/' + (layer.nm ?? ''),
      ind: layer.ind!,
      times,
      at,
      area: Math.max(...boxes.map((b) => (b[2] - b[0]) * (b[3] - b[1]))),
      inside: boxes.some((b) => b[0] >= -1 && b[1] >= -1 && b[2] <= comp.w + 1 && b[3] <= comp.h + 1),
      visible: boxes.some((b) => b[2] > 0 && b[0] < comp.w && b[3] > 0 && b[1] < comp.h),
    });
  }
  return placed;
}

function shared(a: Placed, b: Placed, least: number): boolean {
  const from = Math.max(a.times[0], b.times[0]);
  const to = Math.min(a.times[a.times.length - 1], b.times[b.times.length - 1]);
  return [...a.times, ...b.times].some((t) => {
    if (t < from || t > to) return false;
    const p = a.at(t);
    const q = b.at(t);
    const w = Math.min(p[2], q[2]) - Math.max(p[0], q[0]);
    const h = Math.min(p[3], q[3]) - Math.max(p[1], q[1]);
    return w > 0 && h > 0 && w * h > least * Math.min((p[2] - p[0]) * (p[3] - p[1]), (q[2] - q[0]) * (q[3] - q[1]));
  });
}

const MAX_NOTES = 20;
const MAX_PAIRED = 150;

/** What changed for the worse between two data.json files: layers that left the frame, stopped fitting in it, or began to overlap. Estimates, for the agent to check. */
export function layoutNotes(before: unknown, after: unknown): string[] {
  const was = compositions(before);
  const now = compositions(after);
  const notes: string[] = [];
  for (const comp of now.comps) {
    const earlier = was.comps.find((c) => c.id === comp.id);
    const old = earlier ? place(earlier, was.assets) : null;
    const where = comp.id === 'root' ? 'the main composition' : 'precomposition ' + comp.id;
    const label = (l: Placed) => '"' + l.name + '" (layer ' + l.ind + ' of ' + where + ')';
    const layers = [...place(comp, now.assets).values()];
    const named = (all: Placed[]) => {
      const byKey = new Map<string, Placed | null>();
      for (const l of all) byKey.set(l.key, byKey.has(l.key) ? null : l);
      return byKey;
    };
    const oldNamed = named([...(old?.values() ?? [])]);
    const nowNamed = named(layers);
    // An added layer shifts every ind, so a layer is followed by its name where that is the only one of its kind in both files. Layers that share a name, and a renamed layer, keep their ind.
    const priorOf = (l: Placed) => {
      const byName = nowNamed.get(l.key) && oldNamed.get(l.key);
      if (byName) return byName;
      const at = old?.get(l.ind);
      return at && (at.key === l.key || (!oldNamed.has(l.key) && !nowNamed.has(at.key))) ? at : undefined;
    };
    for (const l of layers) {
      const prior = priorOf(l);
      if (!l.visible && (!prior || prior.visible)) notes.push(label(l) + ' is outside the frame the whole time.');
      else if (!l.inside && prior?.inside) notes.push(label(l) + ' no longer fits inside the frame at any moment.');
    }
    if (!old) continue;
    const small = layers.filter((l) => l.visible && l.area < 0.6 * comp.w * comp.h && priorOf(l)).slice(0, MAX_PAIRED);
    for (let i = 0; i < small.length; i++)
      for (let j = i + 1; j < small.length; j++)
        if (shared(small[i], small[j], 0.05) && !shared(priorOf(small[i])!, priorOf(small[j])!, 0))
          notes.push(label(small[i]) + ' and "' + small[j].name + '" (layer ' + small[j].ind + ') now overlap, and did not before.');
  }
  return notes.length > MAX_NOTES ? [...notes.slice(0, MAX_NOTES), 'And ' + (notes.length - MAX_NOTES) + ' more.'] : notes;
}
