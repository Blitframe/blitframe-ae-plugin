import type { ImportPayload, ImportResult } from '../../shared/bridge';
import { dispatch } from '../events';
import type { AeLayer, AeProperty, ImportLogger, Lottie } from './types';
import { addLayerStyles, applyEffects, setLayerStyles, type PendingLayerStyles } from './effects';
import { checkGradient } from './gradientProfile';
import {
  copyGradientLayer,
  gradientLayerContents,
  importGradientSeedLayers,
  removeGradientSeedLayers,
  type GradientLayerSource,
  type GradientSeed,
  type GradientSeedLayers,
} from './gradientProject';
import { shapesContainGradient } from './gradients';
import { applyMasks, applyTrackMatte } from './masks';
import { applyProperty, applyTransform, applyTransformProp } from './properties';
import { buildShapes } from './shapes';
import { addTextLayer, applyTextKeyframes, buildTextAnimators, resetFontResolver } from './text';
import { countExpressions, hexToRgb, keyIndexAtTime, mapBlendMode, matteSourceIndex, orderLayersByInd, validFrameRate } from './utils';

// Builds an After Effects composition from a Blitframe data.json. Layout and the order rules every builder relies on are in
// CEP_GOTCHAS.md.

var nativeGradientSeed: GradientSeed | null = null;
var pendingStyles: PendingLayerStyles[] = [];
var expressionLayers: AeLayer[] = [];
const MAX_COMP_SECONDS = 10800;

interface GradientLayer {
  data: Lottie;
  source: GradientLayerSource | null;
  contents: string;
  seedIndex: number;
  error: Error | null;
}

var gradientLayers: GradientLayer[] = [];
var gradientSeeds: GradientSeedLayers | null = null;

function loadNativeGradientSeed(seedPath: string): GradientSeed {
  if (nativeGradientSeed) {
    return nativeGradientSeed;
  }
  var file = new File(seedPath);
  file.encoding = 'UTF-8';
  if (!file.open('r')) {
    throw new Error('Cannot read native gradient seed: ' + file.fsName);
  }
  var text = file.read();
  file.close();
  nativeGradientSeed = JSON.parse(text) as GradientSeed;
  return nativeGradientSeed;
}

function freezeUnsupportedGradientAnimation(items: Lottie[], layerName: string, logger: ImportLogger | null): Lottie[] {
  var result = [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    var isGroup = item.ty === 'gr' && item.it;
    var isAnimatedGradient = (item.ty === 'gf' || item.ty === 'gs') && item.g && item.g.k && item.g.k.a === 1;
    if (!isGroup && !isAnimatedGradient) {
      result.push(item);
      continue;
    }
    var copy: Lottie = {};
    for (var key in item) {
      if (item.hasOwnProperty(key)) {
        copy[key] = item[key];
      }
    }
    if (isGroup) {
      copy.it = freezeUnsupportedGradientAnimation(item.it, layerName, logger);
    } else {
      try {
        checkGradient(item.g);
        copy = item;
      } catch (e) {
        copy.g = { p: item.g.p, k: { a: 0, k: item.g.k.k[0].s } };
        if (logger) {
          logger.log(
            "  [Warn] Gradient '" +
              (item.nm || item.ty) +
              "' in '" +
              layerName +
              "': animation not representable in AE (" +
              e.toString() +
              '); imported static from its first key',
          );
        }
      }
    }
    result.push(copy);
  }
  return result;
}

function requireNativeGradients(): void {
  var version = String(app.version).split('.');
  if (parseInt(version[0], 10) < 26 || (parseInt(version[0], 10) === 26 && parseInt(version[1], 10) < 3)) {
    throw new Error('native gradient import requires After Effects 26.3 or later');
  }
}

