const LAYER_TYPES = { 4: 'ADBE Vector Layer', 5: 'ADBE Text Layer', 13: 'ADBE Camera Layer' };

const SHAPES = {
  gr: 'ADBE Vector Group',
  sh: 'ADBE Vector Shape - Group',
  rc: 'ADBE Vector Shape - Rect',
  el: 'ADBE Vector Shape - Ellipse',
  sr: 'ADBE Vector Shape - Star',
  fl: 'ADBE Vector Graphic - Fill',
  st: 'ADBE Vector Graphic - Stroke',
  gf: 'ADBE Vector Graphic - G-Fill',
  gs: 'ADBE Vector Graphic - G-Stroke',
  tm: 'ADBE Vector Filter - Trim',
  rd: 'ADBE Vector Filter - RC',
  rp: 'ADBE Vector Filter - Repeater',
  mm: 'ADBE Vector Filter - Merge',
  op: 'ADBE Vector Filter - Offset',
  pb: 'ADBE Vector Filter - PB',
  zz: 'ADBE Vector Filter - Zigzag',
  tw: 'ADBE Vector Filter - Twist',
};

const ENGINE_EFFECTS = new Set([
  'ADBE Fill',
  'ADBE Gaussian Blur',
  'ADBE Gaussian Blur 2',
  'ADBE Box Blur2',
  'ADBE Ramp',
  'ADBE Drop Shadow',
  'ADBE Linear Wipe',
  'ADBE Venetian Blinds',
  'ADBE Glo2',
  'ADBE Corner Pin',
  'CC Power Pin',
  'CC Cylinder',
  'ADBE Mirror',
  'ADBE Geometry2',
  'ADBE Tint',
  'ADBE 4ColorGradient',
  'ADBE HUE SATURATION',
  'ADBE Color Balance (HLS)',
  'ADBE Simple Choker',
  'CC Light Sweep',
  'CC Radial Blur',
  'CC Light Rays',
]);

const ENGINE_STYLES = new Set([0, 1, 3, 7]);
const STYLE_GROUPS = ['frameFX', 'dropShadow', 'innerShadow', 'outerGlow', 'innerGlow', 'bevelEmboss', 'chromeFX', 'solidFill', 'gradientFill'];

function countShapes(items, out) {
  for (const s of items ?? []) {
    if (s.ty === 'tr') continue;
    const mn = SHAPES[s.ty] ?? 'unknown ' + s.ty;
    out[mn] = (out[mn] ?? 0) + 1;
    if (s.it) countShapes(s.it, out);
  }
}

function countAnimated(node, totals) {
  if (Array.isArray(node)) {
    for (const v of node) countAnimated(v, totals);
    return;
  }
  if (!node || typeof node !== 'object') return;
  if (typeof node.x === 'string' && node.k !== undefined) totals.expressions++;
  if (Array.isArray(node.k) && node.k[0]?.t !== undefined) {
    totals.animated++;
    totals.keys += new Set(node.k.filter((key) => key.s !== undefined).map((key) => key.t)).size;
    return;
  }
  for (const v of Object.values(node)) countAnimated(v, totals);
}

const fontKey = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/regular$/, '');

const flat = (s) =>
  String(s ?? '')
    .replaceAll(String.fromCharCode(3), '\n')
    .replace(/[\r\n]+/g, '\n')
    .trim();

