import type { AeProperty, ImportLogger, Lottie } from './types';
import { applyLottieEasing } from './easing';
import {
  fmtValue,
  getPadValue,
  getPropertyDimensions,
  isSeparatedProp,
  keyIndices,
  normalizeValueDimensions,
  separateCoincidentKeys,
  setExpression,
  setKeys,
  unwrapShapeData,
  validFrameRate,
} from './utils';

// The engine renders values After Effects' own controls do not allow (a range selector at 130%, a text spacing under its minimum).
// AE refuses them, so they are brought to the nearest value AE accepts, once per property with a warning naming the original.
function clampToPropertyRange(aeProp: AeProperty, val: Lottie, logger: ImportLogger | null): Lottie {
  if (typeof val !== 'number') return val;
  var min = null,
    max = null;
  try {
    if (aeProp.hasMin) min = aeProp.minValue;
    if (aeProp.hasMax) max = aeProp.maxValue;
  } catch (e) {
    return val;
  }
  var clamped = val;
  if (min !== null && clamped < min) clamped = min;
  if (max !== null && clamped > max) clamped = max;
  if (clamped !== val && logger && !aeProp.__bfClampLogged) {
    logger.log('      [Warn] ' + aeProp.name + ' ' + val + " is outside After Effects' range; set to " + clamped);
    try {
      aeProp.__bfClampLogged = true;
    } catch (e2) {
      // some properties refuse expando fields; the warning may then repeat
    }
  }
  return clamped;
}

function isSpatialProperty(aeProp: AeProperty): boolean {
  try {
    var pType = aeProp.propertyValueType;
    return pType === PropertyValueType.TwoD_SPATIAL || pType === PropertyValueType.ThreeD_SPATIAL;
  } catch (e) {
    try {
      return !!aeProp.isSpatial;
    } catch (e2) {
      return false;
    }
  }
}

function applySpatialTangents(aeProp: AeProperty, keyframes: Lottie[], values: Lottie[], frameRate: number): void {
  // Tangents match the property: TwoD_SPATIAL takes 2 elements, ThreeD_SPATIAL 3.
  var tanDims = aeProp.propertyValueType === PropertyValueType.TwoD_SPATIAL ? 2 : 3;
  var indices = keyIndices(aeProp, keyframes, frameRate);
  var restoreValue = aeProp.matchName === 'ADBE Orientation';
  var n = -1;
  for (var i = 0; i < keyframes.length; i++) {
    var kf = keyframes[i];
    if (kf.t === undefined || kf.s === undefined) continue;
    n++;
    if (indices[i] < 1) continue;
    var outTan = kf.to || [];
    var inTan = (i > 0 && keyframes[i - 1].ti) || [];
    outTan = normalizeValueDimensions(outTan.length ? outTan : [0, 0, 0], tanDims);
    inTan = normalizeValueDimensions(inTan.length ? inTan : [0, 0, 0], tanDims);
    aeProp.setSpatialTangentsAtKey(indices[i], inTan, outTan);
    // AE moves the key itself when its tangents are set on Orientation (a last key at [352, 350, 140] became
    // [352, 350, 0]); setting the value again keeps the tangents and restores it.
    if (restoreValue) {
      try {
        aeProp.setValueAtKey(indices[i], values[n]);
      } catch (e) {
        // the key keeps AE's value
      }
    }
  }
}