function prepareGradientLayers(data: Lottie, frameRate: number, logger: ImportLogger, seedPath: string): void {
  gradientLayers = [];
  gradientSeeds = null;
  var groups: Lottie[] = [{ nm: data.nm, layers: data.layers }];
  var i;
  for (i = 0; data.assets && i < data.assets.length; i++) {
    if (data.assets[i].layers) groups.push(data.assets[i]);
  }
  var contents: string[] = [];
  for (i = 0; i < groups.length; i++) {
    var layers = groups[i].layers || [];
    for (var j = 0; j < layers.length; j++) {
      if (layers[j].ty !== 4 || !shapesContainGradient(layers[j].shapes)) continue;
      if (logger.context) {
        logger.context.comp = groups[i].nm || groups[i].id;
        logger.context.layer = layers[j].nm || 'Layer ' + j;
      }
      var entry: GradientLayer = { data: layers[j], source: null, contents: '', seedIndex: -1, error: null };
      gradientLayers.push(entry);
      try {
        requireNativeGradients();
        entry.source = {
          st: layers[j].st,
          shapes: freezeUnsupportedGradientAnimation(layers[j].shapes || [], layers[j].nm || 'layer', logger),
        };
        entry.contents = gradientLayerContents(entry.source, loadNativeGradientSeed(seedPath), frameRate);
        entry.seedIndex = contents.length;
        contents.push(entry.contents);
      } catch (e) {
        entry.error = e;
      }
    }
  }
  if (!contents.length) return;
  try {
    gradientSeeds = importGradientSeedLayers(contents, loadNativeGradientSeed(seedPath));
  } catch (e) {
    logger.log('  Gradient layers are imported one by one: ' + e.toString());
  }
}

function discardGradientLayers(): void {
  var seeds = gradientSeeds;
  gradientLayers = [];
  gradientSeeds = null;
  if (!seeds) return;
  try {
    removeGradientSeedLayers(seeds);
  } catch (e) {
    return;
  }
}

function importGradientShapeLayer(comp: CompItem, layerData: Lottie, frameRate: number, logger: ImportLogger | null, seedPath: string): AeLayer {
  var layerName = layerData.nm || 'layer';
  var single: GradientSeedLayers | null = null;
  try {
    var entry: GradientLayer | null = null;
    for (var i = 0; i < gradientLayers.length; i++) {
      if (gradientLayers[i].data === layerData) entry = gradientLayers[i];
    }
    if (!entry) throw new Error('gradient layer was not prepared');
    if (entry.error) throw entry.error;
    if (!entry.source) throw new Error('gradient layer was not prepared');
    var seeds = gradientSeeds || (single = importGradientSeedLayers([entry.contents], loadNativeGradientSeed(seedPath)));
    var layer = copyGradientLayer(comp, entry.source, seeds, gradientSeeds ? entry.seedIndex : 0, frameRate, logger);
    // Layers are created bottom-up, each new one on top; a layer copied in from the seed comp does not land there by itself.
    layer.moveToBeginning();
    return layer;
  } catch (e) {
    if (logger) {
      logger.log("  [Warn] Gradient layer '" + layerName + "': " + e.toString() + "; built through the regular API with AE's default ramp");
    }
    return null;
  } finally {
    if (single) {
      try {
        removeGradientSeedLayers(single);
      } catch (e) {
        // a seed layer that will not go stays in the import folder
      }
    }
  }
}

// The log is kept as lines, not one growing string: ExtendScript copies a string on every +=, which made large imports slow. Detail
// lines (every property's value) are written only when the panel asks for them; problems are always kept, with the layer they came from.
function createImportLogger(verbose: boolean): ImportLogger {
  return {
    lines: ['AE Log:'],
    notes: [],
    errors: 0,
    warnings: 0,
    verbose: !!verbose,
    context: { comp: '', layer: '' },
    log: function (this: ImportLogger, msg: string) {
      var severity: 'error' | 'warning' | null = null;
      if (msg.indexOf('[ERROR]') !== -1 || msg.indexOf('FATAL') !== -1) {
        severity = 'error';
      } else if (msg.indexOf('[Warn]') !== -1 || msg.indexOf('[!]') !== -1 || msg.indexOf('Unsupported') !== -1 || msg.indexOf('FAILED') !== -1) {
        severity = 'warning';
      }
      if (severity === 'error') {
        this.errors++;
      } else if (severity === 'warning') {
        this.warnings++;
      }
      if (severity) {
        this.notes.push({
          severity: severity,
          comp: this.context.comp,
          layer: this.context.layer,
          message: msg.replace(/^\s+/, '').replace(/^\[(Warn|ERROR|!)\]\s*/, ''),
        });
      }
      this.lines.push(msg);
    },
  };
}