function auditLayer(L, ae, fps, report) {
  const problem = (text) => report(L.nm ?? `layer ${L.ind}`, text);
  const type = LAYER_TYPES[L.ty] ?? 'ADBE AV Layer';
  if (ae.type !== type) problem(`is ${ae.type}, expected ${type}`);
  if (L.ty === 13) return;

  const effects = L.ef ?? [];
  const want = effects.map((e) => e.mn).join('|');
  const got = ae.effects.map((e) => e.mn).join('|');
  if (want !== got) problem(`effects "${got}", expected "${want}"`);
  effects.forEach((e, i) => {
    const a = ae.effects[i];
    if (!a || a.mn !== e.mn) return;
    const on = e.en !== 0 && e.en !== false && ENGINE_EFFECTS.has(e.mn);
    if (a.on !== on) problem(`effect ${e.mn} is ${a.on ? 'on' : 'off'}, expected ${on ? 'on' : 'off'}`);
  });

  const masks = L.masksProperties ?? [];
  if (masks.length !== ae.masks.length) problem(`${ae.masks.length} masks, expected ${masks.length}`);

  const styles = (L.sy ?? []).filter((s) => ENGINE_STYLES.has(s.ty)).map((s) => STYLE_GROUPS[s.ty]);
  const gotStyles = ae.styles.map((s) => s.replace('/enabled', ''));
  for (const s of styles) if (!gotStyles.includes(s)) problem(`layer style ${s} is missing`);
  for (const s of gotStyles) if (!styles.includes(s)) problem(`layer style ${s} is on but should not be`);

  if (!!L.tt !== !!ae.matte) problem(`track matte ${ae.matte}, expected ${!!L.tt}`);
  if ((L.parent !== undefined) !== (ae.parent !== null)) problem(`parent ${ae.parent}, expected ${L.parent ?? 'none'}`);
  if ((L.ddd === 1) !== !!ae.threeD) problem(`3D ${ae.threeD}, expected ${L.ddd === 1}`);
  if (!!L.bm === ae.normal) problem(`blend mode ${ae.blend}, data has bm ${L.bm ?? 0}`);
  const adjustment = L.ty === 3 && !!L.sw && !!L.ef?.length;
  if (adjustment !== !!ae.adjustment) problem(`adjustment layer ${ae.adjustment}, expected ${adjustment}`);
  if ((L.put === 1) !== !!ae.preserve) problem(`preserve transparency ${ae.preserve}, expected ${L.put === 1}`);
  if (!!L.tm !== !!ae.timeRemap) problem(`time remap ${ae.timeRemap}, expected ${!!L.tm}`);
  if (L.td !== 1 && ae.enabled !== (L.hd !== true)) problem(`visible ${ae.enabled}, data has hd ${L.hd ?? false}`);

  const half = 0.5 / fps;
  if (Math.abs(ae.inPoint - L.ip / fps) > half) problem(`in point ${ae.inPoint.toFixed(3)} s, expected ${(L.ip / fps).toFixed(3)} s`);
  if (Math.abs(ae.outPoint - L.op / fps) > half) problem(`out point ${ae.outPoint.toFixed(3)} s, expected ${(L.op / fps).toFixed(3)} s`);

  if (L.ty === 4) {
    const shapes = {};
    countShapes(L.shapes, shapes);
    for (const mn of new Set([...Object.keys(shapes), ...Object.keys(ae.shapes)])) {
      if ((shapes[mn] ?? 0) !== (ae.shapes[mn] ?? 0)) problem(`${ae.shapes[mn] ?? 0} x ${mn}, expected ${shapes[mn] ?? 0}`);
    }
  }

  if (L.ty === 5) {
    const animators = L.t?.a?.length ?? 0;
    if (animators !== ae.animators) problem(`${ae.animators} text animators, expected ${animators}`);
    const selectors = (L.t?.a ?? []).map((a) => [a.s ?? []].flat().length || 1).join();
    if (selectors !== (ae.selectors ?? []).join()) problem(`selectors per animator ${ae.selectors}, expected ${selectors}`);
    const texts = L.t?.d?.k?.length ?? 1;
    if (texts > 1 && ae.textKeys !== texts) problem(`${ae.textKeys} text keyframes, expected ${texts}`);
    const doc = L.t?.d?.k?.[0]?.s;
    if (doc && fontKey(doc.f) !== fontKey(ae.font)) problem(`font ${ae.font}, expected ${doc.f}`);
    if (doc && flat(doc.t) !== flat(ae.text)) problem(`text ${JSON.stringify(ae.text)}, expected ${JSON.stringify(doc.t)}`);
  }

  const totals = { animated: 0, keys: 0, expressions: 0 };
  countAnimated([L.ks, L.shapes, L.ef, L.masksProperties, L.t?.a], totals);
  if (ae.stats.animated < totals.animated) problem(`${ae.stats.animated} animated properties, expected ${totals.animated}`);
  if (ae.stats.keys < totals.keys) problem(`${ae.stats.keys} keyframes, expected ${totals.keys}`);
  if (ae.stats.expressions < totals.expressions) problem(`${ae.stats.expressions} expressions, expected ${totals.expressions}`);
  for (const e of ae.stats.expressionErrors) problem(`expression error in ${e}`);
}

