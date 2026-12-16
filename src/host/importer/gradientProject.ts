import type { AeProperty, ImportLogger, Lottie } from './types';
import { checkGradient, gradientEase, type GradientKey } from './gradientProfile';
import { newProjectItems, projectItemIds, removeProjectItems } from './gradients';
import { addShapeTransform, applyStrokeDashes, buildShapes, parseGradientStops, setShapeProp } from './shapes';
import { validFrameRate } from './utils';

// Native gradients. After Effects gives scripts no way to set gradient stops, so a shape layer with gradients is built as an AEPX
// project from an isolated seed (templates/gradient-seed-26.3.json), imported, filled in through the normal API, and copied into the
// composition. The seed never comes from saving or rewriting the user's open project.

export interface GradientSeed {
  prefix: string;
  suffix: string;
  contentsPrefix: string;
  contentsSuffix: string;
  groupPrefix: string;
  groupSuffix: string;
  fill: string;
  stroke: string;
  animation?: { ticksPerSecond: number; record: string; header: string; settings: string };
}

export interface GradientLayerSource {
  shapes: Lottie[];
  st: number;
}

export interface GradientSeedLayers {
  comp: CompItem;
  layers: AVLayer[];
  items: _ItemClasses[];
}

var intermediateCounter = 0;
const FIRST_SEED_LAYER_ID = 4096;
const AFTER_LAYERS = '<DLay>';