// Progress for the panel, and its Cancel: the panel cannot reach a running script, so it leaves a file that is checked between layers.
interface Progress {
  total: number;
  done: number;
  cancelFile: File | null;
  lastSent: number;
}

var progress: Progress | null = null;
const CANCELLED = 'BLITFRAME_IMPORT_CANCELLED';

function startProgress(total: number, cancelPath: string | undefined): void {
  progress = { total: total, done: 0, cancelFile: cancelPath ? new File(cancelPath) : null, lastSent: 0 };
}

function stepProgress(compName: string, layerName: string): void {
  if (!progress) {
    return;
  }
  progress.done += 1;
  if (progress.cancelFile && progress.cancelFile.exists) {
    throw new Error(CANCELLED);
  }
  var now = new Date().getTime();
  if (now - progress.lastSent > 150 || progress.done === progress.total) {
    progress.lastSent = now;
    dispatch('importProgress', { done: progress.done, total: progress.total, comp: compName, layer: layerName });
  }
}

function countLayers(data: Lottie): number {
  var total = data.layers ? data.layers.length : 0;
  if (data.assets) {
    for (var i = 0; i < data.assets.length; i++) {
      if (data.assets[i].layers) {
        total += data.assets[i].layers.length;
      }
    }
  }
  return total;
}

function matchEngineAlpha(item: AVItem, logger: ImportLogger): void {
  if (!(item instanceof FootageItem)) return;
  var source = item.mainSource;
  if (!source.hasAlpha) return;
  try {
    if (source.isStill) {
      source.alphaMode = AlphaMode.STRAIGHT;
    } else {
      source.alphaMode = AlphaMode.PREMULTIPLIED;
      source.premulColor = [0, 0, 0];
    }
  } catch (e) {
    logger.log('    [Warn] Alpha mode of ' + item.name + ' could not be set: ' + e.toString());
  }
}

