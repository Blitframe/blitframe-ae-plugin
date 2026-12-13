import type { CompositionInfo, CompositionList, ExportCheck, InstalledFonts, ProjectFile, ProjectItems } from '../shared/bridge';

// What the panel asks After Effects for besides an export or an import.

function activeComp(): CompItem | null {
  var item = app.project ? app.project.activeItem : null;
  return item instanceof CompItem ? item : null;
}

function findComp(id: number): CompItem | null {
  for (var i = 1; i <= app.project.numItems; i += 1) {
    var item = app.project.item(i);
    if (item instanceof CompItem && item.id === id) {
      return item;
    }
  }
  return null;
}

// The newest composition of that name wins, since an import adds one beside any older copy.
function findCompByName(name: string): CompItem | null {
  var found: CompItem | null = null;
  for (var i = 1; i <= app.project.numItems; i += 1) {
    var item = app.project.item(i);
    if (item instanceof CompItem && item.name === name && (!found || item.id > found.id)) {
      found = item;
    }
  }
  return found;
}

// The root folder belongs to this open document. Its handle survives the first Save, unlike the file path.
var documentRoot: FolderItem;
var documentId = '';

function projectItems<T>(list: T[]): ProjectItems<T> {
  if (!app.project) {
    return { project: null, projectFolder: null, activeId: null, itemCount: 0, items: list };
  }
  // AE invalidates the previous project's root on close. Even comparing that handle throws.
  var root = app.project.rootFolder;
  if (!documentId || !isValid(documentRoot) || documentRoot !== root) {
    documentRoot = root;
    documentId = new Date().getTime() + '-' + Math.random();
  }
  var active = activeComp();
  var file = app.project.file;
  return {
    documentId: documentId,
    project: file ? file.displayName : null,
    projectFolder: file ? file.parent.fsName : null,
    activeId: active ? active.id : null,
    itemCount: app.project.numItems,
    items: list,
  };
}

export function compositions(first: number, count: number): CompositionList {
  var result = projectItems<CompositionInfo>([]);
  var end = Math.min(result.itemCount, first + count - 1);
  for (var i = first; i <= end; i += 1) {
    var item = app.project.item(i);
    if (item instanceof CompItem) {
      result.items.push({
        id: item.id,
        name: item.name,
        width: item.width,
        height: item.height,
        frameRate: item.frameRate,
        duration: item.duration,
        layers: item.numLayers,
        folder: item.parentFolder && item.parentFolder !== app.project.rootFolder ? item.parentFolder.name : '',
        nested: item.usedIn.length > 0,
      });
    }
  }
  return result;
}

// Read source files on demand, including footage that no composition uses.
export function projectFiles(first: number, count: number): ProjectItems<ProjectFile> {
  var result = projectItems<ProjectFile>([]);
  var end = Math.min(result.itemCount, first + count - 1);
  for (var i = first; i <= end; i += 1) {
    var item = app.project.item(i);
    if (!(item instanceof FootageItem) || item.footageMissing) continue;
    var file = item.file;
    if (!file || !file.exists) continue;
    var folder = item.parentFolder;
    result.items.push({
      name: item.name,
      path: file.fsName,
      folder: folder && folder !== app.project.rootFolder ? folder.name : '',
      width: item.width,
      height: item.height,
      duration: item.mainSource.isStill ? 0 : item.duration,
    });
  }
  return result;
}

export function openComposition(id: number): boolean {
  var comp = findComp(id);
  if (comp) {
    comp.openInViewer();
  }
  return !!comp;
}

// A frame as After Effects draws it, at the composition's current time unless a time is given, for the preview and the chat's agent.
export function previewFrame(id: number, path: string, time?: number): boolean {
  var comp = findComp(id);
  if (!comp) {
    return false;
  }
  comp.saveFrameToPng(typeof time === 'number' ? time : comp.time, new File(path));
  return true;
}

// An export finding names its composition and the layer's index there, an import note the layer's name; the layer is selected in an
// open timeline so it can be fixed.
export function selectLayer(compName: string, layer: number | string): boolean {
  var comp = findCompByName(compName);
  if (!comp) {
    return false;
  }
  var target: Layer | null = null;
  var i;
  if (typeof layer === 'number') {
    target = layer >= 1 && layer <= comp.numLayers ? comp.layer(layer) : null;
  } else {
    for (i = 1; i <= comp.numLayers; i += 1) {
      if (comp.layer(i).name === layer) {
        target = comp.layer(i);
        break;
      }
    }
  }
  if (!target) {
    return false;
  }
  comp.openInViewer();
  for (i = 1; i <= comp.numLayers; i += 1) {
    comp.layer(i).selected = false;
  }
  target.selected = true;
  return true;
}

// app.fonts arrived in After Effects 24.0; before it the panel cannot tell which fonts are missing and says so.
export function installedFonts(requested: string[]): InstalledFonts {
  if (!app.fonts || !app.fonts.getFontsByPostScriptName) {
    return { known: false, names: [] };
  }
  var names: string[] = [];
  for (var i = 0; i < requested.length; i += 1) {
    var faces = app.fonts.getFontsByPostScriptName(requested[i]);
    if (!faces) continue;
    for (var j = 0; j < faces.length; j += 1) {
      if (!faces[j].isSubstitute) {
        names.push(requested[i]);
        break;
      }
    }
  }
  return { known: true, names: names };
}

