import type { AeProperty, ImportLogger, Lottie } from './types';
import { applyPathProperty, applyProperty, applyTransform } from './properties';
import { fmtValue, isSeparatedProp, setExpression } from './utils';

// Shape layers. Each Lottie shape type ("ty") has its own builder. Lottie's `it[]` order matches AE's shape group order, so iterating
// forward and appending with addProperty gives the right stacking.

function applyShapeBlendMode(bm: number | undefined, logger: ImportLogger | null): void {
  if (bm === undefined || bm === 0) return;
  if (logger) logger.log('      [!] Shape blend mode ' + bm + " not applied (Lottie enum does not match AE's shape dropdown)");
}

interface ModifierDef {
  matchName: string;
  props: Record<string, string>;
}

const SHAPE_MODIFIERS: Record<string, ModifierDef> = {
  rd: { matchName: 'ADBE Vector Filter - RC', props: { r: 'ADBE Vector RoundCorner Radius' } },
  rp: {
    matchName: 'ADBE Vector Filter - Repeater',
    props: { c: 'ADBE Vector Repeater Copies', o: 'ADBE Vector Repeater Offset', m: 'ADBE Vector Repeater Order' },
  },
  mm: { matchName: 'ADBE Vector Filter - Merge', props: { mm: 'ADBE Vector Merge Type' } },
  op: {
    matchName: 'ADBE Vector Filter - Offset',
    props: { a: 'ADBE Vector Offset Amount', lj: 'ADBE Vector Offset Line Join', ml: 'ADBE Vector Offset Miter Limit' },
  },
  pb: { matchName: 'ADBE Vector Filter - PB', props: { a: 'ADBE Vector PuckerBloat Amount' } },
  zz: {
    matchName: 'ADBE Vector Filter - Zigzag',
    props: { s: 'ADBE Vector Zigzag Size', r: 'ADBE Vector Zigzag Detail', pt: 'ADBE Vector Zigzag Points' },
  },
  tw: { matchName: 'ADBE Vector Filter - Twist', props: { a: 'ADBE Vector Twist Angle', c: 'ADBE Vector Twist Center' } },
};

const REPEATER_TRANSFORM: Record<string, string> = {
  a: 'ADBE Vector Repeater Anchor',
  p: 'ADBE Vector Repeater Position',
  s: 'ADBE Vector Repeater Scale',
  r: 'ADBE Vector Repeater Rotation',
  so: 'ADBE Vector Repeater Opacity 1',
  eo: 'ADBE Vector Repeater Opacity 2',
};

function setModifierProps(group: AeProperty, data: Lottie, props: Record<string, string>, frameRate: number, logger: ImportLogger | null): void {
  for (var key in props) {
    if (!props.hasOwnProperty(key) || data[key] === undefined) continue;
    setShapeProp(group, props[key], typeof data[key] === 'number' ? { a: 0, k: data[key] } : data[key], frameRate, logger);
  }
}

function addShapeModifier(targetGroup: AeProperty, shapeItem: Lottie, index: number, frameRate: number, logger: ImportLogger | null): void {
  var def = SHAPE_MODIFIERS[shapeItem.ty];
  var modifier = targetGroup.addProperty(def.matchName);
  if (shapeItem.nm) modifier.name = shapeItem.nm;
  setModifierProps(modifier, shapeItem, def.props, frameRate, logger);
  if (shapeItem.ty === 'rp' && shapeItem.tr) {
    setModifierProps(modifier.property('ADBE Vector Repeater Transform'), shapeItem.tr, REPEATER_TRANSFORM, frameRate, logger);
  }
  modifier.enabled = false;
  if (logger) logger.log("    [Warn] '" + (shapeItem.nm || shapeItem.ty + ' ' + index) + "' is not rendered by Blitframe; imported switched off");
}