export function importLottie(payload: ImportPayload): ImportResult {
  var logger = createImportLogger(!!payload.verbose);
  var started = new Date().getTime();
  var result: ImportResult = { ok: false, cancelled: false, compId: null, compName: null, folderId: null, layers: 0 };

  nativeGradientSeed = null;
  pendingStyles = [];
  expressionLayers = [];
  resetFontResolver(payload && payload.data && payload.data.fonts ? payload.data.fonts.list : null);

  var rootFolder: FolderItem | null = null;
  app.beginUndoGroup('Import Blitframe project');
  try {
    var data = payload.data;
    var assetsPath = payload.assetsPath;
    var project = app.project;

    logger.log('Starting import. Assets Path: ' + assetsPath);

    var frameRate = validFrameRate(data.fr, 60);

    startProgress(countLayers(data), payload.cancelPath);
    result.layers = progress ? progress.total : 0;
    var rootFolderName = (data.nm || 'Blitframe import') + ' ' + new Date().toTimeString().split(' ')[0];
    rootFolder = project.items.addFolder(rootFolderName);

    var assetMap: Record<string, AVItem> = {};

    // Precomp assets often lack w/h; the layer that references one (ty=0) carries them.
    var precompDims: Record<string, { w: number; h: number }> = {};
    var precompEnds: Record<string, number> = {};
    var scanLayersForDims = function (layers: Lottie[]) {
      if (!layers) return;
      for (var j = 0; j < layers.length; j++) {
        var l = layers[j];
        if (l.ty === 0 && l.refId && l.w && l.h && !precompDims[l.refId]) {
          precompDims[l.refId] = { w: l.w, h: l.h };
        }
        if (l.ty === 0 && l.refId && !l.tm && l.op !== undefined) {
          var sourceEnd = (l.op - (l.st || 0)) / Math.abs(l.sr || 1);
          if (!(precompEnds[l.refId] >= sourceEnd)) precompEnds[l.refId] = sourceEnd;
        }
      }
    };
    scanLayersForDims(data.layers);
    var i, asset;
    if (data.assets) {
      for (i = 0; i < data.assets.length; i++) {
        if (data.assets[i].layers) scanLayersForDims(data.assets[i].layers);
      }
    }

    // 1. Asset items: footage and empty precomps.
    if (data.assets) {
      logger.log('Found ' + data.assets.length + ' assets in JSON.');
      for (i = 0; i < data.assets.length; i++) {
        asset = data.assets[i];
        if (asset.p) {
          var candidates = [
            (asset.u || '') + asset.p,
            assetsPath + '/' + (asset.u || '') + asset.p,
            assetsPath + '/' + asset.p,
            assetsPath.replace(/\/images\/?$/, '') + '/' + (asset.u || '') + asset.p,
            assetsPath.replace(/\/images\/?$/, '') + '/assets/' + asset.p,
          ];

          var file = null;
          var foundPath = '';
          var c;
          for (c = 0; c < candidates.length; c++) {
            var f = new File(candidates[c]);
            if (f.exists) {
              file = f;
              foundPath = candidates[c];
              break;
            }
          }

          if (file && file.exists) {
            logger.log('  [Image ' + asset.id + '] Found at: ' + foundPath);
            var io = new ImportOptions(file);
            var importedFile = project.importFile(io) as AVItem;
            importedFile.parentFolder = rootFolder;
            matchEngineAlpha(importedFile, logger);
            assetMap[asset.id] = importedFile;
          } else {
            logger.log('  [Image ' + asset.id + '] FAILED to find file. Tried:');
            for (c = 0; c < candidates.length; c++) {
              logger.log('    - ' + candidates[c]);
            }
          }
        } else if (asset.layers) {
          // Precomp size: its own, then the referencing layer's, then the main comp's.
          var dims = precompDims[asset.id];
          var compW = asset.w || (dims ? dims.w : 0) || data.w || 1920;
          var compH = asset.h || (dims ? dims.h : 0) || data.h || 1080;
          var compFr = validFrameRate(asset.fr, frameRate);
          var precompName = asset.nm || asset.id;
          var maxOp = Math.max(asset.op || 0, precompEnds[asset.id] || 0);
          for (var li = 0; li < asset.layers.length; li++) {
            if (asset.layers[li].op > maxOp) maxOp = asset.layers[li].op;
          }
          var compDur = maxOp > 0 ? Math.min(maxOp / frameRate, MAX_COMP_SECONDS) : 10;
          logger.log('  [Precomp ' + asset.id + '] ' + precompName + ' (' + compW + 'x' + compH + ' @' + compFr + 'fps)');
          var newComp = project.items.addComp(precompName, compW, compH, 1, compDur, compFr);
          newComp.parentFolder = rootFolder;
          assetMap[asset.id] = newComp;
        }
      }
    } else {
      logger.log('No assets array in JSON.');
    }

    prepareGradientLayers(data, frameRate, logger, payload.seedPath);

    // 2. Fill the precomps.
    if (data.assets) {
      for (i = 0; i < data.assets.length; i++) {
        asset = data.assets[i];
        if (asset.layers) {
          var precomp = assetMap[asset.id] as CompItem;
          if (precomp) processLayers(precomp, asset.layers, assetMap, frameRate, logger, payload.seedPath);
        }
      }
    }

    // 3. The main comp.
    // Layer and key times count from frame 0, so the comp runs to op and ip only starts the work area.
    var duration = Math.min(data.op / frameRate, MAX_COMP_SECONDS);
    if (isNaN(duration) || duration <= 0) duration = 10;

    var compName = data.nm || 'Blitframe import';
    var mainComp = project.items.addComp(compName, data.w || 1920, data.h || 1080, 1, duration, frameRate);
    mainComp.parentFolder = rootFolder;
    if (data.ip > 0 && data.ip / frameRate < duration) {
      try {
        mainComp.workAreaStart = data.ip / frameRate;
        mainComp.workAreaDuration = duration - data.ip / frameRate;
      } catch (e) {
        // the work area stays the whole comp
      }
    }

    // 4. Fill it.
    processLayers(mainComp, data.layers, assetMap, frameRate, logger, payload.seedPath);
    discardGradientLayers();

    if (pendingStyles.length) {
      app.endUndoGroup();
      try {
        addLayerStyles(pendingStyles, logger);
      } finally {
        app.beginUndoGroup('Import Blitframe project');
      }
      setLayerStyles(pendingStyles, logger);
    }

    reportExpressionErrors(logger);

    mainComp.openInViewer();

    result.ok = true;
    result.compId = mainComp.id;
    result.compName = mainComp.name;
    result.folderId = rootFolder.id;
    return finishImport(logger, result, started, 'Import Complete.');
  } catch (e) {
    if (String(e.message) === CANCELLED) {
      result.cancelled = true;
      // Everything the import made lives in its folder; removing the folder removes the compositions and footage in it.
      try {
        if (rootFolder) {
          rootFolder.remove();
        }
      } catch (removeError) {
        // a folder AE will not remove is left for the person to delete
      }
      return finishImport(logger, result, started, 'Import cancelled.');
    }
    logger.log('FATAL ERROR: ' + e.toString() + (e.line !== undefined ? ' (line ' + e.line + ')' : ''));
    return finishImport(logger, result, started, 'Import failed.');
  } finally {
    discardGradientLayers();
    app.endUndoGroup();
  }
}