const TRANSFORM = {
  a: 'ADBE Anchor Point',
  p: 'ADBE Position',
  s: 'ADBE Scale',
  r: 'ADBE Rotate Z',
  o: 'ADBE Opacity',
  rx: 'ADBE Rotate X',
  ry: 'ADBE Rotate Y',
  rz: 'ADBE Rotate Z',
  or: 'ADBE Orientation',
};

const SHAPE_VALUES = {
  tr: {
    a: 'ADBE Vector Anchor',
    p: 'ADBE Vector Position',
    s: 'ADBE Vector Scale',
    r: 'ADBE Vector Rotation',
    o: 'ADBE Vector Group Opacity',
    sk: 'ADBE Vector Skew',
    sa: 'ADBE Vector Skew Axis',
  },
  sh: { ks: 'ADBE Vector Shape' },
  rc: { s: 'ADBE Vector Rect Size', p: 'ADBE Vector Rect Position', r: 'ADBE Vector Rect Roundness' },
  el: { s: 'ADBE Vector Ellipse Size', p: 'ADBE Vector Ellipse Position' },
  sr: {
    pt: 'ADBE Vector Star Points',
    p: 'ADBE Vector Star Position',
    r: 'ADBE Vector Star Rotation',
    or: 'ADBE Vector Star Outer Radius',
    ir: 'ADBE Vector Star Inner Radius',
  },
  fl: { c: 'ADBE Vector Fill Color', o: 'ADBE Vector Fill Opacity', r: 'ADBE Vector Fill Rule' },
  st: {
    c: 'ADBE Vector Stroke Color',
    o: 'ADBE Vector Stroke Opacity',
    w: 'ADBE Vector Stroke Width',
    lc: 'ADBE Vector Stroke Line Cap',
    lj: 'ADBE Vector Stroke Line Join',
  },
  gf: { s: 'ADBE Vector Grad Start Pt', e: 'ADBE Vector Grad End Pt', o: 'ADBE Vector Fill Opacity', t: 'ADBE Vector Grad Type' },
  gs: { s: 'ADBE Vector Grad Start Pt', e: 'ADBE Vector Grad End Pt', o: 'ADBE Vector Stroke Opacity', w: 'ADBE Vector Stroke Width' },
  tm: { s: 'ADBE Vector Trim Start', e: 'ADBE Vector Trim End', o: 'ADBE Vector Trim Offset', m: 'ADBE Vector Trim Type' },
};

const MASK_VALUES = { pt: 'ADBE Mask Shape', o: 'ADBE Mask Opacity', x: 'ADBE Mask Offset', f: 'ADBE Mask Feather' };

const STYLE_VALUES = {
  0: { c: 'frameFX/color', s: 'frameFX/size' },
  1: {
    c: 'dropShadow/color',
    o: 'dropShadow/opacity',
    a: 'dropShadow/localLightingAngle',
    s: 'dropShadow/blur',
    d: 'dropShadow/distance',
    ch: 'dropShadow/chokeMatte',
  },
  3: { c: 'outerGlow/color', o: 'outerGlow/opacity', s: 'outerGlow/blur', r: 'outerGlow/inputRange', ch: 'outerGlow/chokeMatte' },
  7: { c: 'solidFill/color', so: 'solidFill/opacity' },
};

const DOC_VALUES = { s: 'fontSize', tr: 'tracking', lh: 'leading', ls: 'baselineShift', fc: 'fillColor', sc: 'strokeColor', sw: 'strokeWidth' };

const ANIMATOR_VALUES = {
  p: 'ADBE Text Position 3D',
  a: 'ADBE Text Anchor Point 3D',
  s: 'ADBE Text Scale 3D',
  sk: 'ADBE Text Skew',
  sa: 'ADBE Text Skew Axis',
  r: 'ADBE Text Rotation',
  rx: 'ADBE Text Rotation X',
  ry: 'ADBE Text Rotation Y',
  o: 'ADBE Text Opacity',
  fc: 'ADBE Text Fill Color',
  fo: 'ADBE Text Fill Opacity',
  sc: 'ADBE Text Stroke Color',
  so: 'ADBE Text Stroke Opacity',
  sw: 'ADBE Text Stroke Width',
  t: 'ADBE Text Tracking Amount',
  bl: 'ADBE Text Blur',
};