// A Lottie property (static or animated) onto an AE property: dimensions normalised, spatial tangents and temporal easing set.
export function applyProperty(aeProp: AeProperty, lottieProp: Lottie, frameRate: number, logger: ImportLogger | null): void {
  if (!aeProp || !lottieProp) return;

  if (isSeparatedProp(lottieProp)) {
    applySeparatedProperty(aeProp, lottieProp, validFrameRate(frameRate, 30), logger);
    return;
  }

  if (lottieProp.k === undefined) return;

  frameRate = validFrameRate(frameRate, 30);

  if (logger && logger.verbose) logger.log('    Applying prop: ' + aeProp.name);

  // Dimensions are read before any setValue: a mismatch makes text animator properties throw an uncatchable "divide by zero".
  var expectedDims = getPropertyDimensions(aeProp);
  var padValue = getPadValue(aeProp);
  if (logger && logger.verbose && expectedDims > 0) logger.log('      Property expects ' + expectedDims + 'd value');

  var val;
  if (lottieProp.a === 0 || typeof lottieProp.k === 'number' || (Array.isArray(lottieProp.k) && typeof lottieProp.k[0] === 'number')) {
    val = lottieProp.k;

    if (expectedDims === 1 && Array.isArray(val) && val.length >= 1) {
      val = val[0];
    } else if (Array.isArray(val)) {
      val = normalizeValueDimensions(val, expectedDims, padValue);
    }

    val = clampToPropertyRange(aeProp, val, logger);
    if (logger && logger.verbose) logger.log('      Static Value: ' + fmtValue(val));
    try {
      aeProp.setValue(val);
    } catch (e) {
      // AE throws "divide by zero" on various 2D setValue calls; setValueAtTime(0, val) often avoids it.
      try {
        aeProp.setValueAtTime(0, val);
        if (logger) logger.log('      [Warn] setValue failed, used setValueAtTime(0)');
      } catch (e2) {
        if (logger) logger.log('      [Warn] setValue failed: ' + e.toString());
      }
    }
  } else if (lottieProp.a === 1 && Array.isArray(lottieProp.k)) {
    var keyframes = separateCoincidentKeys(lottieProp.k);
    if (logger && logger.verbose) logger.log('      Animated: ' + keyframes.length + ' keys');
    var times: number[] = [];
    var values: Lottie[] = [];
    for (var i = 0; i < keyframes.length; i++) {
      var kf = keyframes[i];
      if (kf.t === undefined || kf.s === undefined) continue;
      val = kf.s;
      if (expectedDims === 1 && Array.isArray(val) && val.length >= 1) {
        val = val[0];
      } else if (Array.isArray(val)) {
        val = normalizeValueDimensions(val, expectedDims, padValue);
      }
      times.push(kf.t / frameRate);
      values.push(clampToPropertyRange(aeProp, val, logger));
    }
    setKeys(aeProp, times, values);
    if (isSpatialProperty(aeProp)) applySpatialTangents(aeProp, keyframes, values, frameRate);
    // Eases go on once every key exists: each one reads the segment to the next key.
    applyLottieEasing(aeProp, keyframes, frameRate, expectedDims, padValue, logger);
  }

  // The Bodymovin expression on the property ("x"); the values above are its pre-expression base.
  if (typeof lottieProp.x === 'string') {
    try {
      setExpression(aeProp, lottieProp);
      if (logger) logger.log('      Expression applied');
    } catch (e) {
      if (logger) logger.log('      [Warn] Expression failed: ' + e.toString());
    }
  }
}

function applySeparatedProperty(aeProp: AeProperty, lottieProp: Lottie, frameRate: number, logger: ImportLogger | null): void {
  var dims = [lottieProp.x, lottieProp.y, lottieProp.z];

  var dimCount = getPropertyDimensions(aeProp);

  if (aeProp.isSeparationLeader === true && dimCount > 0) {
    aeProp.dimensionsSeparated = true;
    if (logger) logger.log('      Separated dimensions on ' + aeProp.name);
    for (var d = 0; d < dims.length && d < dimCount; d++) {
      if (!dims[d]) continue;
      applyProperty(aeProp.getSeparationFollower(d), dims[d], frameRate, logger);
    }
    return;
  }

  var merged = [];
  var allStatic = true;
  for (var m = 0; m < dims.length; m++) {
    if (!dims[m]) continue;
    if (dims[m].a === 1 || dims[m].k === undefined) {
      allStatic = false;
      break;
    }
    merged.push(Array.isArray(dims[m].k) ? dims[m].k[0] : dims[m].k);
  }

  if (allStatic && merged.length > 0) {
    if (logger) logger.log('      Separated dimensions merged: ' + fmtValue(merged));
    applyProperty(aeProp, { a: 0, k: merged }, frameRate, logger);
  } else if (logger) {
    logger.log(
      '      [Warn] Separated dimensions on ' +
        aeProp.name +
        ': AE cannot separate this property and the components are animated or missing; skipped',
    );
  }
}

function buildShapeValue(raw: Lottie): Shape | null {
  var d = unwrapShapeData(raw);
  if (!d) return null;
  var shapeObj = new Shape();
  shapeObj.vertices = d.v;
  shapeObj.inTangents = d.i;
  shapeObj.outTangents = d.o;
  if (d.c !== undefined) shapeObj.closed = !!d.c;
  return shapeObj;
}

