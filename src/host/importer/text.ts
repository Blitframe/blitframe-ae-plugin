import type { AeLayer, AeProperty, ImportLogger, Lottie } from './types';
import { applyProperty } from './properties';
import {
  easeScalar,
  isLinearEaseLottie,
  keyIndexAtTime,
  mapJustification,
  normalizeValueDimensions,
  temporalEaseCount,
  validFrameRate,
  wrapLottieExpression,
} from './utils';

interface FontIndex {
  names: Record<string, string>;
  families: Record<string, { name: string; style: string }[]>;
  first: string | null;
}

var fontIndex: FontIndex | false | null = null;
var fontList: Record<string, Lottie> = {};

function fontKey(value: unknown): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function resetFontResolver(list: Lottie[] | null): void {
  fontIndex = null;
  fontList = {};
  for (var i = 0; list && i < list.length; i++) {
    if (list[i] && list[i].fName) {
      fontList['f:' + list[i].fName] = list[i];
    }
  }
}

const DEFAULT_FONTS = ['ArialMT', 'Arial', 'SegoeUI', 'Helvetica', 'Tahoma', 'Verdana'];
const REGULAR_STYLES = ['regular', 'normal', 'book', 'roman', 'medium'];

// app.fonts arrived in After Effects 24.0.
function buildFontIndex(): FontIndex | null {
  if (!app.fonts || !app.fonts.allFonts) {
    return null;
  }
  var index: FontIndex = { names: {}, families: {}, first: null };
  var families = app.fonts.allFonts;
  for (var i = 0; i < families.length; i++) {
    for (var j = 0; j < families[i].length; j++) {
      var font = families[i][j];
      var postScriptName = font.postScriptName;
      if (!postScriptName) {
        continue;
      }
      if (index.first === null) {
        index.first = postScriptName;
      }
      var familyKey = fontKey(font.familyName);
      var keys = ['p:' + fontKey(postScriptName), 's:' + familyKey + fontKey(font.styleName)];
      for (var k = 0; k < keys.length; k++) {
        if (index.names[keys[k]] === undefined) {
          index.names[keys[k]] = postScriptName;
        }
      }
      var psFamilyKey = 'f:' + fontKey(String(postScriptName).split('-')[0]);
      var familyKeys = ['f:' + familyKey, psFamilyKey];
      for (var f = 0; f < familyKeys.length; f++) {
        if (!index.families[familyKeys[f]]) {
          index.families[familyKeys[f]] = [];
        }
        index.families[familyKeys[f]].push({ name: postScriptName, style: fontKey(font.styleName) });
      }
    }
  }
  return index;
}

function pickFamilyFont(faces: { name: string; style: string }[]): string {
  for (var r = 0; r < REGULAR_STYLES.length; r++) {
    for (var i = 0; i < faces.length; i++) {
      if (faces[i].style === REGULAR_STYLES[r]) {
        return faces[i].name;
      }
    }
  }
  return faces[0].name;
}

function defaultFontName(index: FontIndex): string | null {
  for (var i = 0; i < DEFAULT_FONTS.length; i++) {
    var found = index.names['p:' + fontKey(DEFAULT_FONTS[i])];
    if (found !== undefined) {
      return found;
    }
  }
  return index.first;
}

// The installed font a data.json font name stands for: exact, the same family, or a default, with which one it was.
function resolveFontName(name: string): { font: string; match: 'exact' | 'family' | 'default' | 'unchecked' } | null {
  if (fontIndex === null) {
    fontIndex = buildFontIndex() || false;
  }
  if (fontIndex === false) {
    return { font: name, match: 'unchecked' };
  }
  var entry = fontList['f:' + name];
  var candidates = [fontKey(name)];
  if (entry) {
    candidates.push(fontKey(entry.fFamily) + fontKey(entry.fStyle));
  }
  for (var i = 0; i < candidates.length; i++) {
    var exact = fontIndex.names['p:' + candidates[i]];
    if (exact === undefined) {
      exact = fontIndex.names['s:' + candidates[i]];
    }
    if (exact !== undefined) {
      return { font: exact, match: 'exact' };
    }
  }
  var familyCandidates = [];
  if (entry && entry.fFamily) {
    familyCandidates.push(fontKey(entry.fFamily));
  }
  var dash = String(name).lastIndexOf('-');
  familyCandidates.push(fontKey(dash > 0 ? String(name).substring(0, dash) : name));
  for (var c = 0; c < familyCandidates.length; c++) {
    var faces = fontIndex.families['f:' + familyCandidates[c]];
    if (faces && faces.length) {
      return { font: pickFamilyFont(faces), match: 'family' };
    }
  }
  var fallback = defaultFontName(fontIndex);
  return fallback ? { font: fallback, match: 'default' } : null;
}

