import type { AeProperty, ImportLogger, Lottie } from './types';
import { keyIndices, normalizeValueDimensions, temporalEaseCount } from './utils';

// Lottie keyframe curves back to After Effects speed and influence. The exporter (keyframeHelper.jsx exportKeys) turns each key's AE
// ease into a cubic bezier: x is the influence, y the speed scaled by the segment's change and duration. This is that formula run
// backwards, so an imported key exports again to the same curve. Per property kind, as the exporter does it:
//   OneD / TwoD / ThreeD / COLOR (one ease per dimension):
//       o.x = inflOut/100            o.y = speedOut * inflOut/100 * duration / delta
//       i.x = 1 - inflIn/100         i.y = 1 - speedIn * inflIn/100 * duration / delta
//       delta = end - start per dimension (x255 for colour), 1 when it is 0
//   TwoD_SPATIAL / ThreeD_SPATIAL (one ease along the motion path):
//       o.y = speedOut / avg * inflOut/100, avg = path length / duration (y = x when the path has no length)
//   SHAPE / NO_VALUE: as spatial with avg = 1.

function isZeroVector(v: number[]): boolean {
  for (var i = 0; i < v.length; i++) {
    if (v[i] !== 0) return false;
  }
  return true;
}

function bezierCurveLength(initPos: number[], endPos: number[], outBezier: number[], inBezier: number[]): number {
  if (isZeroVector(outBezier) && isZeroVector(inBezier)) {
    var squared = 0;
    for (var s = 0; s < initPos.length; s++) {
      squared += Math.pow(endPos[s] - initPos[s], 2);
    }
    return Math.sqrt(squared);
  }
  var curveSegments = 200,
    lastPoint: number[] | null = null,
    addedLength = 0;
  for (var k = 0; k < curveSegments; k += 1) {
    var point: number[] = [];
    var perc = k / (curveSegments - 1);
    var ptDistance = 0;
    for (var i = 0; i < outBezier.length; i += 1) {
      var absTo = initPos[i] + outBezier[i];
      var absTi = endPos[i] + inBezier[i];
      var tri1 = initPos[i] + (absTo - initPos[i]) * perc;
      var tri2 = absTo + (absTi - absTo) * perc;
      var tri3 = absTi + (endPos[i] - absTi) * perc;
      var li1 = tri1 + (tri2 - tri1) * perc;
      var li2 = tri2 + (tri3 - tri2) * perc;
      point.push(li1 + (li2 - li1) * perc);
      if (lastPoint !== null) {
        ptDistance += Math.pow(point[i] - lastPoint[i], 2);
      }
    }
    addedLength += Math.sqrt(ptDistance);
    lastPoint = point;
  }
  return addedLength;
}

// A missing component reads as null, which the arithmetic below treats as 0, as the ExtendScript original did.
function easeComponent(v: Lottie, d: number): Lottie {
  if (Array.isArray(v)) {
    return d < v.length ? v[d] : v[v.length - 1];
  }
  return typeof v === 'number' ? v : null;
}

function clampInfluence(v: number): number {
  if (!(v > 0.1)) return 0.1;
  return v > 100 ? 100 : v;
}

function asArray(v: Lottie): Lottie[] {
  return Array.isArray(v) ? v : [v];
}

// Lottie's default ease on a linear key: AE exports a LINEAR key as influence 16.67% with y equal to x.
function isDefaultLinear(o: Lottie, iEase: Lottie): boolean {
  var tol = 0.002;
  var ox = easeComponent(o.x, 0),
    oy = easeComponent(o.y, 0),
    ix = easeComponent(iEase.x, 0),
    iy = easeComponent(iEase.y, 0);
  return Math.abs(ox - 0.167) < tol && Math.abs(oy - 0.167) < tol && Math.abs(ix - 0.833) < tol && Math.abs(iy - 0.833) < tol;
}

function isStraightSide(ease: Lottie): boolean {
  var xs = asArray(ease.x);
  var ys = asArray(ease.y);
  for (var d = 0; d < Math.max(xs.length, ys.length); d++) {
    var x = easeComponent(ease.x, d);
    var y = easeComponent(ease.y, d);
    if (typeof x !== 'number' || typeof y !== 'number' || Math.abs(x - y) > 0.000001) return false;
  }
  return true;
}

function isLinearSegment(kf: Lottie): boolean {
  if (!kf.o || !kf.i) return false;
  return isDefaultLinear(kf.o, kf.i) || (isStraightSide(kf.o) && isStraightSide(kf.i));
}

interface EasedKey {
  kf: Lottie;
  index: number;
  time: number;
  n: number;
}