export function buildShapes(targetGroup: AeProperty, shapes: Lottie[], frameRate: number, logger: ImportLogger | null): void {
  if (!shapes) return;

  for (var i = 0; i < shapes.length; i++) {
    var shapeItem = shapes[i];
    var before = targetGroup.numProperties;

    switch (shapeItem.ty) {
      case 'gr':
        addShapeGroup(targetGroup, shapeItem, i, frameRate, logger);
        break;
      case 'sh':
        addShapePath(targetGroup, shapeItem, i, frameRate, logger);
        break;
      case 'rc':
        addShapeRect(targetGroup, shapeItem, i, frameRate, logger);
        break;
      case 'el':
        addShapeEllipse(targetGroup, shapeItem, i, frameRate, logger);
        break;
      case 'sr':
        addShapePolystar(targetGroup, shapeItem, i, frameRate, logger);
        break;
      case 'rd':
      case 'rp':
      case 'mm':
      case 'op':
      case 'pb':
      case 'zz':
      case 'tw':
        addShapeModifier(targetGroup, shapeItem, i, frameRate, logger);
        break;
      case 'fl':
        addShapeFill(targetGroup, shapeItem, frameRate, logger);
        break;
      case 'st':
        addShapeStroke(targetGroup, shapeItem, frameRate, logger);
        break;
      case 'tm':
        addShapeTrim(targetGroup, shapeItem, i, frameRate, logger);
        break;
      case 'gf':
        addShapeGradientFill(targetGroup, shapeItem, frameRate, logger);
        break;
      case 'gs':
        addShapeGradientStrokeAsSolid(targetGroup, shapeItem, frameRate, logger);
        break;
      case 'tr':
        addShapeTransform(targetGroup, shapeItem, frameRate, logger);
        break;
      default:
        if (logger) logger.log('    [Shape] Unsupported type: ' + shapeItem.ty);
    }

    if (shapeItem.hd === true && targetGroup.numProperties > before) {
      targetGroup.property(targetGroup.numProperties).enabled = false;
    }
  }
}

function addShapeGroup(targetGroup: AeProperty, shapeItem: Lottie, index: number, frameRate: number, logger: ImportLogger | null): void {
  var newGroup = targetGroup.addProperty('ADBE Vector Group');
  newGroup.name = shapeItem.nm || 'Group ' + index;

  applyShapeBlendMode(shapeItem.bm, logger);

  if (shapeItem.it) {
    buildShapes(newGroup.property('ADBE Vectors Group'), shapeItem.it, frameRate, logger);
  }
}

function addShapeRect(targetGroup: AeProperty, shapeItem: Lottie, index: number, frameRate: number, logger: ImportLogger | null): void {
  var rect = targetGroup.addProperty('ADBE Vector Shape - Rect');
  rect.name = shapeItem.nm || 'Rectangle ' + index;
  if (logger) logger.log('    [Rect] ' + rect.name);

  if (shapeItem.d !== undefined) {
    try {
      rect.property('ADBE Vector Shape Direction').setValue(shapeItem.d);
    } catch (e) {
      // the direction stays AE's default
    }
  }
  setShapeProp(rect, 'ADBE Vector Rect Size', shapeItem.s, frameRate, logger);
  setShapeProp(rect, 'ADBE Vector Rect Position', shapeItem.p, frameRate, logger);
  setShapeProp(rect, 'ADBE Vector Rect Roundness', shapeItem.r, frameRate, logger);
}

function addShapeEllipse(targetGroup: AeProperty, shapeItem: Lottie, index: number, frameRate: number, logger: ImportLogger | null): void {
  var ellipse = targetGroup.addProperty('ADBE Vector Shape - Ellipse');
  ellipse.name = shapeItem.nm || 'Ellipse ' + index;
  if (logger) logger.log('    [Ellipse] ' + ellipse.name);

  if (shapeItem.d !== undefined) {
    try {
      ellipse.property('ADBE Vector Shape Direction').setValue(shapeItem.d);
    } catch (e) {
      // the direction stays AE's default
    }
  }
  setShapeProp(ellipse, 'ADBE Vector Ellipse Size', shapeItem.s, frameRate, logger);
  setShapeProp(ellipse, 'ADBE Vector Ellipse Position', shapeItem.p, frameRate, logger);
}