function gradientXmlEscape(value: unknown): string {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

interface FoldedStop {
  stop: number[];
  mid: number;
}

// The exporter (ProjectParser.jsx getGradientData) writes a stop between every two of AE's stops, at the AE midpoint, with the two
// neighbours' average value: 4 AE stops become 7 Lottie stops. Those in-between stops are folded back into midpoints here, so AE gets
// its 4 stops again and exports 7 again.
function gradientStopsWithMidpoints(stops: number[][]): FoldedStop[] {
  var tol = 0.0015;
  var plain = [];
  for (var s = 0; s < stops.length; s++) {
    plain.push({ stop: stops[s], mid: 0.5 });
  }
  if (stops.length < 3 || stops.length % 2 === 0) {
    return plain;
  }
  for (var k = 1; k < stops.length; k += 2) {
    var before = stops[k - 1],
      at = stops[k],
      after = stops[k + 1];
    if (!(at[0] >= before[0] - tol && at[0] <= after[0] + tol)) {
      return plain;
    }
    for (var j = 1; j < at.length; j++) {
      if (Math.abs(at[j] - (before[j] + after[j]) / 2) > tol) {
        return plain;
      }
    }
  }
  var folded = [];
  for (var e = 0; e < stops.length; e += 2) {
    var mid = 0.5;
    if (e + 2 < stops.length) {
      var span = stops[e + 2][0] - stops[e][0];
      mid = span > 0 ? (stops[e + 1][0] - stops[e][0]) / span : 0.5;
      mid = Math.max(0, Math.min(1, mid));
    }
    folded.push({ stop: stops[e], mid: mid });
  }
  return folded;
}

function gradientMapXml(g: Lottie): string {
  parseGradientStops(g);
  if (g.k.a === 1) {
    throw new Error('Animated gradient colors require an animated native seed');
  }
  var values = g.k.k;
  function pair(key: string, value: string): string {
    return '<prop.pair><key>' + key + '</key>' + value + '</prop.pair>';
  }
  function list(value: string): string {
    return '<prop.list>' + value + '</prop.list>';
  }
  function stop(index: number, kind: string, numbers: number[]): string {
    var floats = '<array><array.type><float/></array.type>';
    for (var i = 0; i < numbers.length; i++) {
      floats += '<float>' + numbers[i] + '</float>';
    }
    return pair('Stop-' + index, list(pair('Stops ' + kind, floats + '</array>')));
  }
  function track(kind: string, stops: string, count: number): string {
    return pair(kind + ' Stops', list(pair('Stops List', list(stops)) + pair('Stops Size', '<int type="unsigned" size="32">' + count + '</int>')));
  }
  var colorRaw: number[][] = [],
    alphaRaw: number[][] = [];
  var alphaTotal = (values.length - g.p * 4) / 2;
  var c, a;
  for (c = 0; c < g.p; c++) {
    colorRaw.push(values.slice(c * 4, c * 4 + 4));
  }
  for (a = 0; a < alphaTotal; a++) {
    alphaRaw.push(values.slice(g.p * 4 + a * 2, g.p * 4 + a * 2 + 2));
  }
  var colorStops = gradientStopsWithMidpoints(colorRaw);
  var alphaStops = gradientStopsWithMidpoints(alphaRaw);
  var colors = '',
    alpha = '',
    alphaCount = alphaStops.length;
  for (c = 0; c < colorStops.length; c++) {
    var cs = colorStops[c];
    colors += stop(c, 'Color', [cs.stop[0], cs.mid, cs.stop[1], cs.stop[2], cs.stop[3], 1]);
  }
  for (a = 0; a < alphaStops.length; a++) {
    alpha += stop(a, 'Alpha', [alphaStops[a].stop[0], alphaStops[a].mid, alphaStops[a].stop[1]]);
  }
  if (alphaCount === 0) {
    alpha = stop(0, 'Alpha', [0, 0.5, 1]) + stop(1, 'Alpha', [1, 0.5, 1]);
    alphaCount = 2;
  }
  var colorCount = colorStops.length;
  // The same form After Effects writes (the seed's own map): an XML declaration, then the map. Without the declaration AE drops the
  // stops and keeps its default black-to-white ramp.
  return (
    "<?xml version='1.0'?>\n<prop.map version='4'>" +
    list(
      pair('Gradient Color Data', list(track('Alpha', alpha, alphaCount) + track('Color', colors, colorCount))) +
        pair('Gradient Colors', '<string>1.0</string>'),
    ) +
    '</prop.map>\n'
  );
}

function gradientSeedName(path: string): string {
  return '__VG_SEED_' + path;
}

function gradientHex32(value: number): string {
  if (value < 0) {
    value += 4294967296;
  }
  var hex = Math.floor(value).toString(16);
  return ('00000000' + hex).slice(-8);
}

// ES3 has no DataView. The AEPX key duration is a big-endian IEEE754 double; durations here are finite, nonnegative, and bounded by the
// signed tick range.
function gradientDurationHex(value: number): string {
  if (value === 0) {
    return '0000000000000000';
  }
  if (!isFinite(value) || value < 0) {
    throw new Error('Invalid native gradient duration');
  }
  var exponent = Math.floor(Math.log(value) / Math.LN2);
  var power = Math.pow(2, exponent);
  if (value < power) {
    exponent--;
    power /= 2;
  } else if (value >= power * 2) {
    exponent++;
    power *= 2;
  }
  var mantissa = Math.round((value / power - 1) * 4503599627370496);
  var high = (exponent + 1023) * 1048576 + Math.floor(mantissa / 4294967296);
  return gradientHex32(high) + gradientHex32(mantissa % 4294967296);
}

function animatedGradientRecord(g: Lottie, template: GradientSeed, frameRate: number, startFrame: number): string {
  var keys: GradientKey[] = checkGradient(g);
  var seed = template.animation;
  if (!seed || seed.ticksPerSecond !== 30720 || seed.record.length !== 128) {
    throw new Error('Unsupported native gradient animation seed');
  }
  var ticks: number[] = [],
    maps = '',
    records = '';
  for (var i = 0; i < keys.length; i++) {
    var tick = Math.round(((keys[i].t - startFrame) / frameRate) * seed.ticksPerSecond);
    if (tick < -2147483648 || tick > 2147483647 || (i && tick <= ticks[i - 1])) {
      throw new Error("Gradient key times exceed AE's native precision or range");
    }
    ticks.push(tick);
    maps += '<string>' + gradientXmlEscape(gradientMapXml({ p: g.p, k: { k: keys[i].s } })) + '</string>';
  }
  for (var k = 0; k < keys.length; k++) {
    var duration = k + 1 < keys.length ? (ticks[k + 1] - ticks[k]) / seed.ticksPerSecond : 0;
    records += gradientHex32(ticks[k]) + seed.record.slice(8, 32) + gradientDurationHex(duration) + seed.record.slice(48, 112) + '0000000000000000';
  }
  var header = seed.header.slice(0, 16) + gradientHex32(keys.length) + seed.header.slice(24);
  return (
    '<GCst><tdbs><tdsb bdata="00000001"/><tdsn><string>-_0_/-</string></tdsn>' +
    '<tdb4 bdata="' +
    seed.settings +
    '"/><list><lhd3 bdata="' +
    header +
    '"/>' +
    '<ldat bdata="' +
    records +
    '"/></list></tdbs><GCky>' +
    maps +
    '</GCky></GCst>'
  );
}

function buildGradientContents(shapes: Lottie[], template: GradientSeed, frameRate: number, startFrame: number): string {
  frameRate = validFrameRate(frameRate, 30);
  startFrame = startFrame || 0;
  function paint(item: Lottie, path: string): string {
    var seed = item.ty === 'gf' ? template.fill : template.stroke;
    seed = seed.replace(/<tdsn>\s*<string>[\s\S]*?<\/string>\s*<\/tdsn>/, '<tdsn><string>' + gradientSeedName(path) + '</string></tdsn>');
    if (item.g && item.g.k && item.g.k.a === 1) {
      return seed.replace(/<GCst>[\s\S]*?<\/GCst>/, animatedGradientRecord(item.g, template, frameRate, startFrame));
    }
    var colorXml = gradientXmlEscape(gradientMapXml(item.g));
    return seed.replace(/<GCky>\s*<string>[\s\S]*?<\/string>\s*<\/GCky>/, '<GCky><string>' + colorXml + '</string></GCky>');
  }
  function contents(items: Lottie[], parentPath: string): string {
    var body = '';
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var path = parentPath + '_' + i;
      if (item.ty === 'gr') {
        body += template.groupPrefix.replace('@@NAME@@', gradientSeedName(path)) + contents(item.it || [], path) + template.groupSuffix;
      } else if (item.ty === 'gf' || item.ty === 'gs') {
        body += paint(item, path);
      }
    }
    return template.contentsPrefix + body + template.contentsSuffix;
  }
  return contents(shapes, 'root');
}