// The first strong character decides: Hebrew or Arabic is right-to-left, Latin and other left-to-right scripts are not.
function isRightToLeftParagraph(text: unknown): boolean {
  var s = String(text || '');
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if ((c >= 0x0590 && c <= 0x08ff) || (c >= 0xfb1d && c <= 0xfdff) || (c >= 0xfe70 && c <= 0xfeff)) {
      return true;
    }
    if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x00c0 && c < 0x0590) || (c >= 0x0900 && c < 0xfb1d)) {
      return false;
    }
  }
  return false;
}

export function addTextLayer(comp: CompItem, layerData: Lottie, logger: ImportLogger | null): TextLayer {
  if (logger) logger.log('  [Text] Processing layer: ' + (layerData.nm || 'Unnamed'));

  var textDocData = null;
  if (layerData.t && layerData.t.d) {
    var td = layerData.t.d;
    if (td.k && Array.isArray(td.k) && td.k.length > 0) {
      var firstKf = td.k[0];
      if (firstKf.s) {
        textDocData = firstKf.s;
      } else if (logger) {
        logger.log("    [Error] Text keyframe 's' property missing.");
      }
    } else if (logger) {
      logger.log("    [Error] Text properties 'k' array missing or empty.");
    }
  } else if (logger) {
    logger.log("    [Error] Text data 't.d' missing.");
  }

  if (!textDocData) {
    if (logger) logger.log('    [Error] Parsing failed. Creating fallback text layer.');
    return comp.layers.addText('Text Error');
  }

  var textString = textDocData.t || 'Text';
  if (logger) logger.log('    Content: "' + textString + '"');

  var aeLayer;
  if (textDocData.sz && textDocData.sz.length === 2) {
    aeLayer = comp.layers.addBoxText(textDocData.sz, textString);
    if (logger) logger.log('    Box Text: ' + textDocData.sz[0] + ' x ' + textDocData.sz[1]);
  } else {
    aeLayer = comp.layers.addText(textString);
  }

  var textProp = aeLayer.property('Source Text') as AeProperty;
  var textDocument = textProp.value;

  textDocument.text = textString;

  if (textDocData.f) {
    var resolvedFont = resolveFontName(textDocData.f);
    if (resolvedFont) {
      textDocument.font = resolvedFont.font;
      if (logger) {
        if (resolvedFont.match === 'exact' || resolvedFont.match === 'unchecked') {
          logger.log('    Font: ' + textDocData.f + ' -> ' + resolvedFont.font);
        } else {
          logger.log(
            "    [Warn] Font '" +
              textDocData.f +
              "' is not installed; using " +
              (resolvedFont.match === 'family' ? 'same family ' : 'default ') +
              resolvedFont.font,
          );
        }
      }
    } else if (logger) {
      logger.log("    [Warn] Font '" + textDocData.f + "' is not installed and no system font is available");
    }
  }

  if (textDocData.s) {
    textDocument.fontSize = textDocData.s;
    if (logger) logger.log('    Size: ' + textDocData.s);
  }

  var rightToLeft = textDocData.dir !== undefined ? textDocData.dir === 1 : isRightToLeftParagraph(textString);

  if (textDocData.j !== undefined) {
    var j = textDocData.j;
    if (rightToLeft) {
      if (j === 0) {
        j = 1;
      } else if (j === 1) {
        j = 0;
      } else if (j === 3) {
        j = 4;
      } else if (j === 4) {
        j = 3;
      }
    }
    textDocument.justification = mapJustification(j);
  }

  if (typeof ParagraphDirection !== 'undefined') {
    try {
      textDocument.direction = rightToLeft ? ParagraphDirection.DIRECTION_RIGHT_TO_LEFT : ParagraphDirection.DIRECTION_LEFT_TO_RIGHT;
      if (logger && rightToLeft) logger.log('    Direction: right-to-left');
    } catch (e) {
      if (logger) logger.log('    [Warn] Could not set paragraph direction: ' + e.toString());
    }
  }

  textDocument.tracking = textDocData.tr || 0;

  if (textDocData.lh) {
    textDocument.leading = textDocData.lh;
    textDocument.autoLeading = false;
  }

  textDocument.baselineShift = textDocData.ls || 0;

  if (textDocData.ca !== undefined && typeof FontCapsOption !== 'undefined') {
    try {
      var caps = FontCapsOption.FONT_NORMAL_CAPS;
      if (textDocData.ca === 1) {
        caps = FontCapsOption.FONT_ALL_CAPS;
      } else if (textDocData.ca === 2) {
        caps = FontCapsOption.FONT_SMALL_CAPS;
      }
      textDocument.fontCapsOption = caps;
    } catch (e) {
      if (logger) logger.log('    [Warn] Could not set caps option: ' + e.toString());
    }
  }

  if (textDocData.fc) {
    textDocument.applyFill = true;
    textDocument.fillColor = textDocData.fc;
  } else {
    textDocument.applyFill = false;
  }

  if (textDocData.sc) {
    textDocument.applyStroke = true;
    textDocument.strokeColor = textDocData.sc;
    if (textDocData.sw !== undefined) textDocument.strokeWidth = Math.max(textDocData.sw, 0.01);
    textDocument.strokeOverFill = textDocData.of === true;
  } else {
    textDocument.applyStroke = false;
  }

  if (textDocData.sz && textDocData.ps && textDocData.ps.length === 2) {
    try {
      textDocument.boxTextPos = textDocData.ps;
    } catch (e) {
      if (logger) logger.log('    [Warn] Could not set box position: ' + e.toString());
    }
  }

  textProp.setValue(textDocument);

  return aeLayer;
}

