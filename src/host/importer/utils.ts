import type { AeProperty, Lottie } from './types';

// Bodymovin exports expressions with $bm_* helper calls and returns the result in $bm_rt. AE has no definition for those, so prepend a
// shim and return $bm_rt.
const BM_EXPRESSION_SHIM = [
  'var $bm_rt;',
  'function $bm_op(a, b, f) {',
  '    var i, n, r;',
  '    if (a instanceof Array && b instanceof Array) {',
  '        r = []; n = Math.max(a.length, b.length);',
  '        for (i = 0; i < n; i++) { r[i] = f(a[i] || 0, b[i] || 0); }',
  '        return r;',
  '    }',
  '    if (a instanceof Array) {',
  '        r = [];',
  '        for (i = 0; i < a.length; i++) { r[i] = f(a[i], b); }',
  '        return r;',
  '    }',
  '    if (b instanceof Array) {',
  '        r = [];',
  '        for (i = 0; i < b.length; i++) { r[i] = f(a, b[i]); }',
  '        return r;',
  '    }',
  '    return f(a, b);',
  '}',
  'function $bm_sum(a, b) { return $bm_op(a, b, function (x, y) { return x + y; }); }',
  'function $bm_sub(a, b) { return $bm_op(a, b, function (x, y) { return x - y; }); }',
  'function $bm_mul(a, b) { return $bm_op(a, b, function (x, y) { return x * y; }); }',
  'function $bm_div(a, b) { return $bm_op(a, b, function (x, y) { return x / y; }); }',
  'function $bm_mod(a, b) { return $bm_op(a, b, function (x, y) { return x % y; }); }',
  'function $bm_neg(a) { return $bm_mul(a, -1); }',
  '',
].join('\n');

// The panel turns exported expressions back into After Effects' own form before import (core/expressions/native.ts), so most arrive
// without $bm_ calls and are applied as they are. The shim is only for one the panel could not read back.
export function wrapLottieExpression(expr: unknown, thirdValue?: number): string {
  var src = String(expr);
  if (thirdValue !== undefined && !/value\.length\s*>\s*2/.test(src)) {
    src = src.replace(/(^|[^\w.$])value\s*\[\s*2\s*\]/g, '$1(value.length > 2 ? value[2] : ' + thirdValue + ')');
  }
  if (src.indexOf('$bm_') === -1) {
    return src;
  }
  var shim = BM_EXPRESSION_SHIM + 'function $bm_isInstanceOfArray(a) { return a instanceof Array; }\n' + 'var $bm_transform = thisLayer.transform;\n';
  if (src.indexOf('$bm_rt') >= 0) {
    return shim + src + '\n$bm_rt;';
  }
  return shim + src;
}

var expressionCount = 0;

export function countExpressions(): number {
  return expressionCount;
}

export function setExpression(aeProp: AeProperty, lottieProp: Lottie): void {
  var dims = getPropertyDimensions(aeProp);
  var thirdValue;
  if (dims === 2 || dims === 3) {
    thirdValue = Array.isArray(lottieProp.k) && typeof lottieProp.k[2] === 'number' ? lottieProp.k[2] : getPadValue(aeProp);
  }
  expressionCount++;
  aeProp.expression = wrapLottieExpression(lottieProp.x, thirdValue);
}

function sameData(a: Lottie, b: Lottie): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) && a.length !== b.length) return false;
  for (var key in a) {
    if (a.hasOwnProperty(key) && !sameData(a[key], b[key])) return false;
  }
  return true;
}

const JUMP_FRAMES = 0.05;

export function separateCoincidentKeys(keys: Lottie[]): Lottie[] {
  var result: Lottie[] = [];
  var first = 0;
  while (first < keys.length) {
    var last = first;
    while (last + 1 < keys.length && keys[first].t !== undefined && keys[last + 1].t === keys[first].t) last++;
    if (last > first && keys[first].s !== undefined && !sameData(keys[first].s, keys[last].s)) {
      result.push({ t: keys[first].t - JUMP_FRAMES, s: keys[first].s, h: 1 });
    }
    result.push(keys[last]);
    first = last + 1;
  }
  return result;
}

export function orderLayersByInd(layers: Lottie[]): Lottie[] {
  var tagged = [];
  for (var i = 0; i < layers.length; i++) {
    if (typeof layers[i].ind !== 'number') return layers;
    tagged.push({ layer: layers[i], ind: layers[i].ind, pos: i });
  }
  tagged.sort(function (a, b) {
    return a.ind - b.ind || a.pos - b.pos;
  });
  var sorted = [];
  for (var j = 0; j < tagged.length; j++) sorted.push(tagged[j].layer);
  return sorted;
}

