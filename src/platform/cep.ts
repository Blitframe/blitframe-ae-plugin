import { CompositionCache } from '../core/blitframe/compositionCache';
import { parseJson, ProjectMirror } from '../core/blitframe/mirror';
import { startLocalMcp } from '../core/agent/localMcp';
import { ApiError } from '../core/blitframe/api';
/* eslint-disable @typescript-eslint/no-explicit-any */
import CSInterface, { SystemPath } from './cep/csinterface';
import type {
  CompositionList,
  ExportCheck,
  ImportPayload,
  ImportResult,
  InstalledFonts,
  ProjectFile,
  ProjectItems,
  SelectedProperty,
} from '../shared/bridge';
import { extensionId } from '../shared/ids';
import { LEGACY, LOCAL, PRODUCTION, projectUrl, type ServiceConfig } from '../core/auth/config';
import { panelSession } from '../core/auth/panelSession';
import { chooseSecretStore, connectionFolder } from '../core/auth/secretStore';
import { releaseLocks } from '../core/auth/lock';
import { Connection } from '../core/auth/session';
import { BlitframeApi } from '../core/blitframe/api';
import { fetchVersion, importFolder } from '../core/blitframe/fetch';
import { checkComposition, ImportInterrupted, publish, type Published } from '../core/blitframe/publish';
import { everyPage, looseProjects } from '../core/blitframe/folders';
import { processImage } from '../core/exporter/images';
import { ExporterSession, type ExporterHost } from '../core/exporter/session';
import { restoreAll } from '../core/expressions/native';
import { createZip, packageFiles, unzip } from '../core/files/package';
import { History } from '../core/history';
import { createHttp } from '../core/net/http';
import { checkForUpdate } from '../core/update';
import { detectAgents } from '../core/agent/detect';
import { startRelay } from '../core/agent/relay';
import { uploadFile } from '../core/blitframe/transfer';
import { discoverModels } from '../core/agent/models';
import { layoutNotes, outline } from '../core/blitframe/layout';
import { openTerminal, runAgent, type RunHandle } from '../core/agent/run';
import type { NodeApis, ZipModules } from '../core/node';
import { readProject } from '../core/project/reader';
import { localStore } from '../core/store';
import { writeEmbeddedImages } from '../core/files/embedded';
import type { HostApi, Services } from '../panel/services';
import { copyText } from './clipboard';
import { readProjectItems } from './compositions';
import { undoInTextBoxes } from './undo';

const HELP_URL = 'https://blitframe.com/docs/after-effects';

