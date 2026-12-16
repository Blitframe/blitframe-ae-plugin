import type { AeLayer, AeProperty, ImportLogger, Lottie } from './types';
import { applyProperty } from './properties';

// Effects are layerData.ef[]: ty (0 slider, 1 angle, 2 colour, 5 group, 6 no value, ...), nm, mn (match name) and ef[] (parameters).
// They are After Effects effects serialised by match name, so they are added back by match name.

const ENGINE_EFFECTS: Record<string, boolean> = {
  'ADBE Fill': true,
  'ADBE Gaussian Blur': true,
  'ADBE Gaussian Blur 2': true,
  'ADBE Box Blur2': true,
  'ADBE Ramp': true,
  'ADBE Drop Shadow': true,
  'ADBE Linear Wipe': true,
  'ADBE Venetian Blinds': true,
  'ADBE Glo2': true,
  'ADBE Corner Pin': true,
  'CC Power Pin': true,
  'CC Cylinder': true,
  'ADBE Mirror': true,
  'ADBE Geometry2': true,
  'ADBE Tint': true,
  'ADBE 4ColorGradient': true,
  'ADBE HUE SATURATION': true,
  'ADBE Color Balance (HLS)': true,
  'ADBE Simple Choker': true,
  'CC Light Sweep': true,
  'CC Radial Blur': true,
  'CC Light Rays': true,
};

const ENGINE_LAYER_STYLES: { [key: number]: boolean } = { 0: true, 1: true, 3: true, 7: true };

export function applyEffects(aeLayer: AeLayer, lottieEffects: Lottie[], frameRate: number, logger: ImportLogger | null): void {
  if (!lottieEffects || lottieEffects.length === 0) return;
  if (logger) logger.log('  [Effects] ' + lottieEffects.length + ' effect(s) on ' + aeLayer.name);

  var effectsGroup = aeLayer.property('ADBE Effect Parade');
  if (!effectsGroup) return;

  for (var i = 0; i < lottieEffects.length; i++) {
    var effData = lottieEffects[i];
    try {
      addEffect(effectsGroup, effData, frameRate, logger);
    } catch (e) {
      if (logger) logger.log('    [Warn] Effect failed: ' + (effData.nm || effData.mn) + ': ' + e.toString());
    }
  }
}

function addEffect(effectsGroup: AeProperty, effData: Lottie, frameRate: number, logger: ImportLogger | null): void {
  if (!effData.mn) {
    if (logger) logger.log('    [Warn] Effect without a match name skipped: ' + effData.nm);
    return;
  }

  var effect = effectsGroup.addProperty(effData.mn);
  if (!effect) {
    if (logger) logger.log('    [Warn] Effect could not be added: ' + effData.mn);
    return;
  }

  if (effData.nm) effect.name = effData.nm;
  if (logger) logger.log('    [Effect] ' + effData.nm + ' (' + effData.mn + ')');

  if (effData.en === 0 || effData.en === false) {
    effect.enabled = false;
  }

  if (effData.ef && effData.ef.length > 0) {
    applyEffectParams(effect, effData.ef, frameRate, logger);
  }

  if (ENGINE_EFFECTS[effData.mn] !== true) {
    effect.enabled = false;
    if (logger) logger.log('    [Warn] Effect ' + (effData.nm || effData.mn) + ' is not rendered by Blitframe; imported switched off');
  }
}

interface LayerStyleDef {
  cmd: number;
  group: string;
  props: Record<string, string>;
}

