import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CompositionInfo, ExporterComposition, ExporterFont } from '../../src/shared/bridge';
import { dialogFolder, exportPath, jsonName, PROJECT_DEFAULTS } from '../../src/core/exporter/destination';
import { processImage, type ImageRequest } from '../../src/core/exporter/images';
import { ExporterSession, type ExporterHost } from '../../src/core/exporter/session';
import { defaultSettings, exportMode, exportSettings, withExportMode } from '../../src/core/exporter/settings';
import { History } from '../../src/core/history';
import { memoryStore } from '../../src/core/store';
import { node, tempDir } from './support';

const COMP: CompositionInfo = { id: 7, name: 'Sale', width: 1920, height: 1080, frameRate: 30, duration: 15, layers: 3, folder: '' };

function imageFile(name: string): string {
  const file = path.join(tempDir(), name);
  fs.writeFileSync(file, Buffer.from([1, 2, 3, 4]));
  return file;
}

describe('images', () => {
  it('are never compressed, even when an annotation asks for it', () => {
    const file = imageFile('img_0.png');
    const request = { path: file, should_compress: true, compression_rate: 0.5, should_encode_images: false } as ImageRequest;
    expect(processImage(fs, request)).toEqual({ jpg: false, encoded: null });
    expect(fs.readFileSync(file)).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(fs.existsSync(file.replace(/\.png$/, '.jpg'))).toBe(false);
  });

  it('are embedded with their own type for Include in json', () => {
    expect(processImage(fs, { path: imageFile('img_1.jpg'), should_encode_images: 'true' }).encoded).toBe('data:image/jpeg;base64,AQIDBA==');
    expect(processImage(fs, { path: imageFile('img_2.png'), should_encode_images: true }).encoded).toMatch(/^data:image\/png;base64,/);
  });
});

describe('export settings', () => {
  it('are Bodymovin screen defaults with the saved ones on top, never compressing, always copying assets and never inlining fonts', () => {
    const settings = exportSettings(COMP, {
      hiddens: true,
      should_compress: true,
      original_assets: false,
      inlineFonts: true,
      audio: { bitrate: 'b' },
    });
    expect(settings.inlineFonts).toBe(false);
    expect(settings.export_mode).toBe('standard');
    expect(settings.glyphs).toBe(true);
    expect(settings.hiddens).toBe(true);
    expect(settings.should_compress).toBe(false);
    expect(settings.original_assets).toBe(true);
    expect(settings.audio).toEqual({ isEnabled: true, shouldRaterizeWaveform: true, bitrate: 'b' });
    expect(settings.banner.width).toBe(1920);
    expect(defaultSettings({}).banner.width).toBe(500);
  });

  it('keep data.json in every export mode', () => {
    const report = withExportMode(defaultSettings(COMP), 'report');
    expect(exportMode(report)).toBe('report');
    expect(report.export_modes).toMatchObject({ standard: true, reports: true });
    const split = withExportMode(report, 'split');
    expect(exportMode(split)).toBe('split');
    expect(split).toMatchObject({ segmented: true, export_modes: { standard: true, reports: false } });
    expect(exportMode(withExportMode(split, 'standard'))).toBe('standard');
  });
});

describe('destinations', () => {
  it("open Bodymovin's Save dialog on the project or custom folder when set, else the last folder used", () => {
    expect(dialogFolder(PROJECT_DEFAULTS, 'C:/Work', 'D:/Last')).toBe('D:/Last');
    expect(dialogFolder(PROJECT_DEFAULTS, 'C:/Work', null)).toBeNull();
    expect(dialogFolder({ ...PROJECT_DEFAULTS, useAeLocation: true }, 'C:/Work', 'D:/Last')).toBe('C:/Work');
    expect(dialogFolder({ ...PROJECT_DEFAULTS, useAeLocation: true }, null, 'D:/Last')).toBe('D:/Last');
    expect(dialogFolder({ ...PROJECT_DEFAULTS, useCustomLocation: true, customLocation: 'E:/Out' }, 'C:/Work', 'D:/Last')).toBe('E:/Out');
  });

  it('name the file data.json, or after the composition with Use comp name', () => {
    expect(jsonName(PROJECT_DEFAULTS, 'Sale')).toBe('data.json');
    expect(jsonName({ ...PROJECT_DEFAULTS, useCompName: true }, 'Sale: 1')).toBe('Sale_ 1.json');
  });

  it('put the composition folder before the file only with Include comp name as folder', () => {
    expect(exportPath(PROJECT_DEFAULTS, 'C:/Out/data.json', 'Sale')).toBe('C:/Out/data.json');
    expect(exportPath({ ...PROJECT_DEFAULTS, compNameAsFolder: true }, 'C:/Out/data.json', 'Sale')).toBe('C:/Out/Sale/data.json');
    expect(exportPath({ ...PROJECT_DEFAULTS, compNameAsFolder: true }, 'C:\\Out\\data.json', 'Sale')).toBe('C:\\Out\\Sale\\data.json');
  });
});