function buildGradientLayer(contents: string, template: GradientSeed, index: number): string {
  var head = template.prefix.slice(template.prefix.lastIndexOf('<Layr>'));
  head = head.replace(/<ldta bdata="[0-9a-f]{8}/, '<ldta bdata="' + gradientHex32(FIRST_SEED_LAYER_ID + index));
  head = head.replace(/<string>[^<]*<\/string>/, '<string>' + gradientSeedName('layer_' + index) + '</string>');
  return head + contents + template.suffix.slice(0, template.suffix.indexOf(AFTER_LAYERS));
}

function configureGradientKeys(property: AeProperty, g: Lottie): void {
  if (g.k.a !== 1) {
    return;
  }
  var keys = checkGradient(g);
  if (property.numKeys !== keys.length) {
    throw new Error('Native gradient key count does not match the source');
  }
  for (var i = 0; i < keys.length; i++) {
    var easing = gradientEase(keys, i);
    var outgoing = easing.outgoing;
    var incoming = easing.incoming;
    var linearIn = incoming.x === incoming.y;
    var linearOut = outgoing.x === outgoing.y;
    var outType = KeyframeInterpolationType.BEZIER;
    if (easing.hold) {
      outType = KeyframeInterpolationType.HOLD;
    } else if (linearOut) {
      outType = KeyframeInterpolationType.LINEAR;
    }
    property.setInterpolationTypeAtKey(i + 1, linearIn ? KeyframeInterpolationType.LINEAR : KeyframeInterpolationType.BEZIER, outType);
    if (!linearIn || !linearOut) {
      var inInfluence = Math.max(0.1, (1 - incoming.x) * 100);
      var outInfluence = Math.max(0.1, outgoing.x * 100);
      property.setTemporalEaseAtKey(
        i + 1,
        [new KeyframeEase(linearIn ? 1 : (1 - incoming.y) / (1 - incoming.x), inInfluence)],
        [new KeyframeEase(linearOut ? 1 : outgoing.y / outgoing.x, outInfluence)],
      );
    }
  }
}

function configureSeedGradient(gradient: AeProperty, item: Lottie, frameRate: number, logger: ImportLogger | null): void {
  var stroke = item.ty === 'gs';
  gradient.property('ADBE Vector Grad Type').setValue(item.t || 1);
  // A seed can carry gradient rotation and scale; the Lottie endpoints and highlight fields describe the gradient fully in its group.
  gradient.property('ADBE Vector Grad Rotation').setValue(0);
  gradient.property('ADBE Vector Grad Scale').setValue([100, 100]);
  setShapeProp(gradient, 'ADBE Vector Grad Start Pt', item.s, frameRate, logger);
  setShapeProp(gradient, 'ADBE Vector Grad End Pt', item.e, frameRate, logger);
  if (item.t === 2) {
    setShapeProp(gradient, 'ADBE Vector Grad HiLite Length', item.h || { k: 0 }, frameRate, logger);
    setShapeProp(gradient, 'ADBE Vector Grad HiLite Angle', item.a || { k: 0 }, frameRate, logger);
  }
  setShapeProp(gradient, stroke ? 'ADBE Vector Stroke Opacity' : 'ADBE Vector Fill Opacity', item.o || { k: 100 }, frameRate, logger);
  if (stroke) {
    setShapeProp(gradient, 'ADBE Vector Stroke Width', item.w || { k: 1 }, frameRate, logger);
    gradient.property('ADBE Vector Stroke Line Cap').setValue(item.lc || 1);
    gradient.property('ADBE Vector Stroke Line Join').setValue(item.lj || 1);
    gradient.property('ADBE Vector Stroke Miter Limit').setValue(item.ml === undefined ? 4 : item.ml);
    if (item.d && item.d.length) {
      applyStrokeDashes(gradient, item.d, frameRate, logger);
    }
  } else {
    gradient.property('ADBE Vector Fill Rule').setValue(item.r || 1);
  }
  var composite = item.co === undefined ? item.ct : item.co;
  if (composite !== undefined) {
    gradient.property('ADBE Vector Composite Order').setValue(composite);
  }
  configureGradientKeys(gradient.property('ADBE Vector Grad Colors'), item.g);
}

function populateGradientShapes(target: AeProperty, items: Lottie[], frameRate: number, logger: ImportLogger | null, parentPath: string): void {
  var order = 0;
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    var path = parentPath + '_' + i;
    if (item.ty === 'tr') {
      addShapeTransform(target, item, frameRate, logger);
      continue;
    }
    order++;
    if (item.ty === 'gr' || item.ty === 'gf' || item.ty === 'gs') {
      var seeded = target.property(gradientSeedName(path));
      if (!seeded) {
        throw new Error('Missing native gradient scaffold at ' + path);
      }
      seeded.moveTo(order);
      seeded = target.property(order);
      if (item.ty === 'gr') {
        populateGradientShapes(seeded.property('ADBE Vectors Group'), item.it || [], frameRate, logger, path);
      } else {
        configureSeedGradient(seeded, item, frameRate, logger);
      }
      target.property(order).name = item.nm || item.ty + ' ' + (i + 1);
      if (item.hd === true) {
        target.property(order).enabled = false;
      }
    } else {
      var before = target.numProperties;
      buildShapes(target, [item], frameRate, logger);
      if (target.numProperties === before) {
        order--;
        continue;
      }
      if (target.numProperties !== before + 1) {
        throw new Error('Unsupported shape operation ' + item.ty + ' at ' + path);
      }
      target.property(target.numProperties).moveTo(order);
    }
  }
}