export function matteSourceIndex(layers: Lottie[], layerData: Lottie): number | undefined {
  var above: Lottie = null;
  var target: Lottie = null;
  for (var i = 0; i < layers.length; i++) {
    if (layers[i] === layerData && i > 0) above = layers[i - 1];
    if (layerData.tp !== undefined && layers[i].ind === layerData.tp) target = layers[i];
  }
  return above && above.td && !(target && target.td) ? above.ind : layerData.tp;
}

// A frame rate must be positive and finite, or every time calculation divides by zero.
export function validFrameRate(value: unknown, fallback: unknown): number {
  var n = Number(value);
  var fb = Number(fallback);
  if (n > 0 && isFinite(n)) return n;
  if (fb > 0 && isFinite(fb)) return fb;
  return 30;
}

// 1, 2, 3, 4 (an RGBA colour), or -1 when the property's value type is unknown (CEP_GOTCHAS.md #7).
export function getPropertyDimensions(aeProp: AeProperty): number {
  try {
    var pvt = aeProp.propertyValueType;
    if (pvt === PropertyValueType.COLOR) return 4;
    if (pvt === PropertyValueType.ThreeD_SPATIAL || pvt === PropertyValueType.ThreeD) return 3;
    if (pvt === PropertyValueType.TwoD_SPATIAL || pvt === PropertyValueType.TwoD) return 2;
    if (pvt === PropertyValueType.OneD) return 1;
  } catch (e) {
    // an unreadable value type stays unknown
  }
  return -1;
}

export function isColorProperty(aeProp: AeProperty): boolean {
  try {
    return aeProp.propertyValueType === PropertyValueType.COLOR;
  } catch (e) {
    return false;
  }
}

// Always a NEW array: handing AE a reference into the parsed JSON makes text animator properties throw "divide by zero"
// (see setAnimatorPositionValue).
export function normalizeValueDimensions(val: Lottie, expectedDims: number, padValue?: number): Lottie {
  if (!Array.isArray(val)) return val;
  if (expectedDims <= 0) return val.slice(0);
  var pad = padValue === undefined ? 0 : padValue;
  var result = val.slice(0, expectedDims);
  while (result.length < expectedDims) result.push(pad);
  return result;
}

// ExtendScript throws "invalid numeric result (divide by zero?)" when an Array is concatenated into a string, so every logged value goes
// through this.
export function fmtValue(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.join(', ') + ']';
  if (v === null || v === undefined) return String(v);
  if (typeof v === 'object') return '[object]';
  return String(v);
}

const SCALE_MATCH_NAMES: Record<string, boolean> = {
  'ADBE Scale': true,
  'ADBE Vector Scale': true,
  'ADBE Text Scale 3D': true,
};

export function getPadValue(aeProp: AeProperty): number {
  if (isColorProperty(aeProp)) return 1;
  if (SCALE_MATCH_NAMES[aeProp.matchName] === true) return 100;
  return 0;
}

// After Effects stores key times about 2e-5 s off the requested time (a key set at frame 75.896 of 25 fps reads back 1.97e-5 s early).
const TIME_EPSILON = 5e-4;

export function timesEqual(a: number, b: number): boolean {
  return Math.abs(a - b) < TIME_EPSILON;
}

export function keyIndexAtTime(aeProp: AeProperty, time: number): number {
  if (aeProp.numKeys < 1) return -1;
  var ki = aeProp.nearestKeyIndex(time);
  if (ki >= 1 && timesEqual(aeProp.keyTime(ki), time)) return ki;
  return -1;
}

export function setKeys(aeProp: AeProperty, times: number[], values: Lottie[]): void {
  var batched = false;
  if (times.length > 1) {
    try {
      aeProp.setValuesAtTimes(times, values);
      batched = true;
    } catch (e) {
      batched = false;
    }
  }
  if (batched) return;
  for (var i = 0; i < times.length; i++) {
    aeProp.setValueAtTime(times[i], values[i]);
  }
}