function reportGroupExpressionErrors(group: AeProperty, logger: ImportLogger): void {
  for (var i = 1; i <= group.numProperties; i++) {
    var prop = group.property(i);
    if (prop.propertyType !== PropertyType.PROPERTY) {
      reportGroupExpressionErrors(prop, logger);
      continue;
    }
    var message = '';
    try {
      if (prop.canSetExpression && prop.expression !== '') message = prop.expressionError;
    } catch (e) {
      continue;
    }
    if (message) logger.log('  [Warn] Expression on ' + prop.name + ' does not work in After Effects: ' + message.replace(/\s+/g, ' '));
  }
}

function reportExpressionErrors(logger: ImportLogger): void {
  for (var i = 0; i < expressionLayers.length; i++) {
    try {
      logger.context = { comp: expressionLayers[i].containingComp.name, layer: expressionLayers[i].name };
      reportGroupExpressionErrors(expressionLayers[i], logger);
    } catch (e) {
      continue;
    }
  }
}

// The full log goes to the temp folder; the panel gets the problems, by layer, and offers the log on request.
function finishImport(logger: ImportLogger, result: ImportResult, started: number, outcome: string): ImportResult {
  progress = null;
  result.seconds = (new Date().getTime() - started) / 1000;
  result.errors = logger.errors;
  result.warnings = logger.warnings;
  result.notes = logger.notes;
  result.outcome = outcome;
  var logFile = new File(Folder.temp.fsName + '/blitframe-import.log');
  logFile.encoding = 'UTF-8';
  if (logFile.open('w')) {
    logFile.write(logger.lines.join('\n') + '\n\n' + outcome + '\nerrors=' + logger.errors + '  warnings=' + logger.warnings + '\n');
    logFile.close();
    result.logPath = logFile.fsName;
  }
  return result;
}

interface CreatedLayer {
  aeLayer: AeLayer;
  data: Lottie;
  shapeContentsReady: boolean;
  hasExpressions: boolean;
}