const SELECTOR_VALUES = {
  r: 'ADBE Text Range Units',
  b: 'ADBE Text Range Type2',
  sh: 'ADBE Text Range Shape',
  rn: 'ADBE Text Randomize Order',
  a: 'ADBE Text Selector Max Amount',
  xe: 'ADBE Text Levels Max Ease',
  ne: 'ADBE Text Levels Min Ease',
  sm: 'ADBE Text Selector Smoothness',
};

const numbers = (v) => {
  if (typeof v === 'boolean') return [v ? 1 : 0];
  if (typeof v === 'number') return [v];
  if (Array.isArray(v)) return v.length === 1 && v[0]?.v ? numbers(v[0].v) : v.flat(3);
  return v?.v ? numbers(v.v) : [];
};

const close = (x, y) => Math.abs(x - y) <= Math.max(0.011, Math.abs(y) * 0.00002);

function sameValue(want, got) {
  const a = numbers(want);
  const b = numbers(got);
  return Array.from({ length: Math.min(a.length, b.length) }, (_, i) => close(b[i], a[i])).every(Boolean) && b.length > 0;
}

const brief = (v) => JSON.stringify(numbers(v).slice(0, 6));

const pick = (v, i) => (Array.isArray(v) ? v[Math.min(i, v.length - 1)] : v);

function easeAt(o, i, dim, u) {
  const x1 = pick(o?.x, dim) ?? 0;
  const y1 = pick(o?.y, dim) ?? 0;
  const x2 = pick(i?.x, dim) ?? 1;
  const y2 = pick(i?.y, dim) ?? 1;
  const at = (a, b, t) => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  let low = 0;
  let high = 1;
  for (let n = 0; n < 50; n++) {
    const mid = (low + high) / 2;
    if (at(x1, x2, mid) < u) low = mid;
    else high = mid;
  }
  return at(y1, y2, (low + high) / 2);
}

function pathAt(a, b, to, ti, share) {
  const point = (t) =>
    a.map(
      (v, d) =>
        (1 - t) ** 3 * v + 3 * (1 - t) ** 2 * t * (v + (to[d] ?? 0)) + 3 * (1 - t) * t * t * ((b[d] ?? 0) + (ti[d] ?? 0)) + t ** 3 * (b[d] ?? 0),
    );
  const points = Array.from({ length: 401 }, (_, n) => point(n / 400));
  const lengths = [0];
  for (let n = 1; n < points.length; n++) lengths.push(lengths[n - 1] + Math.hypot(...points[n].map((v, d) => v - points[n - 1][d])));
  const target = Math.min(1, Math.max(0, share)) * lengths[400];
  const n = Math.max(
    1,
    lengths.findIndex((v) => v >= target),
  );
  const part = lengths[n] > lengths[n - 1] ? (target - lengths[n - 1]) / (lengths[n] - lengths[n - 1]) : 0;
  return points[n].map((v, d) => points[n - 1][d] + (v - points[n - 1][d]) * part);
}

function betweenProblem(k, got, fps) {
  for (const [time, value] of got.between ?? []) {
    const frame = time * fps;
    const n = k.findIndex((key, i) => k[i + 1] && key.t <= frame && k[i + 1].t > frame);
    if (n < 0 || k[n + 1].t - k[n].t < 0.5) continue;
    const key = k[n];
    const a = numbers(key.s ?? k[n - 1]?.e);
    const b = numbers(k[n + 1].s ?? key.e);
    const seen = numbers(value);
    if (!a.length || !b.length || !seen.length) continue;
    const u = (frame - key.t) / (k[n + 1].t - key.t);
    const hold = key.h === 1 || key.h === true;
    const curved = [...(key.to ?? []), ...(key.ti ?? [])].some((v) => v !== 0);
    let want = a;
    if (!hold && curved) want = pathAt(a, b, key.to ?? [], key.ti ?? [], easeAt(key.o, key.i, 0, u));
    else if (!hold) want = a.map((v, d) => v + ((b[d] ?? v) - v) * easeAt(key.o, key.i, d, u));
    const range = Math.max(...a.map((v, d) => Math.abs((b[d] ?? v) - v)));
    const limit = Math.max(0.02, range * 0.005);
    if (want.slice(0, seen.length).some((v, d) => Math.abs(v - seen[d]) > limit))
      return `${brief(seen)} between keys at frame ${frame.toFixed(1)}, expected ${brief(want.map((v) => Math.round(v * 1000) / 1000))}`;
  }
  return null;
}

