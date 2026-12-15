import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

// Run the shipped ExtendScript. The host clock only advances when AE schedules a task.
function exporter(copyOriginals = true, embed = false) {
  let now = 1250;
  const tasks: string[] = [];
  const renders: number[] = [];
  const copies: string[] = [];
  const done = vi.fn();
  const prefs = { getPrefAsLong: () => 1, savePrefAsLong: vi.fn() };
  const comp = { layers: { add() {}, length: 1 }, remove() {} };
  const output = { templates: ['mp3'], file: { fsName: '' }, applyTemplate() {} };
  const item = {
    comp,
    status: 'queued',
    set render(enabled: boolean) {
      // AE can reset the MP3 path to the template's path on re-enable.
      if (enabled && output.file.fsName.endsWith('.mp3')) output.file = { fsName: 'templates.mp3' };
    },
    outputModule: () => output,
    onStatusChanged() {},
  };
  const queue = {
    items: { add: () => item, 1: item, length: 1 },
    numItems: 1,
    item: () => userItem,
    render() {
      expect(userItem.render).toBe(false);
      expect(output.file.fsName).not.toBe('templates.mp3');
      renders.push(now);
      item.status = 'done';
      item.onStatusChanged();
    },
  };
  const userItem = { status: 'queued', render: true };
  const bm = {
    bm_eventDispatcher: {
      sendEvent(type: string, data: { assetType?: string }) {
        if (type !== 'bm:image:process') return;
        tasks.push(
          data.assetType === 'audio'
            ? '$.__bodymovin.bm_audioSourceHelper.assetProcessed(false, null)'
            : '$.__bodymovin.bm_sourceHelper.imageProcessed(false, null)',
        );
      },
    },
    bm_compsManager: { cancelled: false },
    bm_renderManager: { imagesReady: done },
    bm_fileManager: { createFile: (fsName: string) => ({ file: { fsName } }) },
    bm_settingsHelper: {
      shouldCopyOriginalAsset: () => copyOriginals,
      shouldUseSourceNames: () => false,
      shouldUserOriginalNames: () => false,
      shouldReuseImages: () => false,
      shouldSkipImages: () => false,
      shouldEncodeImages: () => embed,
      shouldCompressImages: () => false,
      shouldRasterizeWaveform: () => true,
      getAudioBitRateTemplate: () => 'mp3',
      getCompressionQuality: () => 80,
    },
    bm_annotationsManager: { searchAssetAnnotationInLayer: (layer: { metadata?: object }) => layer.metadata },
    bm_essentialPropertiesHelper: { searchAsset() {} },
    bm_dataSourceHelper: { isEmpty: () => true, save: (finish: () => void) => finish() },
  };
  const context = createContext({
    $: { __bodymovin: bm },
    Date: class extends Date {
      constructor() {
        super(now);
      }
    },
    File: class {
      parent = { changePath() {} };
    },
    RQItemStatus: { DONE: 'done', QUEUED: 'queued' },
    PREFType: {},
    app: {
      preferences: prefs,
      project: { items: { addComp: () => comp }, renderQueue: queue },
      scheduleTask(script: string, delay: number) {
        now += delay;
        tasks.push(script);
      },
    },
  });
  for (const file of ['helpers/renderQueueHelper', 'utils/audioSourceHelper', 'utils/sourceHelper']) {
    runInContext(readFileSync('src/vendor/bodymovin-exporter/jsx/' + file + '.jsx', 'utf8'), context);
  }
  const source = context.$.__bodymovin.bm_sourceHelper;
  function layer(name: string, copyAsset?: boolean) {
    const file = { name, fsName: name, copy: (path: string) => copies.push(path) };
    return { name, source: { name, file, width: 10, height: 10, frameRate: 30 }, metadata: copyAsset === undefined ? null : { copyAsset } };
  }
  return {
    queue,
    userItem,
    prefs,
    image: (name: string, copy?: boolean) => source.checkImageSource(layer(name, copy)),
    sequence: (copy: boolean) => source.addImageSequenceStills(layer('seq_01.png', copy), 2),
    audio: () => source.checkAudioSource({ ...layer('clip.wav'), index: 1, containingComp: { duplicate: () => comp } }),
    run() {
      const assets: unknown[] = [];
      source.exportImages('data.json', assets, 1, 'comp');
      for (let i = 0; tasks.length && i < 100; i++) runInContext(tasks.shift()!, context);
      expect(done).toHaveBeenCalledOnce();
      expect(userItem.render).toBe(true);
      return { now, renders, copies, assets };
    },
  };
}

it('copies web images, originals and annotated sequence frames without waiting or changing render preferences', () => {
  const host = exporter(false);
  for (const ext of ['png', 'JPG', 'jpeg', 'webp']) host.image('photo.' + ext);
  host.image('art.psd', true);
  host.sequence(true);
  const result = host.run();
  expect(result.copies).toHaveLength(7);
  expect(result.assets).toHaveLength(7);
  expect(result.now).toBe(1250);
  expect(result.renders).toEqual([]);
  expect(host.prefs.savePrefAsLong).not.toHaveBeenCalled();
});

it('spaces real renders across copies, sequence overrides and audio, without a final one-second wait', () => {
  const host = exporter();
  host.image('a.psd', false);
  host.image('photo.png');
  host.sequence(false);
  host.audio();
  host.audio();
  const result = host.run();
  expect(result.assets).toHaveLength(6);
  expect(result.renders).toEqual([1250, 2000, 3000, 4000, 5000]);
  expect(result.now).toBeLessThan(5100);
});

it('goes directly from a render to copies and completion', () => {
  const host = exporter();
  host.image('a.psd', false);
  host.image('logo.png');
  const result = host.run();
  expect(result.renders).toEqual([1250]);
  expect(result.now).toBe(1250);
});

it('finishes with the separate audio file if the panel cannot embed it', () => {
  const host = exporter(true, true);
  host.audio();
  const result = host.run();
  expect(result.assets).toMatchObject([{ p: 'aud_0.mp3', e: 0 }]);
  expect(result.now).toBeLessThan(1350);
});

it('restores queued items and preferences even when AE throws during a render', () => {
  const host = exporter();
  host.image('art.psd', false);
  host.queue.render = () => {
    throw new Error('AE render failed');
  };
  expect(host.run).toThrow('AE render failed');
  expect(host.userItem.render).toBe(true);
  expect(host.prefs.savePrefAsLong.mock.calls.map((call) => call[2])).toEqual([0, 0, 1, 1]);
});