function addShapePolystar(targetGroup: AeProperty, shapeItem: Lottie, index: number, frameRate: number, logger: ImportLogger | null): void {
  var star = targetGroup.addProperty('ADBE Vector Shape - Star');
  star.name = shapeItem.nm || 'Polystar ' + index;
  if (logger) logger.log('    [Polystar] ' + star.name + ' (sy=' + shapeItem.sy + ')');

  // Type and direction first: they decide which of the other properties exist.
  if (shapeItem.sy !== undefined) {
    try {
      star.property('ADBE Vector Star Type').setValue(shapeItem.sy);
    } catch (e) {
      // the type stays AE's default
    }
  }
  if (shapeItem.d !== undefined) {
    try {
      star.property('ADBE Vector Shape Direction').setValue(shapeItem.d);
    } catch (e) {
      // the direction stays AE's default
    }
  }

  setShapeProp(star, 'ADBE Vector Star Points', shapeItem.pt, frameRate, logger);
  setShapeProp(star, 'ADBE Vector Star Position', shapeItem.p, frameRate, logger);
  setShapeProp(star, 'ADBE Vector Star Rotation', shapeItem.r, frameRate, logger);
  setShapeProp(star, 'ADBE Vector Star Outer Radius', shapeItem.or, frameRate, logger);
  setShapeProp(star, 'ADBE Vector Star Outer Roundess', shapeItem.os, frameRate, logger);

  // Inner radius and roundness exist only on a star (sy=1), not a polygon (sy=2).
  if (shapeItem.sy === 1) {
    setShapeProp(star, 'ADBE Vector Star Inner Radius', shapeItem.ir, frameRate, logger);
    setShapeProp(star, 'ADBE Vector Star Inner Roundess', shapeItem.is, frameRate, logger);
  }
}

function addShapeTrim(targetGroup: AeProperty, shapeItem: Lottie, index: number, frameRate: number, logger: ImportLogger | null): void {
  var trim = targetGroup.addProperty('ADBE Vector Filter - Trim');
  trim.name = shapeItem.nm || 'Trim Paths ' + index;
  if (logger) logger.log('    [Trim] ' + trim.name);

  setShapeProp(trim, 'ADBE Vector Trim Start', shapeItem.s, frameRate, logger);
  setShapeProp(trim, 'ADBE Vector Trim End', shapeItem.e, frameRate, logger);
  setShapeProp(trim, 'ADBE Vector Trim Offset', shapeItem.o, frameRate, logger);

  if (shapeItem.m !== undefined) {
    var mode = getChildProp(trim, 'ADBE Vector Trim Type', logger);
    if (mode) {
      try {
        mode.setValue(shapeItem.m);
      } catch (e) {
        if (logger) logger.log('      [!] Trim Type: ' + e.toString());
      }
    }
  }
}

// Primitive shape properties (rect, ellipse, polystar) take static values directly: applyProperty's dimension check makes AE throw
// "divide by zero" on them. Animated ones go through applyProperty for keys and easing.
export function setShapeProp(shapeGroup: AeProperty, matchName: string, lottieProp: Lottie, frameRate: number, logger: ImportLogger | null): void {
  if (!lottieProp) return;
  if (lottieProp.k === undefined && !isSeparatedProp(lottieProp)) return;
  var prop;
  try {
    prop = shapeGroup.property(matchName);
  } catch (e) {
    return;
  }
  if (!prop) {
    if (logger) logger.log('      [!] ' + matchName + ' not found');
    return;
  }

  if ((lottieProp.a === 1 && Array.isArray(lottieProp.k)) || isSeparatedProp(lottieProp)) {
    try {
      applyProperty(prop, lottieProp, frameRate, logger);
    } catch (e) {
      if (logger) logger.log('      [!] ' + matchName + ' (animated): ' + e.toString());
    }
  } else {
    var val = lottieProp.k;
    var setErr = null;
    try {
      prop.setValue(val);
    } catch (e) {
      setErr = e;
    }

    if (!setErr) {
      if (logger) logger.log('      ' + matchName + ': ' + fmtValue(val));
    } else {
      var fallbackErr = null;
      try {
        prop.setValueAtTime(0, val);
      } catch (e2) {
        fallbackErr = e2;
      }
      if (logger) {
        if (!fallbackErr) {
          logger.log('      ' + matchName + ': ' + fmtValue(val) + ' (via setValueAtTime)');
        } else {
          logger.log('      [!] ' + matchName + ': ' + setErr.toString());
        }
      }
    }
    if (typeof lottieProp.x === 'string') {
      try {
        setExpression(prop, lottieProp);
      } catch (e3) {
        if (logger) logger.log('      [Warn] Expression failed: ' + e3.toString());
      }
    }
  }
}