// Three passes, because parenting must happen before transforms (CEP_GOTCHAS.md #1): create every layer, then parent them by ind, then
// apply transforms and everything else.
function processLayers(
  comp: CompItem,
  layers: Lottie[],
  assetMap: Record<string, AVItem>,
  frameRate: number,
  logger: ImportLogger,
  seedPath: string,
): void {
  if (!layers) return;

  layers = orderLayersByInd(layers);
  frameRate = validFrameRate(frameRate, comp.frameRate);

  var layerByIndex: { [key: number]: AeLayer } = {};
  var created: CreatedLayer[] = [];
  var layerData, aeLayer, p;

  for (var i = layers.length - 1; i >= 0; i--) {
    layerData = layers[i];
    aeLayer = null;
    var shapeContentsReady = false;
    var expressionsBefore = countExpressions();
    if (logger && logger.context) {
      logger.context.comp = comp.name;
      logger.context.layer = layerData.nm || 'Layer ' + i;
    }

    if (layerData.ty === 4 && shapesContainGradient(layerData.shapes)) {
      aeLayer = importGradientShapeLayer(comp, layerData, frameRate, logger, seedPath);
      shapeContentsReady = aeLayer !== null;
    }
    if (!aeLayer) aeLayer = createLayer(comp, layerData, assetMap, logger);

    if (aeLayer) {
      if (layerData.ddd === 1 && layerData.ty !== 13) {
        aeLayer.threeDLayer = true;
      }
      aeLayer.name = layerData.nm || 'Layer ' + i;
      if (layerData.ind !== undefined) layerByIndex[layerData.ind] = aeLayer;
      created.push({
        aeLayer: aeLayer,
        data: layerData,
        shapeContentsReady: shapeContentsReady,
        hasExpressions: countExpressions() > expressionsBefore,
      });
    }
  }

  for (p = 0; p < created.length; p++) {
    layerData = created[p].data;
    aeLayer = created[p].aeLayer;
    if (layerData.parent !== undefined && layerData.ind !== undefined) {
      var parent = layerByIndex[layerData.parent];
      if (parent) {
        try {
          aeLayer.parent = parent;
        } catch (e) {
          if (logger) logger.log('  [Warn] Parenting failed: ' + (layerData.nm || layerData.ind) + ' -> ' + layerData.parent + ': ' + e.toString());
        }
      }
    }
  }

  if (progress) {
    progress.done += layers.length - created.length;
  }

  for (p = 0; p < created.length; p++) {
    var layerName = created[p].data.nm || String(created[p].data.ind);
    if (logger && logger.context) {
      logger.context.comp = comp.name;
      logger.context.layer = layerName;
    }
    stepProgress(comp.name, layerName);
    expressionsBefore = countExpressions();
    try {
      var matteIndex = matteSourceIndex(layers, created[p].data);
      var matteLayer = (matteIndex !== undefined && layerByIndex[matteIndex]) || null;
      applyLayerProperties(created[p].aeLayer, created[p].data, frameRate, logger, matteLayer, created[p].shapeContentsReady);
    } catch (e) {
      if (logger) {
        logger.log(
          "  [ERROR] Layer '" +
            (created[p].data.nm || created[p].data.ind) +
            "' in '" +
            comp.name +
            "' failed: " +
            e.toString() +
            (e.line !== undefined ? ' (line ' + e.line + ')' : ''),
        );
      }
    }
    if (created[p].hasExpressions || countExpressions() > expressionsBefore) expressionLayers.push(created[p].aeLayer);
  }
}

// One AE layer for its Lottie type, or null when the type is unsupported or a referenced asset is missing.
// Types: 0 precomp, 1 solid, 2 image, 3 null, 4 shape, 5 text, 6 audio, 9 video, 13 camera, 16 3D model.
function createLayer(comp: CompItem, layerData: Lottie, assetMap: Record<string, AVItem>, logger: ImportLogger | null): AeLayer {
  switch (layerData.ty) {
    case 0:
      return assetMap[layerData.refId] ? comp.layers.add(assetMap[layerData.refId]) : null;
    case 1: {
      var color = hexToRgb(layerData.sc || '#ffffff');
      var w = layerData.sw || comp.width;
      var h = layerData.sh || comp.height;
      return comp.layers.addSolid(color, layerData.nm || 'Solid', w, h, 1);
    }
    case 2:
      return assetMap[layerData.refId] ? comp.layers.add(assetMap[layerData.refId]) : null;
    case 3:
      if (layerData.sw && layerData.sh) {
        var adjustment = comp.layers.addSolid([1, 1, 1], layerData.nm || 'Adjustment Layer', layerData.sw, layerData.sh, 1);
        adjustment.adjustmentLayer = true;
        return adjustment;
      }
      return comp.layers.addNull();
    case 9:
      return assetMap[layerData.refId] ? comp.layers.add(assetMap[layerData.refId]) : null;
    // Audio (6) and 3D models (16, a .glb or .gltf file; After Effects 24 and later import them) are footage layers like video.
    case 6:
    case 16:
      return assetMap[layerData.refId] ? comp.layers.add(assetMap[layerData.refId]) : null;
    case 4:
      return comp.layers.addShape();
    case 5:
      return addTextLayer(comp, layerData, logger);
    case 13: {
      var camera = comp.layers.addCamera(layerData.nm || 'Camera', [comp.width / 2, comp.height / 2]);
      camera.autoOrient = layerData.ks && layerData.ks.a ? AutoOrientType.CAMERA_OR_POINT_OF_INTEREST : AutoOrientType.NO_AUTO_ORIENT;
      return camera;
    }
    default:
      if (logger) logger.log('  [Layer] Unsupported type ty=' + layerData.ty);
      return null;
  }
}