// Text animators: the animator, then its style properties (Position first: an animator needs a valid position before selector
// overrides, or AE can hit "divide by zero"), then a range selector at AE's defaults with the data's overrides.
export function buildTextAnimators(aeLayer: AeLayer, animators: Lottie[], frameRate: number, logger: ImportLogger | null): void {
  if (!animators || animators.length === 0) return;

  frameRate = validFrameRate(frameRate, 60);

  var animatorGroup = aeLayer.property('ADBE Text Properties').property('ADBE Text Animators');
  if (!animatorGroup) return;

  var was3D = aeLayer.threeDLayer;

  for (var i = 0; i < animators.length; i++) {
    var animData = animators[i];
    var animName = animData.nm || 'Animator ' + (i + 1);
    if (logger) logger.log('    [Animator] ' + animName);

    var animator = animatorGroup.addProperty('ADBE Text Animator');
    animator.name = animName;

    // Position and Scale 3D exist only on a 3D layer (CEP_GOTCHAS.md #8).
    if (animData.a) {
      aeLayer.threeDLayer = true;
      var styleProps = animator.property('ADBE Text Animator Properties');
      if (animData.a.p && animData.a.p.k !== undefined) {
        var posProp = addAnimatorPositionProperty(animator);
        if (posProp) {
          setAnimatorPositionValue(posProp, animData.a.p, frameRate, logger);
        }
      }
      for (var key in TEXT_ANIMATOR_PROPERTIES) {
        if (TEXT_ANIMATOR_PROPERTIES.hasOwnProperty(key) && animData.a[key]) {
          addAnimatorStyleProp(styleProps, TEXT_ANIMATOR_PROPERTIES[key], animData.a[key], frameRate, logger);
        }
      }
    }

    // `s` is one selector or an array of them. A default range selector is made only when a range entry exists (or no selector at all):
    // a stray 0-100 range beside an expression selector would select all text at full amount in Add mode.
    var selectors = [];
    if (animData.s) {
      selectors = Array.isArray(animData.s) ? animData.s : [animData.s];
    }
    var hasRange = selectors.length === 0;
    var s;
    for (s = 0; s < selectors.length; s++) {
      if (selectors[s].x === undefined) hasRange = true;
    }
    if (hasRange) initRangeSelectorToDefaults(animator, logger);
    for (s = 0; s < selectors.length; s++) {
      if (selectors[s].x !== undefined) {
        buildExpressionSelector(animator, selectors[s], logger);
      } else {
        buildRangeSelector(animator, selectors[s], frameRate, logger);
      }
    }
  }

  aeLayer.threeDLayer = was3D;
}