// U+2028 and U+2029 are valid in JSON strings but end a string literal in ExtendScript's ES3 parser.
function scriptLiteral(value: unknown): string {
  return JSON.stringify(value === undefined ? null : value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function createHostCaller(cs: CSInterface) {
  return function call<T>(name: string, ...args: unknown[]): Promise<T> {
    const script =
      'try{var __bf=$[' +
      scriptLiteral(extensionId) +
      '].' +
      name +
      '(' +
      args.map(scriptLiteral).join(',') +
      ');JSON.stringify(__bf===undefined?null:__bf)}catch(e){JSON.stringify({__error:String(e)+(e.line?" (line "+e.line+")":"")})}';
    return new Promise((resolve, reject) => {
      cs.evalScript(script, (res: string) => {
        if (res === 'EvalScript error.') {
          reject(new Error('After Effects could not run ' + name + '.'));
          return;
        }
        try {
          const parsed = JSON.parse(res);
          if (parsed && typeof parsed === 'object' && '__error' in parsed) reject(new Error(String(parsed.__error)));
          else resolve(parsed as T);
        } catch {
          reject(new Error('After Effects answered ' + name + ' with something unreadable.'));
        }
      });
    });
  };
}

function evalFile(cs: CSInterface, path: string): Promise<string> {
  return new Promise((resolve) => cs.evalScript('$.evalFile(' + scriptLiteral(path) + ')', resolve));
}

export async function createCepServices(): Promise<Services> {
  window.addEventListener('keydown', undoInTextBoxes);
  const cs = new CSInterface();
  const root = cs.getSystemPath(SystemPath.EXTENSION).replace(/\\/g, '/');
  const nodeRequire: (id: string) => any = (window as any).cep_node?.require ?? (window as any).require;
  const node: NodeApis = {
    fs: nodeRequire('fs'),
    path: nodeRequire('path'),
    os: nodeRequire('os'),
    crypto: nodeRequire('crypto'),
    http: nodeRequire('http'),
    https: nodeRequire('https'),
    childProcess: nodeRequire('child_process'),
  };
  const modules = (name: string) => nodeRequire(root + '/node_modules/' + name);
  const zip: ZipModules = { yazl: modules('yazl'), yauzl: modules('yauzl') };
  window.addEventListener('pagehide', () => releaseLocks(node));

  // The panel's own functions first, then the exporter, which recreates its namespace on every load.
  await evalFile(cs, root + '/jsx/index.js');
  const call = createHostCaller(cs);
  if (!(await call<boolean>('loadExporter', root))) throw new Error('The exporter did not load.');

  // One frame at a time: After Effects writes the PNG after saveFrameToPng returns.
  let framing: Promise<unknown> = Promise.resolve();
  const saveFrame = async (id: number, time?: number): Promise<string | null> => {
    const file = node.path.join(node.os.tmpdir(), 'blitframe-preview-' + id + '-' + node.crypto.randomUUID() + '.png');
    try {
      if (!(await call<boolean>('previewFrame', id, file.replace(/\\/g, '/'), time))) return null;
      // After Effects writes the file after the call returns, and holds it open while it does.
      for (let i = 0; i < 50; i += 1) {
        const png = await node.fs.promises.readFile(file).catch(() => null);
        if (png?.length) return 'data:image/png;base64,' + png.toString('base64');
        await new Promise((r) => setTimeout(r, 100));
      }
      return null;
    } finally {
      setTimeout(() => node.fs.rm(file, { force: true }, () => {}), 1000);
    }
  };

  const store = localStore(window.localStorage);
  const history = new History(store);
  const host: HostApi & ExporterHost = {
    projectInfo: async () => history.observeProject(await call<CompositionList>('compositions', 1, 0)),
    compositions: async () => history.observeProject(await readProjectItems((first, count) => call<CompositionList>('compositions', first, count))),
    projectFiles: async () => (await readProjectItems((first, count) => call<ProjectItems<ProjectFile>>('projectFiles', first, count))).items,
    openComposition: (id) => call<boolean>('openComposition', id),
    previewFrame: (id, time) => {
      const run = framing.then(() => saveFrame(id, time));
      framing = run.catch(() => null);
      return run;
    },
    selectLayer: (comp, layer) => call<boolean>('selectLayer', comp, layer),
    installedFonts: (names) => call<InstalledFonts>('installedFonts', names),
    exportCheck: (id) => call<ExportCheck>('exportCheck', id),
    saveProject: () => call<boolean>('saveProject'),
    removeImport: (folderId) => call<boolean>('removeImport', folderId),
    replaceComposition: (oldId, newId, oldFolderId) => call<boolean>('replaceComposition', oldId, newId, oldFolderId),
    importProject: (payload: ImportPayload) => call<ImportResult>('importProject', payload),
    selectedProperties: () => call<SelectedProperty[]>('selectedProperties'),
    exporterRender: (comp) => call<void>('exporterRender', comp),
    exporterCancel: () => call<void>('exporterCancel'),
    exporterSetFonts: (list) => call<void>('exporterSetFonts', list),
    exporterAssetProcessed: (isAudio, jpg, encoded) => call<void>('exporterAssetProcessed', isAudio, jpg, encoded),
    exporterExpressionProcessed: (processed, id) => call<void>('exporterExpressionProcessed', processed, id),
    exporterTemporaryFolder: () => call<string>('exporterTemporaryFolder'),
    exporterCanWriteFiles: () => call<boolean>('exporterCanWriteFiles'),
    openScriptingSettings: () => call<boolean>('openScriptingSettings').catch(() => false),
  };

  const release = __BLITFRAME_RELEASE__;
  const hostVersion = await call<string>('hostVersion').catch(() => 'unknown');
  const version = String(cs.getExtensions?.([extensionId])?.[0]?.version ?? '') || readVersion(node, root);
  const http = createHttp(node, 'BlitframeAfterEffects/' + version + ' (After Effects ' + hostVersion + '; ' + node.os.platform() + ')');
  const appData =
    node.os.platform() === 'darwin'
      ? node.path.join(node.os.homedir(), 'Library', 'Application Support')
      : node.path.join(node.os.homedir(), 'AppData', 'Roaming');
  const stateFolder = connectionFolder(node, appData);
  const primaryFile = node.path.join(stateFolder, 'connection.blitframe.dat');
  const legacyFile = node.path.join(stateFolder, 'connection.dat');
  const adopted = primaryFile + '.used';
  const openSession = async (service: ServiceConfig) => {
    const tokenFile = service === LOCAL ? node.path.join(stateFolder, 'connection.dev.dat') : service === PRODUCTION ? primaryFile : legacyFile;
    const secrets = await chooseSecretStore(node, tokenFile);
    if (service === PRODUCTION && secrets.persistent) {
      const clear = secrets.clear;
      secrets.clear = () => {
        // Keep only a non-secret marker when clearing the new grant. Connection holds the file lock.
        node.fs.writeFileSync(adopted, '', { flag: 'a', mode: 0o600 });
        return clear();
      };
    }
    const auth = new Connection({
      node,
      http,
      config: service,
      secrets,
      lockPath: tokenFile + '.lock',
      openBrowser: (url) => cs.openURLInDefaultBrowser(url),
    });
    return { auth, service, api: new BlitframeApi(http, service.apiBase, auth) };
  };
  // Once the new issuer has been used, a disconnect or a network outage must not reopen an older account.
  const migrated = release && (node.fs.existsSync(primaryFile) || node.fs.existsSync(adopted));
  const connection = await panelSession(
    await openSession(release ? PRODUCTION : LOCAL),
    release && !migrated && node.fs.existsSync(legacyFile) ? () => openSession(LEGACY) : undefined,
  );

  const exporter = new ExporterSession({
    host,
    on: (type, handler) => cs.addEventListener(type, (ev: { data: unknown }) => handler(ev.data)),
    images: async (request) => processImage(node.fs, request),
    node,
  });

  const workspaceOf = () => (connection.current.status === 'signedIn' ? connection.current.identity.workspaceId : null);
  const compositionCache = () => new CompositionCache(node, stateFolder, connection.active.service.apiBase + '/' + workspaceOf());
  const projectMirror = () => new ProjectMirror(node, stateFolder, connection.active.service.apiBase + '/' + workspaceOf(), compositionCache());
  const catalogs = new WeakMap<import('../core/agent/detect').AgentInfo, ReturnType<typeof discoverModels>>();
  return {
    kind: 'cep',
    version,
    development: !release,
    supportEnvironment: ['Blitframe ' + version, 'After Effects ' + hostVersion, node.os.platform() + ' ' + node.os.release()].join(' · '),
    saveTranscript(text) {
      const result = (window as any).cep.fs.showSaveDialogEx(
        'Export chat for support',
        node.path.join(node.os.homedir(), 'Desktop'),
        ['txt'],
        'Blitframe chat.txt',
      );
      const path = result.data;
      if (result.err || !path) return false;
      node.fs.writeFileSync(fromDialog(String(path)), text, { encoding: 'utf8', mode: 0o600 });
      return true;
    },
    host,
    onImportProgress: (fn) =>
      cs.addEventListener(extensionId + '.importProgress', (ev: { data: unknown }) => {
        try {
          fn(typeof ev.data === 'string' ? JSON.parse(ev.data) : (ev.data as never));
        } catch {
          // a progress event that cannot be read is skipped
        }
      }),
    exporter,
    connection,
    blitframe: {
      attachmentExtensions: (signal) => connection.active.api.attachmentExtensions(signal),
      listFonts: (q, after, signal) => connection.active.api.listFonts(q, after, signal),
      listFolders: (signal) => {
        const { api } = connection.active;
        return everyPage((after) => api.listFolders(after, signal));
      },
      createFolder: (name) => connection.active.api.createFolder(name, node.crypto.randomUUID()),
      renameFolder: (folderId, name) => connection.active.api.renameFolder(folderId, name),
      deleteFolder: (folderId) => connection.active.api.deleteFolder(folderId),
      moveProject: (projectId, folderId) => connection.active.api.moveProject(projectId, folderId),
      listProjects: ({ folderId, ...query }, signal) => {
        const { api } = connection.active;
        return folderId === null
          ? looseProjects((q, s) => api.listProjects(q, s), query, signal)
          : api.listProjects({ limit: 50, ...query, folderId }, signal);
      },
      createProject: (name, folderId) => connection.active.api.newProject(name, folderId, node.crypto.randomUUID()),
      getProject: (projectId, signal) => connection.active.api.getProject(projectId, signal),
      renameProject: (projectId, name) => connection.active.api.renameProject(projectId, name),
      copyProject: (name, fromVersionId) => connection.active.api.copyProject(name, fromVersionId, node.crypto.randomUUID()),
      deleteProject: async (projectId) => {
        await connection.active.api.deleteProject(projectId);
        try {
          projectMirror().remove(projectId);
        } catch {
          /* The folder goes with the next delete or by hand. */
        }
      },
      uploadFile: async (path) => {
        const upload = await uploadFile({ node, http, api: connection.active.api }, path, node.path.basename(path));
        if (upload.status === 'failed') throw new Error(upload.error?.message ?? 'Blitframe refused the file.');
        return upload.id;
      },
      restoreVersion: (projectId, variation, versionId, message) =>
        connection.active.api.restoreVersion(projectId, variation, versionId, message, node.crypto.randomUUID()),
      listVariations: (projectId, signal, query) => connection.active.api.listVariations(projectId, signal, query),
      waitVariationBatch: (projectId, batchId, signal) => connection.active.api.waitVariationBatch(projectId, batchId, signal),
      getVersion: (id, signal) => connection.active.api.getVersion(id, signal),
      listVersions: (projectId, variation, signal, query) =>
        connection.active.api.listVersions(projectId, variation, query?.before, signal, query?.q, query?.limit),
      usage: (signal) => connection.active.api.usage(signal),
      listRenders: (projectId, signal, versionId, before) => connection.active.api.listRenders(projectId, signal, versionId, before),
      render: (versionId) => connection.active.api.createRender(versionId, node.crypto.randomUUID()),
      waitRender: (renderId, signal) => connection.active.api.getRender(renderId, 20, signal),
      check: (jsonPath, fonts, signal) => checkComposition({ node, api: connection.active.api }, jsonPath, fonts, signal),
      publish: async (jsonPath, target, options) => {
        const cache = compositionCache();
        const mirror = projectMirror();
        const learned = (published: Published) => {
          try {
            mirror.learn(published.projectId, options.sources ?? {});
          } catch {
            /* A path that was not remembered is downloaded when the agent needs it. */
          }
          return published;
        };
        try {
          return learned(
            await publish({ node, zip, http, api: connection.active.api, remember: (file) => cache.remember(file) }, jsonPath, target, options),
          );
        } catch (err) {
          if (err instanceof ImportInterrupted) throw new ImportInterrupted(async (signal) => learned(await err.resume(signal)));
          throw err;
        }
      },
      fetch: async (versionId, target, options) => {
        const cache = compositionCache();
        const folder = await fetchVersion({ node, zip, api: connection.active.api }, versionId, target, options);
        await cache.remember(node.path.join(folder, 'data.json'));
        return folder;
      },
      projectUrl: (projectId) => projectUrl(connection.active.service, projectId),
      get consoleUrl() {
        return connection.active.service.consoleBase;
      },
    },
    files: {
      mediaUrl: async (path) => nodeRequire('url').pathToFileURL(path).href,
      exists: (p) => node.fs.existsSync(p),
      join: (...parts) => node.path.join(...parts),
      dirname: (p) => node.path.dirname(p),
      desktop: node.path.join(node.os.homedir(), 'Desktop'),
      tmp: node.os.tmpdir(),
      readProject: (folder) => readProject(node, folder),
      packageFiles: (jsonPath) => packageFiles(node, jsonPath),
      createZip: (jsonPath, zipPath) => createZip(node, zip, packageFiles(node, jsonPath), zipPath),
      unzip: (zipPath, target) => unzip(node, zip, zipPath, target),
      removeFolder: (p) => node.fs.rmSync(p, { recursive: true, force: true }),
      importFolder: (projectFolder, name) => importFolder(node, projectFolder, name),
      isDirectory: (p) => node.fs.statSync(p).isDirectory(),
      readText: (p) => node.fs.readFileSync(p, 'utf8'),
      writeEmbedded: (data) => writeEmbeddedImages(node, data),
      restoreExpressions: (data) => {
        restoreAll(data);
      },
      cancelFile: () => {
        const path = node.path.join(node.os.tmpdir(), 'blitframe-import-cancel-' + Date.now());
        return {
          path: path.replace(/\\/g, '/'),
          trigger: () => node.fs.writeFileSync(path, 'cancel'),
          remove: () => node.fs.rmSync(path, { force: true }),
        };
      },
      seedPath: root + '/host/importer/templates/gradient-seed-26.3.json',
    },
    history,
    store,
    chooseFolder: (title, start) => dialog(true, title, start),
    chooseFile: (title, start, types) => dialog(false, title, start, types),
    chooseFiles: (title) => {
      const result = (window as any).cep.fs.showOpenDialogEx(true, false, title, '', []);
      return result.err === 0 && result.data ? (result.data as string[]).map((f) => fromDialog(String(f))) : [];
    },
    chooseSaveFile: (title, folder, name) => {
      const result = (window as any).cep.fs.showSaveDialogEx(title, folder, ['json'], name);
      return result.err === 0 && result.data ? fromDialog(String(result.data)) : null;
    },
    openFolder: (folder) => {
      if (node.os.platform() === 'win32') {
        node.childProcess.spawn('explorer', [folder.replace(/\//g, '\\')], { detached: true, stdio: 'ignore' }).unref();
      } else {
        node.childProcess.spawn('open', [folder], { detached: true, stdio: 'ignore' }).unref();
      }
    },
    openUrl: (url) => cs.openURLInDefaultBrowser(url),
    copyText,
    theme: () => {
      const c = cs.getHostEnvironment().appSkinInfo.panelBackgroundColor.color;
      return {
        background: 'rgb(' + Math.round(c.red) + ',' + Math.round(c.green) + ',' + Math.round(c.blue) + ')',
        light: (c.red * 299 + c.green * 587 + c.blue * 114) / 1000 > 128,
      };
    },
    onThemeChange: (fn) => cs.addEventListener('com.adobe.csxs.events.ThemeColorChanged', fn),
    helpUrl: HELP_URL,
    agents: (fresh) => detectAgents(node, fresh),
    agentSignIn: (agent) => agent.command && openTerminal(node, agent.command, agent.login),
    agentModels: (agent) => {
      const cached = catalogs.get(agent);
      if (cached) return cached;
      const result = discoverModels(node, agent).then((found) => {
        if (!found.models.length) catalogs.delete(agent);
        return found;
      });
      catalogs.set(agent, result);
      return result;
    },
    runAgent: (request, onEvent) => {
      let cancelled = false;
      let inner: RunHandle | null = null;
      let closeServers: () => void = () => undefined;
      const controller = new AbortController();
      const workspace = workspaceOf();
      const session = connection.active;
      const mirror = projectMirror();
      const sameSession = () => connection.active === session && workspaceOf() === workspace;
      const target = request.target;
      let original: unknown;
      const checked = (before: unknown, file: string) => {
        try {
          const notes = layoutNotes(before, parseJson(node.fs.readFileSync(file)));
          return notes.length ? notes : undefined;
        } catch {
          return undefined;
        }
      };
      const cancel = () => {
        cancelled = true;
        controller.abort();
        inner?.cancel();
      };
      // A reload or a closed panel ends the page before the finally blocks below run: the agent would work on alone.
      const leave = () => {
        cancel();
        closeServers();
      };
      window.addEventListener('pagehide', leave);
      const done = (async () => {
        const relay = await startRelay(
          node,
          new URL('/mcp', session.service.apiBase).href,
          // A turn works in the workspace it started in; after a switch its calls are turned away rather than land in the other one.
          async () => {
            if (!sameSession()) throw new Error('The panel switched workspace.');
            return session.auth.accessToken();
          },
          () => session.auth.rejected(),
        );
        let local: Awaited<ReturnType<typeof startLocalMcp>> | null = null;
        closeServers = () => {
          relay.close();
          local?.close();
        };
        try {
          if (cancelled) return;
          local = target
            ? await startLocalMcp(node, [
                {
                  name: 'save_version',
                  description:
                    'Saves a data.json on this computer as the next version of a variation of this project. Asset paths on this computer become the ' +
                    'relative paths the version needs, and files the variation lacks are uploaded. Returns the new version with its id, number and ' +
                    'message. When layers left the frame or began to overlap since this message began, it also returns them as layoutNotes: ' +
                    'estimates to look at, not errors.',
                  inputSchema: {
                    type: 'object',
                    properties: {
                      file: { type: 'string', description: 'Full path of the data.json to save, normally the working file.' },
                      variation: { type: 'string', description: 'The variation that gets the new version. It must exist.' },
                      message: { type: 'string', description: 'What changed, in plain After Effects language.' },
                      expectedHeadVersionId: {
                        type: 'string',
                        description: 'The version expected to be the latest of the variation; head_moved when another was added since.',
                      },
                      restoreFromVersionId: {
                        type: 'string',
                        description: 'Start from this version of the project instead of the latest of the variation.',
                      },
                      name: { type: 'string', description: 'An optional label for the version.' },
                    },
                    required: ['file', 'variation', 'message'],
                  },
                  call: async (args) => {
                    if (!sameSession()) throw new Error('The workspace changed. Return to the original workspace to save.');
                    const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
                    const named = text(args.file);
                    const file = named && node.path.resolve(request.folder, named);
                    const variation = text(args.variation);
                    if (!file || !variation) throw new Error('file and variation are required.');
                    try {
                      const version = await mirror.save(
                        session.api,
                        http,
                        {
                          projectId: target.projectId,
                          variation,
                          file,
                          message: text(args.message) ?? '',
                          expectedHeadVersionId: text(args.expectedHeadVersionId),
                          restoreFromVersionId: text(args.restoreFromVersionId),
                          name: text(args.name),
                        },
                        controller.signal,
                      );
                      return JSON.stringify(original ? { ...version, layoutNotes: checked(original, file) } : version);
                    } catch (err) {
                      if (err instanceof ApiError) throw new Error(err.code + ': ' + err.message);
                      throw err;
                    }
                  },
                },
              ])
            : null;
          if (cancelled) return;
          const started = Date.now();
          const copy = request.base ? await mirror.prepare(session.api, request.base, controller.signal).catch(() => undefined) : undefined;
          try {
            if (cancelled) return;
            if (!sameSession()) throw new Error('The workspace changed. Return to the original workspace to send this message.');
            if (request.base)
              onEvent({ kind: 'workingCopy', source: copy ? (copy.hit ? 'cache' : 'download') : 'unavailable', ms: Date.now() - started });
            let map = '';
            if (copy)
              try {
                original = JSON.parse(node.fs.readFileSync(copy.file, 'utf8'));
                const text = outline(original);
                if (text) {
                  map = node.path.join(node.path.dirname(copy.file), 'outline.txt');
                  node.fs.writeFileSync(map, text);
                }
              } catch {
                map = '';
              }
            const turn =
              (request.base
                ? '\nSelected version: ' +
                  request.base.id +
                  (request.base.latest
                    ? ', the latest of its variation. Pass it as expectedHeadVersionId in the first save to that variation. On head_moved, read the latest version again.'
                    : ', not the latest of its variation. Start from it: pass it as restoreFromVersionId in the first save to that variation, without expectedHeadVersionId.')
                : '') +
              (copy
                ? '\nWorking file, already that version: ' +
                  JSON.stringify(copy.file) +
                  '.' +
                  (map
                    ? ' Outline of it as this message began, every composition and layer with its text, files, size, place and timing: ' +
                      JSON.stringify(map) +
                      '. It does not follow your edits.'
                    : '') +
                  (copy.unresolved.length
                    ? ' Assets with no copy on this computer, which keep their relative paths: ' + copy.unresolved.join(', ') + '.'
                    : '')
                : target
                  ? request.base
                    ? '\nThe working file could not be prepared. Download the selected version (get_file_url) into ' +
                      JSON.stringify(node.path.dirname(mirror.variationFile(target.projectId, request.base.variation))) +
                      ', edit it there and save it with save_version.'
                    : '\nWrite the first data.json to ' +
                      JSON.stringify(mirror.variationFile(target.projectId, target.variation)) +
                      ' and save it with save_version.'
                  : '');
            const instructions = request.instructions + turn;
            // A resumed chat goes by what it remembers over its instructions, and someone else may have made versions since its last turn.
            const lead = request.agent === 'codex' ? instructions : turn.trim();
            const prompt = request.session && lead ? lead + '\n\n' + request.prompt : request.prompt;
            inner = runAgent(node, { ...request, instructions, prompt, mcpUrl: relay.url, localMcpUrl: local?.url }, onEvent);
            await inner.done;
          } finally {
            local?.close();
          }
        } finally {
          closeServers();
        }
      })()
        .catch((err) => onEvent({ kind: 'error', message: err instanceof Error ? err.message : String(err) }))
        .finally(() => window.removeEventListener('pagehide', leave));
      return { done, steer: (text) => inner?.steer?.(text) ?? false, answered: () => inner?.answered?.() ?? false, cancel };
    },
    checkUpdate: () => (release ? checkForUpdate(http, store, version) : Promise.resolve(null)),
    devEval: release ? undefined : (script: string) => new Promise<string>((resolve) => cs.evalScript(script, resolve)),
  };
}

function readVersion(node: NodeApis, root: string): string {
  try {
    const xml = node.fs.readFileSync(root + '/CSXS/manifest.xml', 'utf8');
    return (xml.match(/ExtensionBundleVersion="([^"]+)"/) || [])[1] || '';
  } catch {
    return '';
  }
}

function dialog(chooseFolder: boolean, title: string, initial?: string, types?: string[]): string | null {
  const result = (window as any).cep.fs.showOpenDialogEx(false, chooseFolder, title, initial ?? '', types ?? []);
  return result.err === 0 && result.data && result.data.length ? fromDialog(String(result.data[0])) : null;
}

// A dialog may answer with a file URL or a plain path, and a plain path can hold a % of its own, as in "Sale 50%.png".
function fromDialog(f: string): string {
  const path = f.replace(/^file:\/\//, '');
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