// The exporter answered as Bodymovin's screen did: a fake host records the panel's calls and plays the exporter's events.
function fakeExporter() {
  const handlers = new Map<string, (data: unknown) => void>();
  const calls: { name: string; args: unknown[] }[] = [];
  let temp = '';
  let canWrite = true;
  const host: ExporterHost = {
    exporterRender: async (comp: ExporterComposition) => {
      calls.push({ name: 'render', args: [comp] });
    },
    exporterCancel: async () => {
      calls.push({ name: 'cancel', args: [] });
      handlers.get('bm:render:cancel')!('');
    },
    exporterSetFonts: async (list: ExporterFont[]) => {
      calls.push({ name: 'fonts', args: [list] });
    },
    exporterAssetProcessed: async (...args) => {
      calls.push({ name: 'asset', args });
    },
    exporterExpressionProcessed: async (...args) => {
      calls.push({ name: 'expression', args });
    },
    exporterTemporaryFolder: async () => temp,
    exporterCanWriteFiles: async () => canWrite,
  };
  const session = new ExporterSession({
    host,
    on: (type, fn) => handlers.set(type, fn),
    images: async () => ({ jpg: false, encoded: null }),
    node,
  });
  return {
    session,
    calls,
    emit: (type: string, data: unknown) => handlers.get(type)!(typeof data === 'string' ? data : JSON.stringify(data)),
    setTemp: (t: string) => (temp = t),
    setCanWrite: (allowed: boolean) => (canWrite = allowed),
  };
}