export function gradientLayerContents(source: GradientLayerSource, template: GradientSeed, frameRate: number): string {
  return buildGradientContents(source.shapes || [], template, frameRate, source.st || 0);
}

export function importGradientSeedLayers(contents: string[], template: GradientSeed): GradientSeedLayers {
  var file = new File(Folder.temp.fsName + '/blitframe-gradient-' + new Date().getTime() + '-' + ++intermediateCounter + '.aepx');
  file.encoding = 'UTF-8';
  if (!file.open('w')) {
    throw new Error('Cannot create native gradient intermediate');
  }
  file.write(template.prefix.slice(0, template.prefix.lastIndexOf('<Layr>')));
  for (var c = 0; c < contents.length; c++) {
    file.write(buildGradientLayer(contents[c], template, c));
  }
  file.write(template.suffix.slice(template.suffix.indexOf(AFTER_LAYERS)));
  file.close();
  var before = projectItemIds();
  var items: _ItemClasses[] = [];
  var success = false;
  try {
    app.endUndoGroup();
    try {
      app.project.importFile(new ImportOptions(file));
    } finally {
      app.beginUndoGroup('Import Blitframe project');
    }
    items = newProjectItems(before);
    var comps: CompItem[] = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i] instanceof CompItem) {
        comps.push(items[i] as CompItem);
      }
    }
    if (comps.length !== 1 || comps[0].numLayers !== contents.length) {
      throw new Error('Native gradient seed must contain one comp and ' + contents.length + ' shape layer(s)');
    }
    var layers: AVLayer[] = [];
    for (var n = 0; n < contents.length; n++) {
      var layer = comps[0].layer(n + 1) as AVLayer;
      if (layer.name !== gradientSeedName('layer_' + n)) {
        throw new Error('Native gradient seed layers are out of order');
      }
      layers.push(layer);
    }
    success = true;
    return { comp: comps[0], layers: layers, items: items };
  } finally {
    if (!success) {
      removeProjectItems(newProjectItems(before));
    }
    if (file.exists) {
      file.remove();
    }
  }
}