// Every animator property the exporter writes (textAnimatorHelper.jsx), by its Lottie key; position (p) has its own setter.
const TEXT_ANIMATOR_PROPERTIES: Record<string, string> = {
  a: 'ADBE Text Anchor Point 3D',
  s: 'ADBE Text Scale 3D',
  sk: 'ADBE Text Skew',
  sa: 'ADBE Text Skew Axis',
  r: 'ADBE Text Rotation',
  rx: 'ADBE Text Rotation X',
  ry: 'ADBE Text Rotation Y',
  o: 'ADBE Text Opacity',
  fc: 'ADBE Text Fill Color',
  fh: 'ADBE Text Fill Hue',
  fs: 'ADBE Text Fill Saturation',
  fb: 'ADBE Text Fill Brightness',
  fo: 'ADBE Text Fill Opacity',
  sc: 'ADBE Text Stroke Color',
  sh: 'ADBE Text Stroke Hue',
  ss: 'ADBE Text Stroke Saturation',
  sb: 'ADBE Text Stroke Brightness',
  so: 'ADBE Text Stroke Opacity',
  sw: 'ADBE Text Stroke Width',
  t: 'ADBE Text Tracking Amount',
  ls: 'ADBE Text Line Spacing',
  bl: 'ADBE Text Blur',
};

// One property at a time, so one AE refuses logs a warning instead of ending the import.
function addAnimatorStyleProp(styleProps: AeProperty, matchName: string, lottieProp: Lottie, frameRate: number, logger: ImportLogger | null): void {
  try {
    var prop = styleProps.addProperty(matchName);
    if (prop) applyProperty(prop, lottieProp, frameRate, logger);
  } catch (e) {
    if (logger) logger.log('    [Warn] Animator ' + matchName + ': ' + e.toString());
  }
}

function addAnimatorPositionProperty(animator: AeProperty): AeProperty {
  var styleProps = animator.property('ADBE Text Animator Properties');
  if (!styleProps) return null;
  var posProp = styleProps.addProperty('ADBE Text Position 3D');
  return posProp || null;
}