describe('export session', () => {
  it('answers the exporter, gathers its findings and cleans its temp folder', async () => {
    const fake = fakeExporter();
    const out = path.join(tempDir(), 'Sale', 'data.json');
    const temp = path.join(node.os.tmpdir(), 'Bodymovin', 'test-' + Date.now());
    fs.mkdirSync(temp, { recursive: true });
    fake.setTemp(temp);
    const progress: (number | null)[] = [];
    const done = fake.session.start(COMP, out, exportSettings(COMP), (p) => progress.push(p.fraction));
    expect(fake.session.busy).toBe(true);
    const render = fake.calls[0].args[0] as ExporterComposition;
    expect(render).toMatchObject({ id: 7, uid: 'bf-7', absoluteURI: out.replace(/\\/g, '/') });

    fake.emit('bm:render:update', { message: 'Exporting images', progress: 0.5 });
    fake.emit('bm:render:fonts', {
      fonts: JSON.stringify([
        { name: 'Inter-Bold', family: 'Inter', style: 'Bold', originalLocation: 'C:/Fonts/Inter-Bold.ttf' },
        { name: 'Cloud-Sans', family: 'Cloud', style: 'Sans' },
      ]),
      bundleFonts: false,
    });
    fake.emit('bm:image:process', { path: 'x.png', assetType: 'image' });
    fake.emit('bm:expression:process', { text: 'wiggle(2, 30)', id: 'e1' });
    fake.emit('bm:alert', { message: 'Layer 4 has no source.<br />Check it.' });
    fake.emit('bm:validation:summary', {
      summary: {
        findings: [{ severity: 'warning', compName: 'Sale', layerName: 'Headline', layerIndex: 3, message: 'Motion blur is not rendered.' }],
      },
    });
    fs.writeFileSync(out, '{"layers":[]}');
    await new Promise((r) => setTimeout(r, 20));
    fake.emit('bm:render:complete', '7');
    const result = await done;

    expect(progress).toContain(0.5);
    expect(fake.calls.find((c) => c.name === 'fonts')!.args[0]).toEqual([
      { origin: 0, fPath: '', fClass: '', fFamily: 'Inter', fWeight: '', fStyle: 'Bold', fName: 'Inter-Bold' },
      { origin: 0, fPath: '', fClass: '', fFamily: 'Cloud', fWeight: '', fStyle: 'Sans', fName: 'Cloud-Sans' },
    ]);
    expect(result.fonts).toEqual([{ name: 'Inter-Bold', family: 'Inter', style: 'Bold', path: 'C:/Fonts/Inter-Bold.ttf' }]);
    expect(fake.calls.find((c) => c.name === 'asset')!.args).toEqual([false, false, null]);
    const expression = fake.calls.find((c) => c.name === 'expression')!;
    expect((expression.args[0] as { text: string }).text).toContain('$bm_rt');
    expect(expression.args[1]).toBe('e1');
    expect(result.ok).toBe(true);
    expect(result.findings.map((f) => f.message)).toEqual(['Layer 4 has no source.', 'Check it.', 'Motion blur is not rendered.']);
    expect(result.files.map((f) => f.rel)).toEqual(['data.json']);
    expect(fs.existsSync(temp)).toBe(false);
    expect(fake.session.busy).toBe(false);
  });

  it('cleans a temp folder kept below the system one, as on macOS, and leaves any other folder', async () => {
    const root = path.join(tempDir(), 'TemporaryItems');
    for (const [folder, kept] of [
      [path.join(root, 'Bodymovin', 'k3j9x2m1q8'), false],
      [path.join(root, 'Work', 'k3j9x2m1q8'), true],
    ] as const) {
      fs.mkdirSync(folder, { recursive: true });
      const fake = fakeExporter();
      fake.setTemp(fs.realpathSync(folder));
      const done = fake.session.start(COMP, path.join(tempDir(), 'data.json'), exportSettings(COMP), () => undefined);
      fake.emit('bm:render:complete', '7');
      await done;
      expect(fs.existsSync(folder)).toBe(kept);
    }
  });

  it.each([true, false])(
    'ends as failed when After Effects reports the export failed, and says whether scripts may write files (%s)',
    async (canWrite) => {
      const fake = fakeExporter();
      fake.setCanWrite(canWrite);
      const done = fake.session.start(COMP, path.join(tempDir(), 'data.json'), exportSettings(COMP), () => undefined);
      fake.emit('bm:alert', { message: 'Could not export files <br /> Is Allow Scripts to Write Files and Access Network enabled?' });
      fake.emit('bm:render:update', { type: 'update', message: 'Render Failed ', compId: 7, progress: 1, isFinished: false });
      const result = await Promise.race([done, new Promise<string>((r) => setTimeout(() => r('still waiting'), 200))]);
      expect(result).toMatchObject({ cancelled: false, ok: false, scriptsBlocked: !canWrite });
      const first = (result as Exclude<typeof result, string>).findings[0];
      expect(first.severity).toBe('error');
      expect(first.message).not.toBe('Could not export files');
      expect(fake.calls.map((c) => c.name)).toContain('cancel');
      expect(fake.session.busy).toBe(false);
    },
  );

  it('cancels', async () => {
    const fake = fakeExporter();
    const done = fake.session.start(COMP, path.join(tempDir(), 'data.json'), exportSettings(COMP), () => undefined);
    await fake.session.cancel();
    await expect(done).resolves.toMatchObject({ cancelled: true, ok: false });
  });
});