// Everything per layer (transforms, timing, visibility, blend, matte, masks, shapes, effects), in pass 3, after parenting.
function applyLayerProperties(
  aeLayer: AeLayer,
  layerData: Lottie,
  frameRate: number,
  logger: ImportLogger | null,
  matteLayer: AeLayer,
  shapeContentsReady: boolean,
): void {
  // Time stretch (sr, 1 = 100%) also rescales keyframes, so it goes before any of them.
  if (layerData.sr !== undefined && layerData.sr !== 1) {
    try {
      aeLayer.stretch = layerData.sr * 100;
    } catch (e) {
      if (logger) logger.log('  [Warn] Time stretch could not be set: ' + e.toString());
    }
  }

  if (layerData.ao === 1) {
    try {
      aeLayer.autoOrient = AutoOrientType.ALONG_PATH;
    } catch (e) {
      // auto-orient stays off
    }
  }

  if (typeof layerData.cm === 'string') {
    try {
      aeLayer.comment = layerData.cm;
    } catch (e) {
      // the comment is informational
    }
  }

  // Collapse transformations / continuously rasterize (ct). Set both ways: a new shape layer has it on, the data may have it off.
  try {
    if (aeLayer.canSetCollapseTransformation) {
      aeLayer.collapseTransformation = layerData.ct === 1 || layerData.cp === true || layerData.cp === 1;
    }
  } catch (e) {
    // the switch stays as AE made it
  }

  if (layerData.mb === true || layerData.mb === 1) {
    try {
      aeLayer.motionBlur = false;
    } catch (e) {
      // a layer without the switch has no motion blur to turn off
    }
    if (logger) logger.log('  [Warn] Motion blur is not rendered by Blitframe; imported switched off');
  }

  // startTime before transforms: setting it shifts existing keyframes (CEP_GOTCHAS.md #2).
  if (layerData.st !== undefined) {
    try {
      aeLayer.startTime = layerData.st / frameRate;
    } catch (e) {
      // the layer starts at 0
    }
  }

  if (layerData.ks) applyTransform(aeLayer, layerData.ks, frameRate, logger);

  if (layerData.ty === 13 && layerData.pe) {
    applyTransformProp(aeLayer.property('ADBE Camera Options Group').property('ADBE Camera Zoom'), layerData.pe, 'Camera Zoom', frameRate, logger);
  }

  // Time remap (precomps and footage): its values are source seconds, its key times comp frames. AE adds two keys when it is switched
  // on, so they go first; it also has to be on before the out point is set, or a layer cannot outlast its footage.
  if (layerData.tm && aeLayer.canSetTimeRemapEnabled) {
    try {
      aeLayer.timeRemapEnabled = true;
      var remap = aeLayer.property('ADBE Time Remapping');
      // Removing every key hides the property, so the new keys go on first and only then do AE's two default keys go.
      var defaultTimes = [];
      for (var dk = 1; dk <= remap.numKeys; dk++) {
        defaultTimes.push(remap.keyTime(dk));
      }
      if (layerData.tm.a === 1) {
        applyProperty(remap, layerData.tm, frameRate, logger);
        var newTimes: { [key: number]: boolean } = {};
        for (var nk = 0; nk < layerData.tm.k.length; nk++) {
          if (layerData.tm.k[nk].t !== undefined) {
            newTimes[Math.round(layerData.tm.k[nk].t * 1000)] = true;
          }
        }
        for (var rk = defaultTimes.length - 1; rk >= 0; rk--) {
          if (!newTimes[Math.round(defaultTimes[rk] * frameRate * 1000)]) {
            var at = keyIndexAtTime(remap, defaultTimes[rk]);
            if (at > 0) {
              remap.removeKey(at);
            }
          }
        }
      } else {
        var still = Array.isArray(layerData.tm.k) ? layerData.tm.k[0] : layerData.tm.k;
        for (var sk = 1; sk <= remap.numKeys; sk++) {
          remap.setValueAtKey(sk, still);
        }
      }
    } catch (e) {
      if (logger) logger.log('  [Warn] Time remap could not be set: ' + e.toString());
    }
  }

  // outPoint before inPoint avoids constraint violations; set again after inPoint, which can move it.
  if (layerData.op !== undefined) {
    try {
      aeLayer.outPoint = layerData.op / frameRate;
    } catch (e) {
      // the layer keeps AE's out point
    }
  }
  if (layerData.ip !== undefined) {
    try {
      aeLayer.inPoint = layerData.ip / frameRate;
    } catch (e) {
      // the layer keeps AE's in point
    }
  }
  if (layerData.op !== undefined) {
    try {
      aeLayer.outPoint = layerData.op / frameRate;
    } catch (e) {
      // the layer keeps AE's out point
    }
  }

  if (layerData.hd === true) aeLayer.enabled = false;

  if (layerData.bm !== undefined && layerData.bm !== 0) {
    aeLayer.blendingMode = mapBlendMode(layerData.bm);
  }

  if (layerData.put === 1) {
    try {
      aeLayer.preserveTransparency = true;
    } catch (e) {
      if (logger) logger.log('  [Warn] Preserve underlying transparency could not be set: ' + e.toString());
    }
  }

  if (layerData.tt !== undefined && layerData.tt > 0) {
    if (layerData.tp !== undefined && !matteLayer && logger) {
      logger.log('  [Warn] Track Matte source ind=' + layerData.tp + ' not found for ' + aeLayer.name);
    }
    applyTrackMatte(aeLayer, layerData.tt, matteLayer, logger);
  }

  if (layerData.masksProperties && layerData.masksProperties.length > 0) {
    applyMasks(aeLayer, layerData.masksProperties, frameRate, logger);
  }

  // Text on a path: t.p.m is the mask (0-based) the text follows; the masks exist by now. Mirrors textHelper.exportTextPathData.
  if (layerData.ty === 5 && layerData.t && layerData.t.p && layerData.t.p.m !== undefined) {
    try {
      var tp = layerData.t.p;
      var pathOptions = aeLayer.property('ADBE Text Properties').property('ADBE Text Path Options');
      pathOptions.property('ADBE Text Path').setValue(tp.m + 1);
      applyProperty(pathOptions.property('ADBE Text Reverse Path'), tp.r, frameRate, logger);
      applyProperty(pathOptions.property('ADBE Text Perpendicular To Path'), tp.p, frameRate, logger);
      applyProperty(pathOptions.property('ADBE Text Force Align Path'), tp.a, frameRate, logger);
      applyProperty(pathOptions.property('ADBE Text First Margin'), tp.f, frameRate, logger);
      applyProperty(pathOptions.property('ADBE Text Last Margin'), tp.l, frameRate, logger);
    } catch (e) {
      if (logger) logger.log('  [Warn] Text path could not be set: ' + e.toString());
    }
  }

  if (layerData.ty === 5 && layerData.t && layerData.t.d && layerData.t.d.k && layerData.t.d.k.length > 1) {
    applyTextKeyframes(aeLayer, layerData.t.d.k, frameRate, logger);
  }

  // Text More Options: anchor point grouping (g) and grouping alignment (a). Mirrors textHelper.exportMoreOptionsData.
  if (layerData.ty === 5 && layerData.t && layerData.t.m) {
    try {
      var more = aeLayer.property('ADBE Text Properties').property('ADBE Text More Options');
      if (layerData.t.m.g !== undefined) more.property('ADBE Text Anchor Point Option').setValue(layerData.t.m.g);
      if (layerData.t.m.a) applyProperty(more.property('ADBE Text Anchor Point Align'), layerData.t.m.a, frameRate, logger);
      if (layerData.t.m.pc3d) aeLayer.threeDPerChar = true;
    } catch (e) {
      if (logger) logger.log('  [Warn] Text more options could not be set: ' + e.toString());
    }
  }

  if (layerData.ty === 5 && layerData.t && layerData.t.a && layerData.t.a.length > 0) {
    buildTextAnimators(aeLayer, layerData.t.a, frameRate, logger);
  }

  if (layerData.ty === 4 && layerData.shapes && !shapeContentsReady) {
    buildShapes(aeLayer.property('ADBE Root Vectors Group'), layerData.shapes, frameRate, logger);
  }

  if (layerData.ef && layerData.ef.length > 0) {
    applyEffects(aeLayer, layerData.ef, frameRate, logger);
  }

  if (layerData.sy && layerData.sy.length > 0) {
    pendingStyles.push({ aeLayer: aeLayer, styles: layerData.sy, frameRate: frameRate });
  }
}
