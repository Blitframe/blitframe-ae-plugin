import type { AeLayer, ImportLogger, Lottie } from './types';
import { applyLottieEasing } from './easing';
import { applyPathProperty, applyProperty } from './properties';
import { fmtValue, separateCoincidentKeys } from './utils';

// masksProperties[] onto a layer's mask group, in the order AE needs: path, then opacity, expansion and feather, then mode, then
// inverted. A mode set before the path can be silently reset (CEP_GOTCHAS.md #5).
export function applyMasks(aeLayer: AeLayer, masksProperties: Lottie[], frameRate: number, logger: ImportLogger | null): void {
  var maskGroup = aeLayer.property('ADBE Mask Parade');
  if (!maskGroup) return;

  for (var m = 0; m < masksProperties.length; m++) {
    var maskData = masksProperties[m];

    var newMask = maskGroup.addProperty('ADBE Mask Atom');
    newMask.name = maskData.nm || 'Mask ' + (m + 1);

    var maskShapeProp = newMask.property('ADBE Mask Shape');
    if (maskShapeProp && maskData.pt) {
      applyPathProperty(maskShapeProp, maskData.pt, frameRate, logger);
    }

    var maskOpacProp = newMask.property('ADBE Mask Opacity');
    if (maskOpacProp && maskData.o) {
      applyProperty(maskOpacProp, maskData.o, frameRate, logger);
    }

    var maskExpProp = newMask.property('ADBE Mask Offset');
    if (maskExpProp && maskData.x) {
      applyProperty(maskExpProp, maskData.x, frameRate, logger);
    }

    // Feather is 2D [x, y]; AE throws "divide by zero" on [0, 0], its default, and on other values while still applying them.
    if (maskData.f && maskData.f.k !== undefined) {
      var maskFeatherProp = newMask.property('ADBE Mask Feather');
      if (maskFeatherProp) {
        try {
          var fVal;
          if (maskData.f.a === 1 && Array.isArray(maskData.f.k)) {
            var fKeys = separateCoincidentKeys(maskData.f.k);
            var bothAxes = function (v: any) {
              if (v === undefined) return v;
              if (!Array.isArray(v)) return [v, v];
              return v.length > 1 ? v : [v[0], v[0]];
            };
            for (var fi = 0; fi < fKeys.length; fi++) {
              fKeys[fi].s = bothAxes(fKeys[fi].s);
              fKeys[fi].e = bothAxes(fKeys[fi].e);
              if (fKeys[fi].t !== undefined && fKeys[fi].s !== undefined) {
                var fTime = fKeys[fi].t / frameRate;
                fVal = fKeys[fi].s;
                if (!Array.isArray(fVal)) fVal = [fVal, fVal];
                try {
                  maskFeatherProp.setValueAtTime(fTime, [fVal[0], fVal.length > 1 ? fVal[1] : fVal[0]]);
                } catch (keyError) {
                  if (logger && !/divide by zero/i.test(keyError.toString()))
                    logger.log('  [Warn] Mask Feather key at frame ' + fKeys[fi].t + ': ' + keyError.toString());
                }
              }
            }
            applyLottieEasing(maskFeatherProp, fKeys, frameRate, 2, 0, logger);
          } else {
            fVal = maskData.f.k;
            if (typeof fVal === 'number') fVal = [fVal, fVal];
            if (Array.isArray(fVal) && (fVal[0] !== 0 || fVal[1] !== 0)) {
              maskFeatherProp.setValue(fVal);
            }
          }
          if (logger) logger.log('    [Mask ' + (m + 1) + '] feather=' + fmtValue(maskData.f.k));
        } catch (e) {
          if (logger) logger.log('  [Warn] Mask Feather failed: ' + e.toString());
        }
      }
    }

    if (maskData.mode !== undefined) {
      newMask.maskMode = mapMaskMode(maskData.mode);
      if (logger) logger.log('    [Mask ' + (m + 1) + '] mode=' + maskData.mode + ' -> ' + newMask.maskMode);
    }

    if (maskData.inv === true) {
      newMask.inverted = true;
      if (logger) logger.log('    [Mask ' + (m + 1) + '] inverted=true');
    }
  }

  if (logger) logger.log('  [Masks] Applied ' + masksProperties.length + ' mask(s) to ' + aeLayer.name);
}

function mapMaskMode(mode: string): MaskMode {
  switch (mode) {
    case 'a':
      return MaskMode.ADD;
    case 's':
      return MaskMode.SUBTRACT;
    case 'i':
      return MaskMode.INTERSECT;
    case 'l':
      return MaskMode.LIGHTEN;
    case 'd':
      return MaskMode.DARKEN;
    case 'f':
      return MaskMode.DIFFERENCE;
    case 'n':
      return MaskMode.NONE;
    default:
      return MaskMode.ADD;
  }
}

// setTrackMatte (After Effects 23.0 and later) with the named source, else the layer above; trackMatteType on older versions.
export function applyTrackMatte(aeLayer: AeLayer, tt: number, matteLayer: AeLayer, logger: ImportLogger | null): void {
  var matteType;
  switch (tt) {
    case 1:
      matteType = TrackMatteType.ALPHA;
      break;
    case 2:
      matteType = TrackMatteType.ALPHA_INVERTED;
      break;
    case 3:
      matteType = TrackMatteType.LUMA;
      break;
    case 4:
      matteType = TrackMatteType.LUMA_INVERTED;
      break;
    default:
      return;
  }
  try {
    if (typeof aeLayer.setTrackMatte === 'function') {
      var src = matteLayer;
      if (!src && aeLayer.index > 1) {
        src = aeLayer.containingComp.layer(aeLayer.index - 1);
      }
      if (src) {
        aeLayer.setTrackMatte(src, matteType);
        if (logger) logger.log('  [Matte] ' + aeLayer.name + ' <- ' + src.name + ' (tt=' + tt + ')');
      } else if (logger) {
        logger.log('  [Warn] Track Matte: no source layer for ' + aeLayer.name);
      }
    } else {
      aeLayer.trackMatteType = matteType;
    }
  } catch (e) {
    if (logger) logger.log('  [Warn] Track Matte failed on ' + aeLayer.name + ': ' + e.toString());
  }
}