// Layer styles can only be added through their menu commands (on the selected layer); their properties are then set by name.
const LAYER_STYLE_DEFS: { [key: number]: LayerStyleDef } = {
  0: { cmd: 9008, group: 'frameFX', props: { c: 'color', s: 'size' } },
  1: {
    cmd: 9000,
    group: 'dropShadow',
    props: {
      c: 'color',
      o: 'opacity',
      ga: 'useGlobalAngle',
      a: 'localLightingAngle',
      s: 'blur',
      d: 'distance',
      ch: 'chokeMatte',
      bm: 'mode2',
      no: 'noise',
      lc: 'layerConceals',
    },
  },
  2: {
    cmd: 9001,
    group: 'innerShadow',
    props: {
      c: 'color',
      o: 'opacity',
      ga: 'useGlobalAngle',
      a: 'localLightingAngle',
      s: 'blur',
      d: 'distance',
      ch: 'chokeMatte',
      bm: 'mode2',
      no: 'noise',
    },
  },
  3: {
    cmd: 9002,
    group: 'outerGlow',
    props: {
      c: 'color',
      o: 'opacity',
      s: 'blur',
      r: 'inputRange',
      ch: 'chokeMatte',
      tc: 'glowTechnique',
      bm: 'mode2',
      no: 'noise',
      j: 'shadingNoise',
    },
  },
  4: {
    cmd: 9003,
    group: 'innerGlow',
    props: {
      c: 'color',
      o: 'opacity',
      s: 'blur',
      r: 'inputRange',
      sr: 'innerGlowSource',
      ch: 'chokeMatte',
      bm: 'mode2',
      no: 'noise',
      j: 'shadingNoise',
    },
  },
  5: {
    cmd: 9004,
    group: 'bevelEmboss',
    props: {
      bs: 'bevelStyle',
      bt: 'bevelTechnique',
      sr: 'strengthRatio',
      bd: 'bevelDirection',
      s: 'blur',
      sf: 'softness',
      ga: 'useGlobalAngle',
      a: 'localLightingAngle',
      ll: 'localLightingAltitude',
      hm: 'highlightMode',
      hc: 'highlightColor',
      ho: 'highlightOpacity',
      sm: 'shadowMode',
      sc: 'shadowColor',
      so: 'shadowOpacity',
    },
  },
  6: {
    cmd: 9005,
    group: 'chromeFX',
    props: { bm: 'mode2', c: 'color', o: 'opacity', a: 'localLightingAngle', d: 'distance', s: 'blur', in: 'invert' },
  },
  7: { cmd: 9006, group: 'solidFill', props: { bm: 'mode2', c: 'color', so: 'opacity' } },
  8: {
    cmd: 9007,
    group: 'gradientFill',
    props: { bm: 'mode2', o: 'opacity', gs: 'gradientSmoothness', a: 'angle', gt: 'type', re: 'reverse', al: 'align', s: 'scale', of: 'offset' },
  },
};

const DESELECT_ALL = 2004;

export interface PendingLayerStyles {
  aeLayer: AeLayer;
  styles: Lottie[];
  frameRate: number;
}

function isLayerStyleOn(aeLayer: AeLayer, def: LayerStyleDef): boolean {
  var group = aeLayer.property('ADBE Layer Styles').property(def.group + '/enabled');
  return !!group && group.enabled;
}

export function addLayerStyles(pending: PendingLayerStyles[], logger: ImportLogger): void {
  for (var p = 0; p < pending.length; p++) {
    var aeLayer = pending[p].aeLayer;
    var comp = aeLayer.containingComp;
    logger.context = { comp: comp.name, layer: aeLayer.name };
    if (!aeLayer.property('ADBE Layer Styles')) continue;
    if (app.project.activeItem !== comp) {
      comp.openInViewer();
    }
    var selected = comp.selectedLayers;
    for (var i = 0; i < selected.length; i++) {
      selected[i].selected = false;
    }
    aeLayer.selected = true;
    for (var s = 0; s < pending[p].styles.length; s++) {
      var def = LAYER_STYLE_DEFS[pending[p].styles[s].ty];
      if (!def) continue;
      try {
        app.executeCommand(def.cmd);
        if (!isLayerStyleOn(aeLayer, def)) {
          app.executeCommand(DESELECT_ALL);
          aeLayer.selected = true;
          app.executeCommand(def.cmd);
        }
      } catch (e) {
        logger.log('    [Warn] Could not add layer style ' + def.group + ': ' + e.toString());
      }
    }
    aeLayer.selected = false;
  }
}

export function setLayerStyles(pending: PendingLayerStyles[], logger: ImportLogger): void {
  for (var p = 0; p < pending.length; p++) {
    logger.context = { comp: pending[p].aeLayer.containingComp.name, layer: pending[p].aeLayer.name };
    setStylesOf(pending[p].aeLayer, pending[p].styles, pending[p].frameRate, logger);
  }
}