// Like a transform position (values, spatial tangents, easing), but every value is copied to a new array: passing a reference makes the
// text animator throw "divide by zero".
function setAnimatorPositionValue(posProp: AeProperty, lottieProp: Lottie, frameRate: number, logger: ImportLogger | null): void {
  var isAnimated = lottieProp.a === 1 && Array.isArray(lottieProp.k);
  var expectedDims = 3;

  if (isAnimated) {
    var keyframes = lottieProp.k;
    for (var i = 0; i < keyframes.length; i++) {
      var kf = keyframes[i];
      if (kf.t === undefined || kf.s === undefined) continue;
      var time = kf.t / frameRate;
      var val = normalizeValueDimensions(kf.s, expectedDims);
      var valCopy = [val[0], val[1], val[2]];
      posProp.setValueAtTime(time, valCopy);

      var isSpatial = false;
      try {
        var pType = posProp.propertyValueType;
        if (pType === PropertyValueType.TwoD_SPATIAL || pType === PropertyValueType.ThreeD_SPATIAL) {
          isSpatial = true;
        }
      } catch (e) {
        try {
          isSpatial = !!posProp.isSpatial;
        } catch (e2) {
          // neither flag is readable: treat as not spatial
        }
      }
      var keyIndex;
      if (isSpatial) {
        keyIndex = keyIndexAtTime(posProp, time);
        if (keyIndex > 0) {
          var outTan = kf.to ? kf.to : [0, 0, 0];
          var inTan = [0, 0, 0];
          if (i > 0 && keyframes[i - 1].ti) inTan = keyframes[i - 1].ti;
          if (outTan.length === 2) outTan = [outTan[0], outTan[1], 0];
          if (inTan.length === 2) inTan = [inTan[0], inTan[1], 0];
          try {
            if (typeof posProp.setSpatialTangentsAtKey === 'function') {
              posProp.setSpatialTangentsAtKey(keyIndex, inTan, outTan);
            } else if (typeof posProp.setSpatialTangentsAtTime === 'function') {
              posProp.setSpatialTangentsAtTime(time, inTan, outTan);
            }
          } catch (e3) {
            // the key keeps AE's tangents
          }
        }
      }

      var easeOutData = kf.o;
      var easeInData = i > 0 ? keyframes[i - 1].i : null;
      if (easeOutData || easeInData) {
        var isLinear = isLinearEaseLottie(easeOutData, easeInData);
        keyIndex = keyIndexAtTime(posProp, time);
        if (keyIndex > 0) {
          try {
            if (isLinear && typeof posProp.setInterpolationTypeAtKey === 'function') {
              posProp.setInterpolationTypeAtKey(keyIndex, KeyframeInterpolationType.LINEAR, KeyframeInterpolationType.LINEAR);
            } else if (!isLinear) {
              var easeCount = temporalEaseCount(posProp, keyIndex, 3);
              var speed = 0;
              var outEaseArr = [];
              var inEaseArr = [];
              var outInf = 0.1;
              if (easeOutData) {
                var oObj = Array.isArray(easeOutData) ? easeOutData[0] : easeOutData;
                if (!oObj && easeOutData.x !== undefined) oObj = easeOutData;
                if (oObj && oObj.x !== undefined) outInf = easeScalar(oObj.x) * 100;
                if (outInf <= 0.1) outInf = 0.1;
                if (outInf > 100) outInf = 100;
              }
              var inInf = 0.1;
              if (easeInData) {
                var iObj = Array.isArray(easeInData) ? easeInData[0] : easeInData;
                if (!iObj && easeInData.x !== undefined) iObj = easeInData;
                if (iObj && iObj.x !== undefined) inInf = (1 - easeScalar(iObj.x)) * 100;
                if (inInf <= 0.1) inInf = 0.1;
                if (inInf > 100) inInf = 100;
              }
              for (var d = 0; d < easeCount; d++) {
                outEaseArr.push(new KeyframeEase(speed, outInf));
                inEaseArr.push(new KeyframeEase(speed, inInf));
              }
              if (outEaseArr.length && typeof posProp.setTemporalEaseAtKey === 'function') {
                posProp.setTemporalEaseAtKey(keyIndex, inEaseArr, outEaseArr);
              }
            }
          } catch (e4) {
            if (logger) logger.log('    [Warn] Animator ease @' + time + ': ' + e4.toString());
          }
        }
      }
    }
  } else {
    var raw = lottieProp.k;
    var staticVal = normalizeValueDimensions(Array.isArray(raw) ? raw : [raw, raw, raw], expectedDims);
    var staticCopy = [staticVal[0], staticVal[1], staticVal[2]];
    try {
      posProp.setValue(staticCopy);
    } catch (e1) {
      posProp.setValueAtTime(0, staticCopy);
    }
  }
}

function initRangeSelectorToDefaults(animator: AeProperty, logger: ImportLogger | null): void {
  var selectorGroup = animator.property('ADBE Text Selectors');
  if (!selectorGroup) return;

  var rangeSelector = null;
  if (selectorGroup.numProperties > 0) {
    rangeSelector = selectorGroup.property(1);
  } else {
    rangeSelector = selectorGroup.addProperty('ADBE Text Selector');
  }
  if (!rangeSelector) return;

  try {
    rangeSelector.property('ADBE Text Percent Start').setValue(0);
    rangeSelector.property('ADBE Text Percent End').setValue(100);
    rangeSelector.property('ADBE Text Percent Offset').setValue(0);
  } catch (e) {
    if (logger) logger.log('    [Warn] init range: ' + e.toString());
  }

  var advanced = rangeSelector.property('ADBE Text Range Advanced');
  if (advanced) {
    try {
      advanced.property('ADBE Text Range Units').setValue(1);
      advanced.property('ADBE Text Selector Max Amount').setValue(100);
      advanced.property('ADBE Text Selector Smoothness').setValue(0);
      advanced.property('ADBE Text Levels Max Ease').setValue(0);
      advanced.property('ADBE Text Levels Min Ease').setValue(0);
    } catch (e2) {
      if (logger) logger.log('    [Warn] init advanced: ' + e2.toString());
    }
  }
}