function valueProblem(prop, got, fps) {
  if (prop === undefined || prop === null) return null;
  if (!got) return 'could not be read';
  const isProperty = typeof prop === 'object' && !Array.isArray(prop) && 'k' in prop;
  const k = isProperty ? prop.k : prop;
  if (!(Array.isArray(k) && k[0]?.t !== undefined)) {
    const value = got.keys ? got.keys[0][1] : got.value;
    return sameValue(k, value) ? null : `${brief(value)}, expected ${brief(k)}`;
  }
  const keys = k.map((key, i) => ({ t: key.t, s: key.s ?? k[i - 1]?.e })).filter((key) => key.s !== undefined);
  if (!got.keys) return keys.every((key) => sameValue(key.s, got.value)) ? null : `static ${brief(got.value)}, expected ${keys.length} keyframes`;
  for (const [time, value] of got.keys) {
    const near = keys.filter((key) => Math.abs(key.t - time * fps) < 0.06);
    if (!near.length) return `keyframe at frame ${(time * fps).toFixed(2)} is not in the data`;
    if (!near.some((key) => sameValue(key.s, value))) return `${brief(value)} at frame ${near[0].t}, expected ${brief(near[0].s)}`;
  }
  return betweenProblem(k, got, fps);
}

function flatShapes(items, out) {
  for (const s of items ?? []) {
    if (s.ty === 'gr') flatShapes(s.it, out);
    else out.push(s);
  }
  return out;
}

function withoutDepth(prop) {
  const flat = (v) => (Array.isArray(v) && typeof v[0] === 'number' ? v.slice(0, 2) : v);
  if (!prop || !Array.isArray(prop.k)) return prop;
  if (prop.k[0]?.t === undefined) return { ...prop, k: flat(prop.k) };
  return { ...prop, k: prop.k.map((key) => ({ ...key, s: flat(key.s), e: flat(key.e) })) };
}