// Sets the ease on every key of aeProp from its Lottie keyframes; the keys and their spatial tangents are already in place.
export function applyLottieEasing(
  aeProp: AeProperty,
  keyframes: Lottie[],
  frameRate: number,
  expectedDims: number,
  padValue: number,
  logger: ImportLogger | null,
): void {
  var pvt: PropertyValueType;
  try {
    pvt = aeProp.propertyValueType;
  } catch (e) {
    return;
  }
  var spatial = pvt === PropertyValueType.TwoD_SPATIAL || pvt === PropertyValueType.ThreeD_SPATIAL;
  var pathLike = pvt === PropertyValueType.SHAPE || pvt === PropertyValueType.NO_VALUE;
  var isColor = pvt === PropertyValueType.COLOR;

  var keys: EasedKey[] = [];
  var indices = keyIndices(aeProp, keyframes, frameRate);
  for (var n = 0; n < keyframes.length; n++) {
    var kf = keyframes[n];
    if (kf.t === undefined) continue;
    var time = kf.t / frameRate;
    var index = indices[n];
    if (index > 0) keys.push({ kf: kf, index: index, time: time, n: n });
  }
  if (keys.length < 2) return;

  function valueOf(kf: Lottie, next: Lottie): Lottie {
    var v = kf.s;
    if (v === undefined && next) v = next.e;
    if (v === undefined) return null;
    if (pathLike) return null;
    v = asArray(v);
    return expectedDims > 0 ? normalizeValueDimensions(v, expectedDims, padValue) : v.slice(0);
  }

  // Speed and influence for one side of one segment; side is "out" (start key) or "in" (end key).
  function easesFor(segStart: EasedKey, segEnd: EasedKey, side: 'out' | 'in', count: number): KeyframeEase[] | null {
    var kf = segStart.kf;
    var ease = side === 'out' ? kf.o : kf.i;
    var eases: KeyframeEase[] = [];
    var duration = segEnd.time - segStart.time;
    if (!ease || duration <= 0) return null;
    var a = valueOf(kf, null);
    var b = valueOf(segEnd.kf, null) || (kf.e !== undefined ? valueOf({ s: kf.e }, null) : null);
    var d, x, y, influence, speed;
    if (spatial || pathLike) {
      x = easeComponent(ease.x, 0);
      y = easeComponent(ease.y, 0);
      if (x === null || y === null) return null;
      var avg = 1;
      if (spatial) {
        if (!a || !b) return null;
        var dims = pvt === PropertyValueType.TwoD_SPATIAL ? 2 : 3;
        var to = normalizeValueDimensions(kf.to && kf.to.length ? kf.to : [0, 0, 0], dims);
        var ti = normalizeValueDimensions(kf.ti && kf.ti.length ? kf.ti : [0, 0, 0], dims);
        var len = bezierCurveLength(normalizeValueDimensions(a, dims), normalizeValueDimensions(b, dims), to, ti);
        avg = len / duration;
      }
      if (side === 'out') {
        influence = x * 100;
        speed = x > 0.0001 && avg !== 0 ? (y * avg) / x : 0;
      } else {
        influence = (1 - x) * 100;
        speed = 1 - x > 0.0001 && avg !== 0 ? ((1 - y) * avg) / (1 - x) : 0;
      }
      for (d = 0; d < count; d++) eases.push(new KeyframeEase(speed, clampInfluence(influence)));
      return eases;
    }
    if (!a || !b) return null;
    for (d = 0; d < count; d++) {
      x = easeComponent(ease.x, d);
      y = easeComponent(ease.y, d);
      if (x === null || y === null) return null;
      var delta = d < a.length && d < b.length ? b[d] - a[d] : 0;
      if (isColor) delta *= 255;
      if (isColor && Math.abs(delta) < 0.0000001) delta = 1;
      if (side === 'out') {
        influence = x * 100;
        speed = x > 0.0001 ? (y * delta) / (duration * x) : 0;
      } else {
        influence = (1 - x) * 100;
        speed = 1 - x > 0.0001 ? ((1 - y) * delta) / (duration * (1 - x)) : 0;
      }
      eases.push(new KeyframeEase(speed, clampInfluence(influence)));
    }
    return eases;
  }

  for (var k = 0; k < keys.length; k++) {
    var key = keys[k];
    var inLinear = k > 0 && isLinearSegment(keys[k - 1].kf);
    var outLinear = k < keys.length - 1 && isLinearSegment(key.kf);
    var hold = key.kf.h === 1 || key.kf.h === true;
    var inType = inLinear ? KeyframeInterpolationType.LINEAR : KeyframeInterpolationType.BEZIER;
    var outType = KeyframeInterpolationType.BEZIER;
    if (hold) {
      outType = KeyframeInterpolationType.HOLD;
    } else if (outLinear) {
      outType = KeyframeInterpolationType.LINEAR;
    }
    if (k > 0 && (keys[k - 1].kf.h === 1 || keys[k - 1].kf.h === true)) {
      inType = KeyframeInterpolationType.HOLD;
    }
    var curved = inType === KeyframeInterpolationType.BEZIER || outType === KeyframeInterpolationType.BEZIER;
    if (curved) {
      var count = temporalEaseCount(aeProp, key.index, expectedDims);
      var outE = k < keys.length - 1 ? easesFor(key, keys[k + 1], 'out', count) : null;
      var inE = k > 0 ? easesFor(keys[k - 1], key, 'in', count) : null;
      var current;
      try {
        if (!outE || !inE) {
          current = { inE: aeProp.keyInTemporalEase(key.index), outE: aeProp.keyOutTemporalEase(key.index) };
          outE = outE || current.outE;
          inE = inE || current.inE;
        }
        aeProp.setTemporalEaseAtKey(key.index, inE, outE);
      } catch (e) {
        if (logger) logger.log('      [Warn] Ease failed on ' + aeProp.name + ': ' + e.toString());
      }
    }

    try {
      if (curved || aeProp.keyInInterpolationType(key.index) !== inType || aeProp.keyOutInterpolationType(key.index) !== outType) {
        aeProp.setInterpolationTypeAtKey(key.index, inType, outType);
      }
    } catch (e) {
      if (logger) logger.log('      [Warn] Interpolation failed on ' + aeProp.name + ': ' + e.toString());
    }
  }
}