function addShapePath(targetGroup: AeProperty, shapeItem: Lottie, index: number, frameRate: number, logger: ImportLogger | null): void {
  var shapeProp = targetGroup.addProperty('ADBE Vector Shape - Group');
  shapeProp.name = shapeItem.nm || 'Path ' + index;
  var pathProp = shapeProp.property('ADBE Vector Shape');
  if (shapeItem.ks) {
    applyPathProperty(pathProp, shapeItem.ks, frameRate, logger);
  }
}

// A child property of a fill or stroke by match name, or null; a miss is logged with the match names that do exist.
function getChildProp(parentGroup: AeProperty, matchName: string, logger: ImportLogger | null): AeProperty {
  var p = null;
  try {
    p = parentGroup.property(matchName);
  } catch (e) {
    p = null;
  }
  if (!p && logger) {
    var available = [];
    try {
      for (var n = 1; n <= parentGroup.numProperties; n++) {
        available.push(parentGroup.property(n).matchName);
      }
    } catch (e2) {
      // the list is only for the log
    }
    logger.log("      [!] '" + matchName + "' NOT FOUND on " + (parentGroup.matchName || parentGroup.name) + '. Available: ' + available.join(' | '));
  }
  return p;
}

// A solid fill: c (colour RGBA), o (opacity), r (fill rule 1|2), bm (blend mode).
function addShapeFill(targetGroup: AeProperty, shapeItem: Lottie, frameRate: number, logger: ImportLogger | null): void {
  var fill = targetGroup.addProperty('ADBE Vector Graphic - Fill');
  fill.name = shapeItem.nm || 'Fill';
  if (logger) logger.log('    [Fill] ' + fill.name);

  var p;
  if (shapeItem.c) {
    p = getChildProp(fill, 'ADBE Vector Fill Color', logger);
    if (p) {
      if (shapeItem.c.a === 1) {
        applyProperty(p, shapeItem.c, frameRate, logger);
      } else {
        var v = shapeItem.c.k;
        if (Array.isArray(v)) {
          if (v.length === 3) v = [v[0], v[1], v[2], 1];
          p.setValue(v);
          if (logger) logger.log('      Color: [' + v.join(', ') + ']');
        }
      }
    }
  }

  if (shapeItem.o) {
    p = getChildProp(fill, 'ADBE Vector Fill Opacity', logger);
    if (p) applyProperty(p, shapeItem.o, frameRate, logger);
  }

  if (shapeItem.r !== undefined) {
    p = getChildProp(fill, 'ADBE Vector Fill Rule', logger);
    if (p) {
      try {
        p.setValue(shapeItem.r);
        if (logger) logger.log('      Fill Rule: ' + shapeItem.r);
      } catch (e) {
        if (logger) logger.log('      [!] Fill Rule failed: ' + e.toString());
      }
    }
  }

  applyShapeBlendMode(shapeItem.bm, logger);

  var compOrder = shapeItem.co !== undefined ? shapeItem.co : shapeItem.ct;
  if (compOrder !== undefined) {
    p = getChildProp(fill, 'ADBE Vector Composite Order', logger);
    if (p) {
      try {
        p.setValue(compOrder);
      } catch (e) {
        // the order stays AE's default
      }
    }
  }
}