// A Lottie path (a mask path or a shape layer path) onto an AE shape property.
export function applyPathProperty(aeProp: AeProperty, lottieProp: Lottie, frameRate: number, logger: ImportLogger | null): void {
  if (lottieProp.k === undefined) return;

  frameRate = validFrameRate(frameRate, 30);

  var shapeObj;
  if (lottieProp.a === 1) {
    var keyframes = separateCoincidentKeys(lottieProp.k);
    var times: number[] = [];
    var shapeValues: Shape[] = [];
    for (var i = 0; i < keyframes.length; i++) {
      var kf = keyframes[i];
      shapeObj = buildShapeValue(kf.s);
      if (shapeObj) {
        times.push(kf.t / frameRate);
        shapeValues.push(shapeObj);
      } else if (logger) {
        logger.log('      [Warn] Path keyframe ' + i + ' (t=' + kf.t + ') has no usable shape data');
      }
    }
    setKeys(aeProp, times, shapeValues);
    applyLottieEasing(aeProp, keyframes, frameRate, 0, 0, logger);
  } else {
    shapeObj = buildShapeValue(lottieProp.k);
    if (shapeObj) {
      aeProp.setValue(shapeObj);
    } else if (logger) {
      logger.log('      [Warn] Static path has no usable shape data');
    }
  }
}

export function applyTransformProp(aeProp: AeProperty, lottieProp: Lottie, label: string, frameRate: number, logger: ImportLogger | null): void {
  if (!aeProp || !lottieProp) return;
  try {
    applyProperty(aeProp, lottieProp, frameRate, logger);
  } catch (e) {
    if (logger) {
      logger.log('      [ERROR] ' + label + ' failed: ' + e.toString() + (e.line !== undefined ? ' (line ' + e.line + ')' : ''));
    }
  }
}

// A Lottie transform (ks) onto a layer's transform or a shape group's "ADBE Vector Transform Group"; a layer has the .transform shorthand.
export function applyTransform(transformGroup: AeProperty, ks: Lottie, frameRate: number, logger: ImportLogger | null): void {
  var isLayer = transformGroup.transform !== undefined;
  var root = isLayer ? transformGroup.transform : transformGroup;

  var isCamera = isLayer && transformGroup instanceof CameraLayer;

  var propAnchor = isLayer ? root.property('ADBE Anchor Point') : root.property('ADBE Vector Anchor');
  var propPos = isLayer ? root.position : root.property('ADBE Vector Position');
  var propScale = isLayer ? root.scale : root.property('ADBE Vector Scale');
  var propRot = isLayer ? root.rotation : root.property('ADBE Vector Rotation');
  var propOpac = isLayer ? root.opacity : root.property('ADBE Vector Group Opacity');

  applyTransformProp(propAnchor, ks.a, isCamera ? 'Point of Interest' : 'Anchor Point', frameRate, logger);
  applyTransformProp(propPos, ks.p, 'Position', frameRate, logger);
  if (!isCamera) {
    applyTransformProp(propScale, ks.s, 'Scale', frameRate, logger);
  }
  applyTransformProp(propRot, ks.r, 'Rotation', frameRate, logger);
  if (!isCamera) {
    applyTransformProp(propOpac, ks.o, 'Opacity', frameRate, logger);
  }

  if (isLayer && (isCamera || transformGroup.threeDLayer)) {
    applyTransformProp(root.property('ADBE Orientation'), ks.or, 'Orientation', frameRate, logger);
    applyTransformProp(root.property('ADBE Rotate X'), ks.rx, 'X Rotation', frameRate, logger);
    applyTransformProp(root.property('ADBE Rotate Y'), ks.ry, 'Y Rotation', frameRate, logger);
    applyTransformProp(root.property('ADBE Rotate Z'), ks.rz, 'Z Rotation', frameRate, logger);
  }

  // Skew exists only on shape group transforms.
  if (!isLayer) {
    var propSkew = root.property('ADBE Vector Skew');
    var propSkewAxis = root.property('ADBE Vector Skew Axis');
    applyTransformProp(propSkew, ks.sk, 'Skew', frameRate, logger);
    applyTransformProp(propSkewAxis, ks.sa, 'Skew Axis', frameRate, logger);
  }
}