function auditValues(L, ae, fps, report) {
  const got = ae.values;
  const name = L.nm ?? `layer ${L.ind}`;
  if (!got) {
    report(name, 'values could not be read');
    return;
  }
  const check = (label, prop, value) => {
    const text = valueProblem(prop, value, fps);
    if (text) report(name, `${label}: ${text}`);
  };
  const keys = L.ddd === 1 ? ['a', 'p', 's', 'o', 'rx', 'ry', 'rz', 'or'] : ['a', 'p', 's', 'r', 'o'];
  for (const key of keys) {
    if (key === 'p' && L.ks?.p?.s === true) report(name, 'separate X and Y position is not compared');
    else check(`transform ${key}`, key === 's' && L.ddd !== 1 ? withoutDepth(L.ks?.s) : L.ks?.[key], got.transform[TRANSFORM[key]]);
  }
  (L.ef ?? []).forEach((e, i) => {
    for (const param of e.ef ?? []) {
      if (param.ty === 6 || param.v === undefined) continue;
      const list = got.effects[i] ?? [];
      const found =
        list.find((x) => x[1] === param.nm && x[0] === param.mn) ?? list.find((x) => x[1] === param.nm) ?? list.find((x) => x[0] === param.mn);
      if (!found) report(name, `${e.nm} has no parameter ${param.nm ?? param.mn}`);
      else check(`${e.nm} > ${param.nm ?? param.mn}`, param.v, found[2]);
    }
  });
  const used = {};
  if (L.ty === 4) {
    for (const s of flatShapes(L.shapes, [])) {
      const mn = s.ty === 'tr' ? 'ADBE Vector Transform Group' : SHAPES[s.ty];
      const n = (used[mn] = (used[mn] ?? -1) + 1);
      const item = got.shapes.filter((x) => x[0] === mn)[n];
      if (!item || !SHAPE_VALUES[s.ty]) continue;
      for (const [key, target] of Object.entries(SHAPE_VALUES[s.ty]))
        check(`${mn.replace(/^ADBE Vector /, '')} ${n + 1} ${key}`, s[key], item[1][target]);
    }
  }
  (L.masksProperties ?? []).forEach((m, i) => {
    for (const [key, target] of Object.entries(MASK_VALUES)) check(`mask ${i + 1} ${key}`, m[key], got.masks[i]?.[target]);
    if (!!m.inv !== !!got.masks[i]?.inverted) report(name, `mask ${i + 1} inverted ${got.masks[i]?.inverted}, expected ${!!m.inv}`);
  });
  for (const s of L.sy ?? []) {
    for (const [key, target] of Object.entries(STYLE_VALUES[s.ty] ?? {})) check(`style ${target}`, s[key], got.styles[target]);
  }
  if (got.animators) {
    (L.t?.a ?? []).forEach((a, i) => {
      for (const [key, target] of Object.entries(ANIMATOR_VALUES))
        check(`text animator ${i + 1} ${key}`, a.a?.[key], got.animators[i]?.props[target]);
      [a.s ?? []].flat().forEach((s, j) => {
        if (s.t === 1) return;
        const unit = s.r === 2 ? 'Index' : 'Percent';
        const targets = { ...SELECTOR_VALUES, s: `ADBE Text ${unit} Start`, e: `ADBE Text ${unit} End`, o: `ADBE Text ${unit} Offset` };
        for (const [key, target] of Object.entries(targets)) {
          if (key === 'sm' && (s.sh ?? 1) !== 1) continue;
          check(`text animator ${i + 1} selector ${j + 1} ${key}`, s[key], got.animators[i]?.selectors[j]?.[target]);
        }
      });
    });
  }
  const doc = L.t?.d?.k?.[0]?.s;
  if (L.ty === 5 && doc) {
    for (const [key, target] of Object.entries(DOC_VALUES)) {
      if ((key === 'sc' || key === 'sw') && !doc.sc) continue;
      check(`text ${target}`, doc[key], { value: got.doc[target] });
    }
  }
}

export function audit(data, comps) {
  const problems = [];
  const expected = [
    ...(data.assets ?? []).filter((a) => a.layers).map((a) => ({ name: a.nm || a.id, layers: a.layers })),
    { name: data.nm, layers: data.layers },
  ];
  if (expected.length !== comps.length) problems.push({ comp: '', layer: '', text: `${comps.length} compositions, expected ${expected.length}` });
  expected.forEach((e, i) => {
    const comp = comps[i];
    if (!comp) return;
    const report = (layer, text) => problems.push({ comp: e.name, layer, text });
    const layers = [...e.layers].sort((a, b) => (a.ind ?? 0) - (b.ind ?? 0));
    if (layers.length === comp.layers.length) {
      layers.forEach((L, j) => {
        auditLayer(L, comp.layers[j], comp.fps, report);
        if (L.ty !== 13) auditValues(L, comp.layers[j], comp.fps, report);
        if (L.tt && comp.layers[j].matteLayer !== undefined) {
          const target = layers.find((l) => L.tp !== undefined && l.ind === L.tp);
          const want = target?.td ? target : layers[j - 1];
          if (want && comp.layers[j].matteLayer !== want.nm) report(L.nm, `matte is ${comp.layers[j].matteLayer}, expected ${want.nm}`);
        }
      });
      return;
    }
    const left = comp.layers.map((l) => l.name);
    const missing = layers.filter((l) => {
      const at = left.indexOf(l.nm);
      if (at !== -1) left.splice(at, 1);
      return at === -1;
    });
    report('', `${comp.layers.length} layers, expected ${layers.length}; missing ${missing.map((l) => `${l.nm} (ty ${l.ty})`).join(', ')}`);
  });
  return problems;
}