function buildRangeSelector(animator: AeProperty, selData: Lottie, frameRate: number, logger: ImportLogger | null): void {
  var selectorGroup = animator.property('ADBE Text Selectors');
  var rangeSelector = null;
  if (selectorGroup.numProperties > 0) {
    rangeSelector = selectorGroup.property(1);
  } else {
    rangeSelector = selectorGroup.addProperty('ADBE Text Selector');
  }

  var advanced = rangeSelector.property('ADBE Text Range Advanced');
  if (advanced) {
    if (selData.r !== undefined) {
      try {
        advanced.property('ADBE Text Range Units').setValue(selData.r);
      } catch (e) {
        if (logger) logger.log('    [Warn] Units: ' + e.toString());
      }
    }
    if (selData.b !== undefined) {
      try {
        advanced.property('ADBE Text Range Type2').setValue(selData.b);
      } catch (eb) {
        if (logger) logger.log('    [Warn] Based On: ' + eb.toString());
      }
    }
    if (selData.sh !== undefined) {
      // The engine draws any shape outside 2..6 as Square, which After Effects numbers 1.
      try {
        advanced.property('ADBE Text Range Shape').setValue(selData.sh >= 1 && selData.sh <= 6 ? selData.sh : 1);
      } catch (es) {
        if (logger) logger.log('    [Warn] Shape: ' + es.toString());
      }
    }
    if (selData.rn !== undefined) {
      try {
        advanced.property('ADBE Text Randomize Order').setValue(selData.rn);
      } catch (er) {
        if (logger) logger.log('    [Warn] Randomize: ' + er.toString());
      }
    }
    if (selData.sm) applyIfShown(advanced.property('ADBE Text Selector Smoothness'), selData.sm, frameRate, logger);
    if (selData.xe) applyIfShown(advanced.property('ADBE Text Levels Max Ease'), selData.xe, frameRate, logger);
    if (selData.ne) applyIfShown(advanced.property('ADBE Text Levels Min Ease'), selData.ne, frameRate, logger);
    if (selData.a) applyIfShown(advanced.property('ADBE Text Selector Max Amount'), selData.a, frameRate, logger);
  }

  // Units (r): 1 percentage, 2 index. The exporter writes Start, End and Offset under s, e and o either way (textAnimatorHelper.jsx); the
  // other unit's properties are hidden and refuse a value.
  var byIndex = selData.r === 2;
  if (selData.s) applyIfShown(rangeSelector.property(byIndex ? 'ADBE Text Index Start' : 'ADBE Text Percent Start'), selData.s, frameRate, logger);
  if (selData.e) applyIfShown(rangeSelector.property(byIndex ? 'ADBE Text Index End' : 'ADBE Text Percent End'), selData.e, frameRate, logger);
  if (selData.o) applyIfShown(rangeSelector.property(byIndex ? 'ADBE Text Index Offset' : 'ADBE Text Percent Offset'), selData.o, frameRate, logger);
}

// AE hides selector properties that do not apply in the selector's current shape and units (Smoothness outside Square, for one) and
// refuses to set them. The exporter still writes their values, so a hidden one is skipped without a warning.
function applyIfShown(prop: AeProperty, data: Lottie, frameRate: number, logger: ImportLogger | null): void {
  if (!prop) return;
  try {
    prop.setValue(prop.value);
  } catch (e) {
    if (String(e).indexOf('hidden') !== -1) return;
  }
  applyProperty(prop, data, frameRate, logger);
}

function buildExpressionSelector(animator: AeProperty, selData: Lottie, logger: ImportLogger | null): void {
  var selectorGroup = animator.property('ADBE Text Selectors');
  var exprSelector = null;
  try {
    exprSelector = selectorGroup.addProperty('ADBE Text Expressible Selector');
  } catch (e0) {
    if (logger) logger.log('    [Warn] Expr selector: ' + e0.toString());
  }
  if (!exprSelector) return;

  if (selData.b !== undefined) {
    try {
      exprSelector.property('ADBE Text Range Type2').setValue(selData.b);
    } catch (e) {
      if (logger) logger.log('    [Warn] Expr Based On: ' + e.toString());
    }
  }

  try {
    exprSelector.property('ADBE Text Expressible Amount').expression = wrapLottieExpression(selData.x);
    if (logger) logger.log('    [Selector] Expression selector applied.');
  } catch (e2) {
    if (logger) logger.log('    [Warn] Expr amount: ' + e2.toString());
  }
}