describe('history', () => {
  const project = { project: 'Sale.aep', projectFolder: 'C:/Work' };

  it('remembers destinations, exports and Blitframe links per project', () => {
    const history = new History(memoryStore());
    history.setDestination(project, 7, 'C:/Out/data.json');
    expect(history.destination(project, 7)).toBe('C:/Out/data.json');
    history.recordExport(project, 7, 'C:/Out/data.json', 1000);
    expect(history.lastExport(project, 7, () => true)).toEqual({ path: 'C:/Out/data.json', at: 1000 });
    expect(history.lastExport(project, 7, () => false)).toBeNull();
    history.setLink(project, 7, { projectId: 'p1', projectName: 'Sale', variation: 'main', versionId: 'v1', workspaceId: 'w1' });
    expect(history.link(project, 7, 'w1')?.projectId).toBe('p1');
    expect(history.link(project, 7, 'w2')).toBeNull();
    const other = { ...project, projectFolder: 'C:/Another' };
    expect(history.link(other, 7, 'w1')).toBeNull();
    expect(history.lastExport(other, 7, () => true)).toBeNull();
    expect(history.link({ project: null, projectFolder: null }, 7, 'w1')).toBeNull();
    history.setLink(other, 7, { projectId: 'p2', projectName: 'Other', variation: 'main', versionId: 'v2', workspaceId: 'w1' });
    history.setLink(project, 7, null);
    expect(history.link(project, 7, 'w1')).toBeNull();
    expect(history.link(other, 7, 'w1')?.projectId).toBe('p2');
  });

  it('preserves an imported link on first save without crossing documents or reattaching a cleared link', () => {
    const store = memoryStore();
    const history = new History(store);
    const live = { project: null, projectFolder: null, documentId: 'first' };
    const saved = { ...project, documentId: live.documentId };
    const link = { projectId: 'p1', projectName: 'Sale', variation: 'main', versionId: 'v3', workspaceId: 'w1' };
    history.setLink(live, 7, link);
    expect(history.link({ ...live, documentId: 'second' }, 7, 'w1')).toBeNull();
    expect(history.link(history.observeProject({ ...saved, documentId: 'second' }), 7, 'w1')).toBeNull();
    expect(history.link(history.observeProject(saved), 7, 'w1')).toEqual(expect.objectContaining(link));
    expect(new History(store).link(project, 7, 'w1')).toEqual(expect.objectContaining(link));
    history.setLink(saved, 7, null);
    expect(history.link(history.observeProject(saved), 7, 'w1')).toBeNull();
  });

  it('carries links across Save As in the same live document and keeps the original independent', () => {
    const store = memoryStore();
    const original = { ...project, documentId: 'doc' };
    const copy = { ...original, project: 'New #2.aep', projectFolder: 'D:/Other' };
    const link = { projectId: 'p1', projectName: 'Sales', variation: 'winter', versionId: 'v3', workspaceId: 'w1', folderId: 15 };
    const previous = new History(store);
    previous.setLink(original, 7, link);
    previous.setLink(copy, 8, { ...link, projectId: 'stale' });
    const history = new History(store);
    history.observeProject(original);
    history.observeProject(copy);
    expect(new History(store).link(copy, 7, 'w1')).toMatchObject(link);
    expect(history.link(copy, 8, 'w1')).toBeNull();
    expect(history.link(copy, 7, 'w2')).toBeNull();
    history.setLink(copy, 7, null);
    expect(history.link(history.observeProject(copy), 7, 'w1')).toBeNull();
    expect(history.link(original, 7, 'w1')).toMatchObject(link);
    history.observeProject(original);
    const different = { ...copy, documentId: 'another' };
    expect(history.link(history.observeProject(different), 7, 'w1')).toBeNull();
  });

  it('keeps an unsaved project only for the session', () => {
    const store = memoryStore();
    const unsaved = { project: null, projectFolder: null };
    new History(store).recordExport(unsaved, 7, 'C:/Out/data.json');
    expect(new History(store).lastExport(unsaved, 7, () => true)).toBeNull();
  });

  it('keeps eight recent imports, newest first, and forgets on request', () => {
    const history = new History(memoryStore());
    for (let i = 0; i < 10; i++) history.remember('P' + i, 'C:/p' + i, i);
    expect(history.recent().map((r) => r.name)).toEqual(['P9', 'P8', 'P7', 'P6', 'P5', 'P4', 'P3', 'P2']);
    history.forget('C:/p9');
    expect(history.recent()[0].name).toBe('P8');
    history.clearRecent();
    expect(history.recent()).toEqual([]);
  });
});