// A solid stroke: c, o, w, lc, lj, ml, d (dashes), bm.
function addShapeStroke(targetGroup: AeProperty, shapeItem: Lottie, frameRate: number, logger: ImportLogger | null): void {
  var stroke = targetGroup.addProperty('ADBE Vector Graphic - Stroke');
  stroke.name = shapeItem.nm || 'Stroke';
  if (logger) logger.log('    [Stroke] ' + stroke.name);

  var p;
  if (shapeItem.c) {
    p = getChildProp(stroke, 'ADBE Vector Stroke Color', logger);
    if (p) {
      if (shapeItem.c.a === 1) {
        applyProperty(p, shapeItem.c, frameRate, logger);
      } else {
        var v = shapeItem.c.k;
        if (Array.isArray(v)) {
          if (v.length === 3) v = [v[0], v[1], v[2], 1];
          p.setValue(v);
          if (logger) logger.log('      Color: [' + v.join(', ') + ']');
        }
      }
    }
  }

  if (shapeItem.o) {
    p = getChildProp(stroke, 'ADBE Vector Stroke Opacity', logger);
    if (p) applyProperty(p, shapeItem.o, frameRate, logger);
  }

  if (shapeItem.w) {
    p = getChildProp(stroke, 'ADBE Vector Stroke Width', logger);
    if (p) applyProperty(p, shapeItem.w, frameRate, logger);
  }

  // Line cap: 1 butt, 2 round, 3 square.
  if (shapeItem.lc !== undefined) {
    p = getChildProp(stroke, 'ADBE Vector Stroke Line Cap', logger);
    if (p) {
      try {
        p.setValue(shapeItem.lc);
        if (logger) logger.log('      Line Cap: ' + shapeItem.lc);
      } catch (e) {
        // the cap stays AE's default
      }
    }
  }

  // Line join: 1 miter, 2 round, 3 bevel.
  if (shapeItem.lj !== undefined) {
    p = getChildProp(stroke, 'ADBE Vector Stroke Line Join', logger);
    if (p) {
      try {
        p.setValue(shapeItem.lj);
        if (logger) logger.log('      Line Join: ' + shapeItem.lj);
      } catch (e) {
        // the join stays AE's default
      }
    }
  }

  if (shapeItem.ml !== undefined) {
    p = getChildProp(stroke, 'ADBE Vector Stroke Miter Limit', logger);
    if (p) {
      try {
        p.setValue(shapeItem.ml);
        if (logger) logger.log('      Miter Limit: ' + shapeItem.ml);
      } catch (e) {
        // the limit stays AE's default
      }
    }
  }

  if (shapeItem.d && shapeItem.d.length > 0) {
    applyStrokeDashes(stroke, shapeItem.d, frameRate, logger);
    if (logger) logger.log('    [Warn] Stroke dashes are not rendered by Blitframe; it draws a solid line');
  }

  applyShapeBlendMode(shapeItem.bm, logger);

  var compOrder = shapeItem.co !== undefined ? shapeItem.co : shapeItem.ct;
  if (compOrder !== undefined) {
    p = getChildProp(stroke, 'ADBE Vector Composite Order', logger);
    if (p) {
      try {
        p.setValue(compOrder);
      } catch (e) {
        // the order stays AE's default
      }
    }
  }
}

function addShapeGradientFill(targetGroup: AeProperty, shapeItem: Lottie, frameRate: number, logger: ImportLogger | null): void {
  var grad = targetGroup.addProperty('ADBE Vector Graphic - G-Fill');
  grad.name = shapeItem.nm || 'Gradient Fill';
  if (logger) logger.log('    [GradFill] ' + grad.name);

  if (shapeItem.t !== undefined) {
    var tp = getChildProp(grad, 'ADBE Vector Grad Type', logger);
    if (tp) {
      try {
        tp.setValue(shapeItem.t);
      } catch (e) {
        if (logger) logger.log('      [!] Grad Type: ' + e.toString());
      }
    }
  }

  setShapeProp(grad, 'ADBE Vector Grad Start Pt', shapeItem.s, frameRate, logger);
  setShapeProp(grad, 'ADBE Vector Grad End Pt', shapeItem.e, frameRate, logger);
  setShapeProp(grad, 'ADBE Vector Grad HiLite Length', shapeItem.h, frameRate, logger);
  setShapeProp(grad, 'ADBE Vector Grad HiLite Angle', shapeItem.a, frameRate, logger);

  if (shapeItem.o) {
    var op = getChildProp(grad, 'ADBE Vector Fill Opacity', logger);
    if (op) applyProperty(op, shapeItem.o, frameRate, logger);
  }

  if (shapeItem.r !== undefined) {
    var fr = getChildProp(grad, 'ADBE Vector Fill Rule', logger);
    if (fr) {
      try {
        fr.setValue(shapeItem.r);
      } catch (e) {
        if (logger) logger.log('      [!] Fill Rule: ' + e.toString());
      }
    }
  }

  applyShapeBlendMode(shapeItem.bm, logger);
  logGradientStops(shapeItem.g, logger);
}

