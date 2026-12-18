(function () {
  var dir = new File($.fileName).parent.fsName.replace(/\\/g, '/');

  function read(path) {
    var f = new File(path);
    f.encoding = 'UTF-8';
    if (!f.open('r')) throw new Error('Cannot read ' + path);
    var text = f.read();
    f.close();
    return text;
  }

  function write(path, text) {
    var f = new File(path);
    f.encoding = 'UTF-8';
    f.open('w');
    f.write(text);
    f.close();
  }

  function attempt(fn, fallback) {
    try {
      return fn();
    } catch (e) {
      return fallback;
    }
  }

  function hasExpression(p) {
    try {
      return p.canSetExpression && p.expression !== '';
    } catch (e) {
      return false;
    }
  }

  function walk(group, stats, shapes) {
    for (var i = 1; i <= group.numProperties; i++) {
      var p = group.property(i);
      if (p.propertyType === PropertyType.PROPERTY) {
        if (p.numKeys > 0) {
          stats.animated++;
          stats.keys += p.numKeys;
        }
        if (hasExpression(p)) {
          stats.expressions++;
          if (p.expressionError) stats.expressionErrors.push(p.name + ': ' + p.expressionError);
        }
        continue;
      }
      if (shapes) {
        var mn = p.matchName;
        if (/^ADBE Vector (Group$|Shape - |Graphic - |Filter - )/.test(mn)) shapes[mn] = (shapes[mn] || 0) + 1;
        if (mn === 'ADBE Vector Materials Group') continue;
      }
      walk(p, stats, shapes);
    }
  }

  function plain(v) {
    if (typeof v === 'number') return Math.round(v * 10000) / 10000;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v && v.vertices !== undefined) {
      var flat = [];
      for (var i = 0; i < v.vertices.length; i++) flat.push(plain(v.vertices[i]));
      return flat;
    }
    if (v && v.length !== undefined && typeof v !== 'string') {
      var out = [];
      for (var j = 0; j < v.length; j++) out.push(plain(v[j]));
      return out;
    }
    return null;
  }

  function dump(p) {
    return attempt(function () {
      var type = p.propertyValueType;
      if (type === PropertyValueType.NO_VALUE || type === PropertyValueType.CUSTOM_VALUE || type === PropertyValueType.TEXT_DOCUMENT) return null;
      if (p.numKeys > 0) {
        var keys = [];
        var step = Math.max(1, Math.ceil(p.numKeys / 12));
        for (var k = 1; k <= p.numKeys; k += step) keys.push([p.keyTime(k), plain(p.keyValue(k))]);
        if (type === PropertyValueType.SHAPE) return { keys: keys };
        var between = [];
        for (var m = 1; m < p.numKeys; m += step) {
          var from = p.keyTime(m);
          var span = p.keyTime(m + 1) - from;
          for (var f = 1; f <= 3; f++) between.push([from + (span * f) / 4, plain(p.valueAtTime(from + (span * f) / 4, true))]);
        }
        return { keys: keys, between: between };
      }
      return { value: plain(p.valueAtTime(0, true)) };
    }, null);
  }

  function dumpGroup(group) {
    var out = {};
    for (var i = 1; i <= group.numProperties; i++) {
      var p = group.property(i);
      if (p.propertyType === PropertyType.PROPERTY) out[p.matchName] = dump(p);
    }
    return out;
  }

  function dumpShapes(group, out) {
    for (var i = 1; i <= group.numProperties; i++) {
      var p = group.property(i);
      if (p.propertyType === PropertyType.PROPERTY) continue;
      var mn = p.matchName;
      if (mn === 'ADBE Vector Materials Group') continue;
      if (/^ADBE Vector (Shape - |Graphic - |Filter - |Transform Group$)/.test(mn)) out.push([mn, dumpGroup(p)]);
      else dumpShapes(p, out);
    }
  }

  function dumpValues(layer) {
    var out = { transform: {}, effects: [], shapes: [], masks: [], styles: {}, doc: null };
    var i, j, g, e, list;
    g = layer.property('ADBE Transform Group');
    if (g) out.transform = dumpGroup(g);
    g = layer.property('ADBE Effect Parade');
    for (i = 1; g && i <= g.numProperties; i++) {
      e = g.property(i);
      list = [];
      for (j = 1; j <= e.numProperties; j++) list.push([e.property(j).matchName, e.property(j).name, dump(e.property(j))]);
      out.effects.push(list);
    }
    g = layer.property('ADBE Root Vectors Group');
    if (g) dumpShapes(g, out.shapes);
    g = layer.property('ADBE Mask Parade');
    for (i = 1; g && i <= g.numProperties; i++) {
      e = dumpGroup(g.property(i));
      e.inverted = g.property(i).inverted;
      out.masks.push(e);
    }
    g = layer.property('ADBE Layer Styles');
    for (i = 1; g && i <= g.numProperties; i++) {
      e = g.property(i);
      if (e.propertyType === PropertyType.PROPERTY || !e.enabled) continue;
      list = dumpGroup(e);
      for (j in list) if (list.hasOwnProperty(j)) out.styles[j] = list[j];
    }
    g = layer.property('ADBE Text Properties');
    if (g) {
      var doc = g.property('ADBE Text Document').numKeys ? g.property('ADBE Text Document').keyValue(1) : g.property('ADBE Text Document').value;
      out.doc = {};
      out.animators = [];
      var animators = g.property('ADBE Text Animators');
      for (i = 1; animators && i <= animators.numProperties; i++) {
        e = { props: dumpGroup(animators.property(i).property('ADBE Text Animator Properties')), selectors: [] };
        var selectors = animators.property(i).property('ADBE Text Selectors');
        for (j = 1; j <= selectors.numProperties; j++) {
          list = dumpGroup(selectors.property(j));
          var advanced = selectors.property(j).property('ADBE Text Range Advanced');
          var more = advanced ? dumpGroup(advanced) : {};
          for (var key in more) if (more.hasOwnProperty(key)) list[key] = more[key];
          e.selectors.push(list);
        }
        out.animators.push(e);
      }
      list = ['fontSize', 'tracking', 'leading', 'baselineShift', 'fillColor', 'strokeColor', 'strokeWidth'];
      for (i = 0; i < list.length; i++) {
        out.doc[list[i]] = attempt(function () {
          return plain(doc[list[i]]);
        }, null);
      }
    }
    return out;
  }

  function describeLayer(layer) {
    var out = { name: layer.name, type: layer.matchName, enabled: layer.enabled, inPoint: layer.inPoint, outPoint: layer.outPoint };
    out.threeD = attempt(function () {
      return layer.threeDLayer;
    }, false);
    out.motionBlur = attempt(function () {
      return layer.motionBlur;
    }, false);
    out.audio = attempt(function () {
      return layer.hasAudio && layer.audioEnabled;
    }, false);
    out.blend = attempt(function () {
      return String(layer.blendingMode);
    }, '');
    out.normal = attempt(function () {
      return layer.blendingMode === BlendingMode.NORMAL;
    }, true);
    out.parent = layer.parent ? layer.parent.name : null;
    out.matteLayer = attempt(function () {
      return layer.trackMatteLayer ? layer.trackMatteLayer.name : null;
    }, null);
    out.matte = attempt(function () {
      return layer.hasTrackMatte;
    }, false);
    out.timeRemap = attempt(function () {
      return layer.timeRemapEnabled;
    }, false);
    out.effects = [];
    out.masks = [];
    out.styles = [];
    out.shapes = {};
    out.adjustment = attempt(function () {
      return layer.adjustmentLayer;
    }, false);
    out.preserve = attempt(function () {
      return layer.preserveTransparency;
    }, false);
    var stats = { animated: 0, keys: 0, expressions: 0, expressionErrors: [] };
    var i, g;
    g = layer.property('ADBE Transform Group');
    if (g) walk(g, stats, null);
    g = layer.property('ADBE Effect Parade');
    if (g) {
      for (i = 1; i <= g.numProperties; i++) out.effects.push({ mn: g.property(i).matchName, on: g.property(i).enabled });
      walk(g, stats, null);
    }
    g = layer.property('ADBE Mask Parade');
    if (g) {
      for (i = 1; i <= g.numProperties; i++) out.masks.push(String(g.property(i).maskMode));
      walk(g, stats, null);
    }
    g = layer.property('ADBE Root Vectors Group');
    if (g) walk(g, stats, out.shapes);
    g = layer.property('ADBE Layer Styles');
    if (
      g &&
      attempt(function () {
        return g.enabled;
      }, false)
    ) {
      for (i = 1; i <= g.numProperties; i++) {
        var s = g.property(i);
        if (s.propertyType !== PropertyType.PROPERTY && s.matchName !== 'ADBE Blend Options Group' && s.enabled) out.styles.push(s.matchName);
      }
    }
    g = layer.property('ADBE Text Properties');
    if (g) {
      var animators = g.property('ADBE Text Animators');
      out.animators = animators ? animators.numProperties : 0;
      if (animators) walk(animators, stats, null);
      out.selectors = [];
      for (i = 1; i <= out.animators; i++) out.selectors.push(animators.property(i).property('ADBE Text Selectors').numProperties);
      out.textKeys = g.property('ADBE Text Document').numKeys;
      var doc = g.property('ADBE Text Document').value;
      out.font = attempt(function () {
        return doc.font;
      }, '');
      out.text = attempt(function () {
        return doc.text;
      }, '');
    }
    out.stats = stats;
    out.values = attempt(function () {
      return dumpValues(layer);
    }, null);
    return out;
  }

  function audit(folder) {
    var comps = [];
    for (var i = 1; i <= folder.numItems; i++) {
      if (folder.item(i) instanceof CompItem) comps.push(folder.item(i));
    }
    comps.sort(function (a, b) {
      return a.id - b.id;
    });
    var out = [];
    for (var c = 0; c < comps.length; c++) {
      var layers = [];
      for (var l = 1; l <= comps[c].numLayers; l++) layers.push(describeLayer(comps[c].layer(l)));
      out.push({ name: comps[c].name, fps: comps[c].frameRate, duration: comps[c].duration, motionBlur: comps[c].motionBlur, layers: layers });
    }
    return out;
  }

  function render(comp, job) {
    var queue = app.project.renderQueue;
    var paused = [];
    for (var i = 1; i <= queue.numItems; i++) {
      if (queue.item(i).status === RQItemStatus.QUEUED) {
        queue.item(i).render = false;
        paused.push(queue.item(i));
      }
    }
    var item = queue.items.add(comp);
    try {
      item.applyTemplate('Best Settings');
      item.setSettings({ 'Motion Blur': 'Off for All Layers' });
      item.timeSpanStart = 0;
      item.timeSpanDuration = comp.duration;
      var module = item.outputModule(1);
      module.applyTemplate(job.template);
      var file = new File(job.output);
      if (file.exists) file.remove();
      module.file = file;
      queue.render();
      return item.status === RQItemStatus.DONE ? 'done' : 'status ' + item.status;
    } finally {
      item.remove();
      for (var p = 0; p < paused.length; p++) paused[p].render = true;
    }
  }

  function freeMemory() {
    attempt(function () {
      app.purge(PurgeTarget.ALL_CACHES);
      app.purge(PurgeTarget.UNDO_CACHES);
    });
  }

  function removeFolders(name) {
    for (var i = app.project.numItems; i >= 1; i--) {
      if (i > app.project.numItems) continue;
      var old = app.project.item(i);
      if (old instanceof FolderItem && old.name === name) old.remove();
    }
  }

  var job = eval('(' + read(dir + '/job.json') + ')');
  var result = { ok: false, stage: 'start' };
  app.beginSuppressDialogs();
  try {
    var open = app.project.file ? decodeURI(app.project.file.name) : 'an unsaved project';
    if (open !== job.projectName) throw new Error('Open ' + job.projectName + ' first; After Effects has ' + open);
    freeMemory();
    var started = new Date().getTime();
    var comp = null;
    var folder = null;
    $.evalFile(new File(job.host));
    if (job.importData) {
      result.stage = 'import';
      removeFolders(job.folderName);
      var payload = {
        data: eval('(' + read(job.data) + ')'),
        assetsPath: job.assetsPath,
        seedPath: job.seedPath,
        verbose: false,
        cancelPath: dir + '/cancel',
      };
      result.imported = $[job.hostId].importProject(payload);
      if (result.imported.logPath) new File(result.imported.logPath).copy(new File(job.log));
      if (!result.imported.ok) throw new Error(result.imported.outcome);
      comp = app.project.itemByID(result.imported.compId);
      folder = app.project.itemByID(result.imported.folderId);
      folder.name = job.folderName;
      result.importMs = new Date().getTime() - started;
      result.stage = 'audit';
      result.comps = audit(folder);
    } else {
      for (var f = 1; f <= app.project.numItems; f++) {
        if (app.project.item(f) instanceof FolderItem && app.project.item(f).name === job.folderName) folder = app.project.item(f);
      }
      if (!folder) throw new Error('Not imported yet: ' + job.folderName);
      for (var n = 1; n <= folder.numItems; n++) {
        if (folder.item(n) instanceof CompItem && (!comp || folder.item(n).id > comp.id)) comp = folder.item(n);
      }
      if (job.audit) {
        result.stage = 'audit';
        result.comps = audit(folder);
      }
    }
    freeMemory();
    if (job.output) {
      result.stage = 'render';
      started = new Date().getTime();
      result.render = render(comp, job);
      result.renderMs = new Date().getTime() - started;
      if (result.render !== 'done') throw new Error('Render queue: ' + result.render);
    }
    result.stage = 'save';
    app.project.save();
    freeMemory();
    result.stage = 'finished';
    result.ok = true;
  } catch (e) {
    result.error = e.toString() + (e.line !== undefined ? ' (line ' + e.line + ')' : '');
  }
  app.endSuppressDialogs(false);
  write(job.result + '.part', JSON.stringify(result));
  new File(job.result + '.part').rename(new File(job.result).name);
})();