function setStylesOf(aeLayer: AeLayer, layerStyles: Lottie[], frameRate: number, logger: ImportLogger): void {
  if (!aeLayer.property('ADBE Layer Styles')) {
    logger.log('  [Warn] Layer Styles unavailable on ' + aeLayer.name);
    return;
  }
  logger.log('  [Layer Styles] ' + layerStyles.length + ' style(s) on ' + aeLayer.name);

  for (var s = 0; s < layerStyles.length; s++) {
    var styleData = layerStyles[s];
    var def = LAYER_STYLE_DEFS[styleData.ty];
    var styleName = styleData.nm || 'ty=' + styleData.ty;
    if (!def) {
      logger.log('    [Warn] Unsupported layer style ' + styleName);
      continue;
    }

    var group = aeLayer.property('ADBE Layer Styles').property(def.group + '/enabled');
    if (!group || !group.enabled) {
      logger.log('    [Warn] Layer style ' + styleName + ' did not activate');
      continue;
    }
    logger.log('    [Style] ' + styleName + ' (' + def.group + ')');

    for (var key in def.props) {
      if (!def.props.hasOwnProperty(key) || styleData[key] === undefined) {
        continue;
      }
      var aeProp = group.property(def.group + '/' + def.props[key]);
      if (!aeProp) {
        logger.log('      [Warn] ' + def.group + '/' + def.props[key] + ' not found');
        continue;
      }
      try {
        applyProperty(aeProp, styleData[key], frameRate, logger);
      } catch (e2) {
        logger.log('      [Warn] ' + def.group + '/' + def.props[key] + ' failed: ' + e2.toString());
      }
    }

    if (ENGINE_LAYER_STYLES[styleData.ty] !== true) {
      group.enabled = false;
      logger.log('      [Warn] Layer style ' + styleName + ' is not rendered by Blitframe; imported switched off');
    }

    if (styleData.ty === 8 && styleData.gf) {
      logger.log('      [Warn] Gradient Overlay colors cannot be set by script, left at default');
    }
  }
}

// Parameters: ty 0 slider, 1 angle, 2 colour, 3 point, 4 checkbox, 5 group, 6 no value, 7 dropdown, 9 2D point, 10 3D point; v is the
// value (a Lottie property); ix the 1-based index, the last resort when neither match name nor name finds the parameter.
function applyEffectParams(effect: AeProperty, params: Lottie[], frameRate: number, logger: ImportLogger | null): void {
  for (var i = 0; i < params.length; i++) {
    var param = params[i];
    if (param.ty === 6) continue;

    var aeParam = null;
    try {
      if (param.mn) aeParam = effect.property(param.mn);
    } catch (e) {
      // try the name next
    }
    // After Effects renumbers some effects' match names between versions (Hue/Saturation's Master Lightness is -0005 in older files
    // and -0006 in 2026), so a match name that lands on a differently named parameter is not trusted.
    if (aeParam && param.nm && aeParam.name !== param.nm) {
      var byName = null;
      try {
        byName = effect.property(param.nm);
      } catch (e3) {
        // keep the match name's parameter
      }
      if (byName) aeParam = byName;
    }
    if (!aeParam && param.nm) {
      try {
        aeParam = effect.property(param.nm);
      } catch (e1) {
        // try the index next
      }
    }
    if (!aeParam && param.ix !== undefined) {
      try {
        aeParam = effect.property(param.ix);
      } catch (e2) {
        // unresolved, reported below
      }
    }
    if (!aeParam) {
      if (logger) logger.log('      [Warn] Effect parameter ' + (param.nm || param.mn || '#' + (i + 1)) + ' not found on ' + effect.name);
      continue;
    }

    if (param.v !== undefined) {
      try {
        applyProperty(aeParam, param.v, frameRate, logger);
      } catch (e) {
        if (logger) logger.log('      [Warn] Effect parameter ' + (param.nm || param.mn) + ' failed: ' + e.toString());
      }
    }
  }
}