function addShapeGradientStrokeAsSolid(targetGroup: AeProperty, shapeItem: Lottie, frameRate: number, logger: ImportLogger | null): void {
  var stops = safeGradientStops(shapeItem.g, logger);
  var color = stops.length ? [stops[0].r, stops[0].g, stops[0].b, 1] : [0, 0, 0, 1];
  if (logger) {
    logger.log(
      "    [GradStroke] '" +
        (shapeItem.nm || 'Gradient Stroke') +
        "' flattened to solid stroke rgb(" +
        color[0] +
        ', ' +
        color[1] +
        ', ' +
        color[2] +
        ')',
    );
  }
  addShapeStroke(
    targetGroup,
    {
      ty: 'st',
      nm: shapeItem.nm,
      c: { a: 0, k: color },
      o: shapeItem.o,
      w: shapeItem.w,
      lc: shapeItem.lc,
      lj: shapeItem.lj,
      ml: shapeItem.ml,
      d: shapeItem.d,
      bm: shapeItem.bm,
      co: shapeItem.co,
      ct: shapeItem.ct,
    },
    frameRate,
    logger,
  );
}

interface GradientStop {
  pos: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

interface Knot {
  pos: number;
  value: number[];
}

export function parseGradientStops(g: Lottie): GradientStop[] {
  if (!g || !g.k) {
    return [];
  }
  var count = g.p;
  var arr = g.k.k;
  if (g.k.a === 1 && arr && arr.length && arr[0].s) {
    arr = arr[0].s;
  }
  if (
    typeof count !== 'number' ||
    count < 1 ||
    count % 1 !== 0 ||
    !Array.isArray(arr) ||
    arr.length < count * 4 ||
    (arr.length - count * 4) % 2 !== 0
  ) {
    throw new Error('Invalid gradient stop count or data length');
  }
  for (var v = 0; v < arr.length; v++) {
    if (typeof arr[v] !== 'number' || !isFinite(arr[v])) {
      throw new Error('Invalid gradient: stops must be finite numbers');
    }
  }

  // Colour and opacity are independent piecewise-linear functions: merge their knot positions and sample both, keeping coincident hard
  // edges.
  var colors: Knot[] = [],
    opacity: Knot[] = [],
    positions: number[] = [];
  for (var i = 0; i < count; i++) {
    var b = i * 4;
    if (i > 0 && arr[b] < arr[b - 4]) {
      throw new Error('Invalid gradient: color positions must be sorted');
    }
    colors.push({ pos: arr[b], value: [arr[b + 1], arr[b + 2], arr[b + 3]] });
    positions.push(arr[b]);
  }
  var opStart = count * 4;
  for (var j = opStart; j < arr.length; j += 2) {
    if (j > opStart && arr[j] < arr[j - 2]) {
      throw new Error('Invalid gradient: opacity positions must be sorted');
    }
    opacity.push({ pos: arr[j], value: [arr[j + 1]] });
    positions.push(arr[j]);
  }
  positions.sort(function (a, c) {
    return a - c;
  });

  function duplicateCount(track: Knot[], position: number): number {
    var n = 0;
    for (var t = 0; t < track.length; t++) {
      if (track[t].pos === position) {
        n++;
      }
    }
    return n;
  }
  function sample(track: Knot[], position: number, occurrence: number): number[] {
    if (!track.length) {
      return [1];
    }
    var first = -1,
      last = -1,
      right = track.length;
    for (var t = 0; t < track.length; t++) {
      if (track[t].pos === position) {
        if (first < 0) {
          first = t;
        }
        last = t;
      } else if (track[t].pos > position) {
        right = t;
        break;
      }
    }
    if (first >= 0) {
      return track[Math.min(first + occurrence, last)].value;
    }
    if (right === 0) {
      return track[0].value;
    }
    if (right === track.length) {
      return track[track.length - 1].value;
    }
    var left = track[right - 1],
      next = track[right];
    var fraction = (position - left.pos) / (next.pos - left.pos);
    var value = [];
    for (var channel = 0; channel < left.value.length; channel++) {
      value.push(left.value[channel] + (next.value[channel] - left.value[channel]) * fraction);
    }
    return value;
  }
  var stops: GradientStop[] = [];
  for (var p = 0; p < positions.length; p++) {
    var position = positions[p];
    if (p > 0 && position === positions[p - 1]) {
      continue;
    }
    var copies = Math.max(duplicateCount(colors, position), duplicateCount(opacity, position));
    for (var n = 0; n < copies; n++) {
      var color = sample(colors, position, n);
      var alpha = sample(opacity, position, n)[0];
      stops.push({ pos: position, r: color[0], g: color[1], b: color[2], a: alpha });
    }
  }
  return stops;
}

function safeGradientStops(g: Lottie, logger: ImportLogger | null): GradientStop[] {
  try {
    return parseGradientStops(g);
  } catch (e) {
    if (logger) logger.log('      [!] gradient stops unreadable: ' + e.toString());
    return [];
  }
}

function logGradientStops(g: Lottie, logger: ImportLogger | null): void {
  if (!logger) return;
  var stops = safeGradientStops(g, logger);
  if (stops.length === 0) {
    logger.log('      [!] gradient ramp has no parseable stops');
    return;
  }
  logger.log('      ramp not scriptable (ADBE Vector Grad Colors is CUSTOM_VALUE); ' + stops.length + ' stop(s):');
  for (var i = 0; i < stops.length; i++) {
    var s = stops[i];
    logger.log('        ' + s.pos + ' -> rgb(' + s.r + ', ' + s.g + ', ' + s.b + ') a=' + s.a);
  }
}

export function applyStrokeDashes(strokeProp: AeProperty, dashData: Lottie[], frameRate: number, logger: ImportLogger | null): void {
  var dashesGroup = strokeProp.property('ADBE Vector Stroke Dashes');
  if (!dashesGroup) return;

  var MAX_DASH_PAIRS = 3;
  var counts: Record<string, number> = { d: 0, g: 0 };

  for (var i = 0; i < dashData.length; i++) {
    var entry = dashData[i];
    var matchName = null;

    if (entry.n === 'o') {
      matchName = 'ADBE Vector Stroke Offset';
    } else if (entry.n === 'd' || entry.n === 'g') {
      counts[entry.n]++;
      if (counts[entry.n] > MAX_DASH_PAIRS) {
        if (logger) logger.log("    [Warn] Stroke '" + entry.n + "' slot " + counts[entry.n] + " exceeds AE's " + MAX_DASH_PAIRS + ' pairs, skipped');
        continue;
      }
      matchName = (entry.n === 'd' ? 'ADBE Vector Stroke Dash ' : 'ADBE Vector Stroke Gap ') + counts[entry.n];
    }

    if (!matchName) continue;
    try {
      var dashProp = dashesGroup.addProperty(matchName);
      if (entry.v) applyProperty(dashProp, entry.v, frameRate, logger);
    } catch (e) {
      if (logger) logger.log("    [Warn] Stroke dash '" + entry.n + "' (" + matchName + ') failed: ' + e.toString());
    }
  }
}

// Lottie nests a group's transform (tr) in its `it` array as the last item; AE keeps it as a sibling "ADBE Vector Transform Group" of
// the contents, reached from the contents through propertyGroup(1).
export function addShapeTransform(targetGroup: AeProperty, shapeItem: Lottie, frameRate: number, logger: ImportLogger | null): void {
  var container = targetGroup.propertyGroup(1);
  if (!container || container.matchName !== 'ADBE Vector Group') {
    if (logger) logger.log('    [Warn] Shape transform without a parent group skipped');
    return;
  }
  var transformGroup = container.property('ADBE Vector Transform Group');
  if (transformGroup) {
    applyTransform(transformGroup, shapeItem, frameRate, logger);
  }
}