export function keyIndices(aeProp: AeProperty, keyframes: Lottie[], frameRate: number): number[] {
  var usable = 0;
  var sorted = true;
  var last = -Infinity;
  for (var i = 0; i < keyframes.length; i++) {
    if (keyframes[i].t === undefined || keyframes[i].s === undefined) continue;
    usable++;
    if (keyframes[i].t <= last) sorted = false;
    last = keyframes[i].t;
  }
  var direct = sorted && aeProp.numKeys === usable;
  var result: number[] = [];
  var next = 1;
  for (var k = 0; k < keyframes.length; k++) {
    if (keyframes[k].t === undefined) {
      result.push(-1);
    } else if (direct) {
      result.push(keyframes[k].s === undefined ? -1 : next++);
    } else {
      result.push(keyIndexAtTime(aeProp, keyframes[k].t / frameRate));
    }
  }
  return result;
}

export function isSeparatedProp(lottieProp: Lottie): boolean {
  if (!lottieProp || lottieProp.s !== true) return false;
  if (typeof lottieProp.x === 'string') return false;
  return lottieProp.x !== undefined || lottieProp.y !== undefined;
}

export function unwrapShapeData(raw: Lottie): Lottie {
  var d = raw;
  if (Array.isArray(d)) d = d[0];
  if (!d || d.v === undefined) return null;
  return d;
}

export function temporalEaseCount(aeProp: AeProperty, keyIndex: number, fallbackDims: number): number {
  var existing = aeProp.keyInTemporalEase(keyIndex);
  if (existing && existing.length > 0) return existing.length;
  return fallbackDims > 0 ? fallbackDims : 1;
}

// "#RRGGBB" to [R, G, B] in 0..1.
export function hexToRgb(hex: unknown): [number, number, number] {
  if (typeof hex !== 'string') return [1, 1, 1];
  var result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result ? [parseInt(result[1], 16) / 255, parseInt(result[2], 16) / 255, parseInt(result[3], 16) / 255] : [1, 1, 1];
}

export function mapBlendMode(bm: number): BlendingMode {
  switch (bm) {
    case 0:
      return BlendingMode.NORMAL;
    case 1:
      return BlendingMode.MULTIPLY;
    case 2:
      return BlendingMode.SCREEN;
    case 3:
      return BlendingMode.OVERLAY;
    case 4:
      return BlendingMode.DARKEN;
    case 5:
      return BlendingMode.LIGHTEN;
    case 6:
      return BlendingMode.COLOR_DODGE;
    case 7:
      return BlendingMode.COLOR_BURN;
    case 8:
      return BlendingMode.HARD_LIGHT;
    case 9:
      return BlendingMode.SOFT_LIGHT;
    case 10:
      return BlendingMode.DIFFERENCE;
    case 11:
      return BlendingMode.EXCLUSION;
    case 12:
      return BlendingMode.HUE;
    case 13:
      return BlendingMode.SATURATION;
    case 14:
      return BlendingMode.COLOR;
    case 15:
      return BlendingMode.LUMINOSITY;
    case 16:
      return BlendingMode.ADD;
    case 17:
      return BlendingMode.HARD_MIX;
    case 18:
      return BlendingMode.LINEAR_BURN;
    case 19:
      return BlendingMode.DARKER_COLOR;
    case 20:
      return BlendingMode.LINEAR_DODGE;
    case 21:
      return BlendingMode.LIGHTER_COLOR;
    case 22:
      return BlendingMode.VIVID_LIGHT;
    case 23:
      return BlendingMode.LINEAR_LIGHT;
    case 24:
      return BlendingMode.PIN_LIGHT;
    case 25:
      return BlendingMode.SUBTRACT;
    case 26:
      return BlendingMode.DIVIDE;
    default:
      return BlendingMode.NORMAL;
  }
}

export function mapJustification(j: number): ParagraphJustification {
  switch (j) {
    case 0:
      return ParagraphJustification.LEFT_JUSTIFY;
    case 1:
      return ParagraphJustification.RIGHT_JUSTIFY;
    case 2:
      return ParagraphJustification.CENTER_JUSTIFY;
    case 3:
      return ParagraphJustification.FULL_JUSTIFY_LASTLINE_LEFT;
    case 4:
      return ParagraphJustification.FULL_JUSTIFY_LASTLINE_RIGHT;
    case 5:
      return ParagraphJustification.FULL_JUSTIFY_LASTLINE_CENTER;
    case 6:
      return ParagraphJustification.FULL_JUSTIFY_LASTLINE_FULL;
    default:
      return ParagraphJustification.CENTER_JUSTIFY;
  }
}