function countGradients(group: PropertyGroup): number {
  var n = 0;
  for (var i = 1; i <= group.numProperties; i += 1) {
    var p = group.property(i);
    if (p.matchName === 'ADBE Vector Graphic - G-Fill' || p.matchName === 'ADBE Vector Graphic - G-Stroke') {
      n += 1;
    } else if (p.propertyType !== PropertyType.PROPERTY) {
      n += countGradients(p as PropertyGroup);
    }
  }
  return n;
}

// The exporter reads gradient colour stops from the project file as last saved (ProjectParser.jsx): After Effects gives scripts no
// other way to them. So an export of a composition with gradients needs the project saved, with no unsaved changes.
export function exportCheck(id: number): ExportCheck {
  var gradients = 0;
  var seen: { [key: number]: boolean } = {};
  var walk = function (c: CompItem | null) {
    if (!c || seen[c.id]) {
      return;
    }
    seen[c.id] = true;
    for (var i = 1; i <= c.numLayers; i += 1) {
      var layer = c.layer(i);
      if (layer instanceof ShapeLayer) {
        gradients += countGradients(layer.property('ADBE Root Vectors Group') as PropertyGroup);
      } else if ((layer as AVLayer).source instanceof CompItem) {
        walk((layer as AVLayer).source as CompItem);
      }
    }
  };
  walk(findComp(id));
  return { saved: !!app.project.file, dirty: !!app.project.dirty, gradients: gradients };
}

// Saves where the project already lives; an unsaved project gets After Effects' own Save As dialog. Answers whether it is saved now.
export function saveProject(): boolean {
  if (app.project.file) {
    app.project.save();
  } else {
    app.project.saveWithDialog();
  }
  return !!app.project.file && !app.project.dirty;
}

// Everything an import made is in its own folder in the Project panel. One undo step does not always cover an import (a gradient
// layer is built through a project import of its own), so the panel offers this instead.
export function removeImport(folderId: number): boolean {
  for (var i = 1; i <= app.project.numItems; i += 1) {
    var item = app.project.item(i);
    if (item instanceof FolderItem && item.id === folderId) {
      app.beginUndoGroup('Remove Blitframe import');
      item.remove();
      app.endUndoGroup();
      return true;
    }
  }
  return false;
}

function findFolder(id: number): FolderItem | null {
  for (var i = 1; i <= app.project.numItems; i += 1) {
    var item = app.project.item(i);
    if (item instanceof FolderItem && item.id === id) {
      return item;
    }
  }
  return null;
}

function within(item: Item, folder: FolderItem): boolean {
  for (var f = item.parentFolder; f && f.id !== app.project.rootFolder.id; f = f.parentFolder) {
    if (f.id === folder.id) {
      return true;
    }
  }
  return false;
}

// Whether a composition outside the folder uses anything in it other than the composition being replaced.
function usedOutside(folder: FolderItem, skipId: number): boolean {
  for (var i = 1; i <= app.project.numItems; i += 1) {
    var item = app.project.item(i);
    if (item instanceof CompItem && !within(item, folder)) {
      for (var j = 1; j <= item.numLayers; j += 1) {
        var source = (item.layer(j) as AVLayer).source;
        if (source && source.id !== skipId && within(source, folder)) {
          return true;
        }
      }
    }
  }
  return false;
}

// Layers that use the old composition switch to the new one, which takes its place. An old composition that an earlier import made goes
// with everything that import made; one made in After Effects goes alone and the imported version keeps its name, so its own precomps stay.
export function replaceComposition(oldId: number, newId: number, oldFolderId: number | null): boolean {
  var old = findComp(oldId);
  var next = findComp(newId);
  if (!old || !next || oldId === newId) {
    return false;
  }
  app.beginUndoGroup('Replace with the Blitframe version');
  try {
    for (var i = 1; i <= app.project.numItems; i += 1) {
      var item = app.project.item(i);
      if (item instanceof CompItem && item.id !== oldId) {
        for (var j = 1; j <= item.numLayers; j += 1) {
          var layer = item.layer(j) as AVLayer;
          if (layer.source && layer.source.id === oldId) {
            layer.replaceSource(next, false);
          }
        }
      }
    }
    var oldFolder = oldFolderId !== null ? findFolder(oldFolderId) : null;
    if (oldFolder && old.parentFolder.id === oldFolder.id && !usedOutside(oldFolder, oldId)) {
      next.parentFolder.parentFolder = oldFolder.parentFolder;
      oldFolder.remove();
    } else {
      // The import's folder moves with the composition, so the link's folder still holds it at the next replace.
      var imported = next.parentFolder;
      if (imported !== app.project.rootFolder) {
        imported.parentFolder = old.parentFolder;
      } else {
        next.parentFolder = old.parentFolder;
      }
      old.remove();
    }
    next.openInViewer();
  } finally {
    app.endUndoGroup();
  }
  return true;
}

export function hostVersion(): string {
  return app.version;
}