export function removeGradientSeedLayers(seeds: GradientSeedLayers): void {
  removeProjectItems(seeds.items);
}

export function copyGradientLayer(
  comp: CompItem,
  source: GradientLayerSource,
  seeds: GradientSeedLayers,
  index: number,
  frameRate: number,
  logger: ImportLogger | null,
): Layer {
  var seedComp = seeds.comp;
  var seedLayer = seeds.layers[index];
  var resultId: number | null = null;
  seedComp.width = comp.width;
  seedComp.height = comp.height;
  seedComp.frameRate = frameRate;
  seedComp.duration = comp.duration;
  seedLayer.startTime = (source.st || 0) / frameRate;
  populateGradientShapes(seedLayer.property('ADBE Root Vectors Group'), source.shapes || [], frameRate, logger, 'root');
  seedLayer.transform.anchorPoint.setValue([0, 0]);
  seedLayer.transform.position.setValue([0, 0]);
  seedLayer.outPoint = comp.duration;
  var layerIds: { [key: number]: boolean } = {};
  for (var j = 1; j <= comp.numLayers; j++) {
    layerIds[comp.layer(j).id] = true;
  }
  seedLayer.copyToComp(comp);
  for (var k = 1; k <= comp.numLayers; k++) {
    if (!layerIds[comp.layer(k).id]) {
      if (resultId !== null) {
        throw new Error('Native gradient copy created multiple layers');
      }
      resultId = comp.layer(k).id;
    }
  }
  for (var n = 1; n <= comp.numLayers; n++) {
    if (resultId !== null && comp.layer(n).id === resultId) {
      return comp.layer(n);
    }
  }
  throw new Error('Native gradient layer was not copied');
}
