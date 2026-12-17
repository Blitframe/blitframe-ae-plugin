import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { CompositionInfo, CompositionList, ExporterFont } from '../../shared/bridge';
import { ImportInterrupted, type FontFile, type PublishTarget, type Published } from '../../core/blitframe/publish';
import { dialogFolder, fileOf, folderOf, jsonName } from '../../core/exporter/destination';
import { formatSize, plural, safeName } from '../../core/format';
import { totalSize } from '../../core/files/package';
import type { Usage } from '../../core/blitframe/types';
import { Icon } from '../components/Icon';
import { compSettings, destinationFor, exportComposition, projectSettings } from '../flows';
import { errorMessage, isCancel, useConnection } from '../hooks';
import { useServices } from '../services';
import { useValidator, type ValidatorSent } from '../validator';
import { ExportRun, itemFindings, type ResendChoice, type Run, type RunItem, type Target } from './ExportRun';
import { FontsView } from './FontsView';

interface SaveNotice {
  target: Target;
  list: CompositionInfo[];
  gradients: number;
  neverSaved: boolean;
  quiet: boolean;
  to: Link | null;
}

interface FontsAsk {
  comp: string;
  fonts: ExporterFont[];
  answer: (fonts: ExporterFont[] | null) => void;
}

export type Link = { versionName?: string } & (
  { kind: 'new'; name: string; folderId?: string | null } | { kind: 'existing'; projectId: string; projectName: string; variation: string }
);

const STEP: Record<string, string> = { zipping: 'Packing', uploading: 'Uploading', importing: 'Blitframe is importing it' };

export interface Exports {
  running: boolean;
  // The finished items, or null when the run did not start, such as while a question about saving or a clash waits for an answer.
  // Quiet runs keep the panel as it is and show progress on the button; the run screen opens only when it needs an answer or fails.
  // to sends a single composition to that ad instead of the one it is linked to.
  requestExport: (target: Target, list: CompositionInfo[], quiet?: boolean, to?: Link) => Promise<RunItem[] | null>;
  progress: { step: string; fraction: number | null; importing: boolean } | null;
  importingProjectId?: string;
  attention: 'Save required' | 'Review fonts' | 'Review composition' | 'Check upload status' | 'Upload failed' | null;
  failure?: { message: string; retry: () => void; dismiss: () => void; retryLabel: string };
  cancel: () => Promise<void>;
  chooseDestination: (comp: CompositionInfo) => string | null;
  dismiss: () => void;
  banners: ReactNode;
  screen: ReactNode | null;
}

// An export run, from the save checks to the Done screen, for a folder on this computer or for Blitframe.
// A panel upload stays open through save prompts and retries. Only publishing or dismissing it ends the task.
export function useExports(
  project: CompositionList | null,
  refresh: () => Promise<void>,
  onOpenReport: (path: string) => void,
  upload?: { workspaceId: string; documentId?: string; onComplete: (published: Published | null) => void },
): Exports {
  const services = useServices();
  const { host, history, files } = services;
  const connection = useConnection();
  const validator = useValidator();
  const [run, setRun] = useState<Run | null>(null);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const [clash, setClash] = useState<string | null>(null);
  const [fontsAsk, setFontsAsk] = useState<FontsAsk | null>(null);
  const fontEdits = useRef(new Map<string, ExporterFont>());
  const items = useRef<RunItem[]>([]);
  const sentAnyway = useRef(new Set<number>());
  const decisions = useRef(new Map<number, Exclude<ResendChoice, string>>());
  const askedFonts = useRef(new Map<number, { workspace: string; files: FontFile[] }>());
  const abort = useRef<AbortController | null>(null);
  const stop = useRef(false);
  const afterSave = useRef<{ target: Target; list: CompositionInfo[]; quiet: boolean; to: Link | null } | null>(null);
  const quiet = useRef(false);
  const destination = useRef<Link | null>(null);
  const source = useRef(project);
  // Set at once, where run is only seen after the next render: an upload queued behind this one asks straight after it ends.
  const active = useRef(false);
  const [quietRun, setQuietRun] = useState(false);
  const onComplete = upload?.onComplete;
  const completeRef = useRef(onComplete);
  useEffect(() => {
    completeRef.current = onComplete;
  });

  const signedIn = connection.status === 'signedIn';
  const workspaceId = upload?.workspaceId ?? (signedIn ? connection.identity.workspaceId : '');
  const connected = () => {
    const current = services.connection.current;
    return current.status === 'signedIn' && current.identity.workspaceId === workspaceId;
  };
  const running = !!run && !run.finished;

  // Composition ids can be reused in another document while a queued export or a save prompt waits.
  const sameDocument = async () => {
    if (!upload?.documentId) return true;
    try {
      if ((await host.projectInfo()).documentId === upload.documentId) return true;
      setClash('The After Effects project changed. Reopen the original project and upload the composition again.');
    } catch (err) {
      setClash(errorMessage(err));
    }
    setNotice(null);
    return false;
  };

  // Two compositions with the same name get the same default folder; exporting both would leave only the second one's files.
  const findClash = (list: CompositionInfo[]): string | null => {
    const byPath = new Map<string, CompositionInfo[]>();
    for (const comp of list) {
      const dest = destinationFor(services, project, comp);
      if (!dest) continue;
      const key = dest.replace(/\\/g, '/').toLowerCase();
      byPath.set(key, [...(byPath.get(key) ?? []), comp]);
    }
    const same = [...byPath.values()].find((group) => group.length > 1);
    if (!same) return null;
    return (
      plural(same.length, 'selected composition', 'selected compositions') +
      ' named "' +
      same[0].name +
      '" would save to the same file. Choose another folder for one of them.'
    );
  };

  const linkFor = (comp: CompositionInfo): Link => {
    const link = signedIn ? history.link(project, comp.id, workspaceId) : null;
    return link
      ? { kind: 'existing', projectId: link.projectId, projectName: link.projectName, variation: link.variation }
      : { kind: 'new', name: comp.name };
  };

  // Bodymovin's Save dialog: it opens on the composition's own file, else on the default folder with data.json (or the composition's
  // name), and the folder chosen becomes the starting point for the next composition.
  const chooseDestination = (comp: CompositionInfo): string | null => {
    const settings = projectSettings(services);
    const chosen = history.destination(project, comp.id);
    const start = chosen
      ? folderOf(chosen)
      : (dialogFolder(settings, project?.projectFolder ?? null, services.store.get<string | null>('lastDestinationFolder', null)) ?? files.desktop);
    const picked = services.chooseSaveFile('Choose where to save ' + comp.name, start, chosen ? fileOf(chosen) : jsonName(settings, comp.name));
    if (!picked) return null;
    const path = /\.json$/i.test(picked) ? picked : picked + '.json';
    history.setDestination(project, comp.id, path);
    services.store.set('lastDestinationFolder', folderOf(path));
    void refresh();
    return path;
  };

  const commit = (patch?: Partial<Run>) => setRun((r) => r && { ...r, ...patch, items: items.current.map((i) => ({ ...i })) });

  const update = (index: number, patch: Partial<RunItem>) => {
    items.current[index] = { ...items.current[index], ...patch };
    commit();
  };

  const showValidator = (target: Target) => {
    const all = items.current.flatMap(itemFindings);
    const sent = items.current.length === 1 ? items.current[0].published : null;
    const link: ValidatorSent | null = target === 'blitframe' && sent ? { projectId: sent.projectId, versionId: sent.version.id } : null;
    validator.set({ status: 'done', findings: all, sent: link });
  };

  // A send always adds the next version, whatever was added in Blitframe since: the others stay in the list.
  // Once the person chooses Send anyway, later sends of that composition in this run no longer stop at Blitframe's problems.
  // The font licence covers only the fonts the question named for that composition: a font it did not name is asked about again.
  const publish = async (index: number, signal: AbortSignal, choice?: ResendChoice): Promise<void> => {
    if (choice === 'anyway') sentAnyway.current.add(index);
    if (typeof choice === 'object') decisions.current.set(index, choice);
    const item = items.current[index];
    const link = destination.current ?? linkFor(item.comp);
    if (!connected()) return update(index, { state: 'cancelled' });
    try {
      update(index, { state: 'running', error: null, fix: null });
      const published = item.resume ? await item.resume(signal) : await sendPackage(index, link, signal);
      if (!published) return;
      const before = history.link(source.current, item.comp.id, workspaceId);
      history.setLink(source.current, item.comp.id, {
        ...(before?.projectId === published.projectId ? { folderId: before.folderId } : {}),
        projectId: published.projectId,
        projectName: link.kind === 'new' ? link.name : link.projectName,
        variation: link.kind === 'new' ? 'main' : link.variation,
        versionId: published.version.id,
        workspaceId,
      });
      update(index, { state: 'done', published, step: 'Done', fraction: 1 });
    } catch (err) {
      if (isCancel(err)) return update(index, { state: 'cancelled', error: null });
      update(index, { state: 'failed', error: errorMessage(err), resume: err instanceof ImportInterrupted ? err.resume : undefined });
    }
  };

  const sendPackage = async (index: number, link: Link, signal: AbortSignal): Promise<Published | void> => {
    const item = items.current[index];
    const target: PublishTarget =
      link.kind === 'new'
        ? { kind: 'new', name: link.name, folderId: link.folderId }
        : { kind: 'existing', projectId: link.projectId, variation: link.variation, expectedHeadVersionId: null };
    update(index, { step: 'Checking your plan', fraction: null, importing: false, projectId: undefined });
    const refused = await planRefuses(item.jsonPath, 0, signal);
    if (signal.aborted || !connected()) return update(index, { state: 'cancelled' });
    if (refused) return update(index, { state: 'failed', error: refused });
    update(index, { step: 'Checking with Blitframe' });
    // A check that cannot run lets the upload go ahead; Blitframe checks the version again when it takes it.
    const checked = await services.blitframe.check(item.jsonPath, item.result?.fonts ?? [], signal).catch(() => null);
    if (signal.aborted || !connected()) return update(index, { state: 'cancelled', error: null });
    update(index, { check: checked?.check ?? null });
    if (checked?.check.problems.length && !sentAnyway.current.has(index))
      return update(index, {
        state: 'failed',
        fix: 'check',
        error: "Blitframe can't render it as it is; the Validator says why. Fix it in After Effects, or send anyway.",
      });
    const decision = decisions.current.get(index);
    const available = checked?.fonts ?? [];
    const missing = [
      ...available.map((f) => ({ name: f.name, label: f.label, suggestedSlug: f.suggestedSlug, suggestedLabel: f.suggestedLabel, local: true })),
      ...(checked?.check.missingFonts ?? []).map((f) => ({
        name: f.name,
        label: f.family + ' ' + f.style,
        suggestedSlug: f.suggestedSlug,
        suggestedLabel: f.suggestedLabel,
        local: false,
      })),
    ];
    if (missing.length && !decision) {
      askedFonts.current.set(index, { workspace: workspaceId, files: available });
      return update(index, { state: 'failed', fix: 'fonts', missing, error: 'Choose how to handle missing fonts.' });
    }
    const fonts = decision?.include ? available : [];
    const asked = askedFonts.current.get(index);
    const fontLicenseAccepted =
      fonts.length > 0 &&
      asked?.workspace === workspaceId &&
      asked.files.length === fonts.length &&
      fonts.every((f) =>
        asked.files.some((a) => a.name === f.name && a.label === f.label && a.rel === f.rel && a.full === f.full && a.size === f.size),
      );
    if (decision?.include && !fontLicenseAccepted) {
      decisions.current.delete(index);
      return update(index, { state: 'failed', fix: null, error: 'The available fonts changed. Check them again before uploading.' });
    }
    // The fonts count toward the project's size too, so with fonts the size is asked again.
    if (fonts.length) {
      update(index, { step: 'Checking your plan' });
      const tooBig = await planRefuses(item.jsonPath, totalSize(fonts), signal);
      if (tooBig) return update(index, { state: 'failed', error: tooBig });
    }
    if (signal.aborted || !connected()) return update(index, { state: 'cancelled' });
    update(index, { step: 'Packing' });
    return services.blitframe.publish(item.jsonPath, target, {
      versionName: link.versionName ?? item.comp.name,
      replacements: decision?.replacements,
      fontLicenseAccepted,
      fonts,
      sources: item.result?.sources,
      signal,
      onProgress: (p) =>
        update(index, { step: STEP[p.step] ?? item.step, fraction: p.fraction, importing: p.step === 'importing', projectId: p.projectId }),
    });
  };

  // The two refusals Blitframe gives only after a whole upload, asked first: a Free workspace stores nothing, and a project has a size
  // limit on each plan. Blitframe still checks everything; a check that cannot run lets the upload go ahead.
  const planRefuses = async (jsonPath: string, fontBytes: number, signal: AbortSignal): Promise<string | null> => {
    let usage: Usage;
    try {
      usage = await services.blitframe.usage(signal);
    } catch {
      return null;
    }
    if (usage.unlimited) return null;
    if (usage.plan === 'Free') return "This workspace is on Free, which doesn't store files. Start the free trial in the console, then send again.";
    const max = usage.limits.maxProjectBytes;
    let size: number;
    try {
      size = totalSize(files.packageFiles(jsonPath).filter((f) => !f.rel.startsWith('fonts/'))) + fontBytes;
    } catch {
      return null;
    }
    if (max !== null && size > max)
      return (
        'data.json and its files total ' +
        formatSize(size) +
        ', more than the ' +
        formatSize(max) +
        ' a project can be on your plan. Remove or shrink files, or choose a larger plan in the console.'
      );
    return null;
  };

  const cleanup = () => {
    for (const item of items.current) {
      if (!item.temp) continue;
      try {
        files.removeFolder(files.dirname(item.jsonPath));
      } catch {
        // a temporary folder left behind is cleared with the system's temp files
      }
    }
  };

  // The font licence is asked again for every upload: a licence can end.
  const finish = () => {
    const published = items.current[0]?.published ?? null;
    cleanup();
    items.current = [];
    setRun(null);
    completeRef.current?.(published);
  };

  const runExports = async (target: Target, list: CompositionInfo[]): Promise<RunItem[]> => {
    active.current = true;
    source.current = project;
    const started = Date.now();
    const controller = new AbortController();
    abort.current = controller;
    stop.current = false;
    fontEdits.current.clear();
    sentAnyway.current.clear();
    decisions.current.clear();
    askedFonts.current.clear();
    items.current = list.map((comp) => {
      // A pending retry must keep its exact files, even if another export later uses the same destination.
      const dest = target === 'folder' ? destinationFor(services, project, comp) : null;
      return {
        comp,
        jsonPath: dest ?? files.join(files.tmp, 'Blitframe export', safeName(comp.name) + '-' + comp.id + '-' + started, 'data.json'),
        temp: !dest,
        state: 'waiting',
        step: '',
        fraction: null,
        result: null,
        published: null,
        check: null,
        error: null,
        fix: null,
      };
    });
    setRun({ target, items: items.current.map((i) => ({ ...i })), finished: false, stopping: false, seconds: 0 });
    validator.set({ status: 'checking', findings: [], sent: null });

    for (let i = 0; i < items.current.length; i++) {
      if (stop.current) {
        update(i, { state: 'cancelled' });
        continue;
      }
      const item = items.current[i];
      update(i, { state: 'running', step: 'Reading the composition', fraction: null });
      const result = await exportComposition(
        services,
        item.comp,
        item.jsonPath,
        (p) => update(i, { fraction: p.fraction, step: p.message ?? items.current[i].step }),
        // Uploads send only the fonts Blitframe lacks, after asking; Bundle fonts is for exports to a folder.
        target === 'blitframe' ? { ...compSettings(services, project, item.comp), bundleFonts: false } : compSettings(services, project, item.comp),
        // Blitframe finds a font by its family and style, which After Effects already gave, so a send never stops to ask.
        (fonts) =>
          new Promise((resolve) => {
            if (target === 'blitframe') return resolve(fonts.map((f) => fontEdits.current.get(f.fName) ?? f));
            update(i, { step: 'Fonts', fraction: null });
            setFontsAsk({
              comp: item.comp.name,
              fonts: fonts.map((f) => fontEdits.current.get(f.fName) ?? f),
              answer: (answer) => {
                setFontsAsk(null);
                for (const f of answer ?? []) fontEdits.current.set(f.fName, f);
                resolve(answer);
              },
            });
          }),
      ).catch((err) => {
        update(i, { state: 'failed', error: errorMessage(err) });
        return null;
      });
      if (!result) continue;
      if (result.ok && !item.temp) history.recordExport(project, item.comp.id, item.jsonPath, Date.now(), result.reportPath);
      if (result.cancelled) {
        update(i, { state: 'cancelled', result });
        continue;
      }
      if (!result.ok) {
        update(i, { state: 'failed', result, error: result.findings.find((f) => f.severity === 'error')?.message ?? 'The export failed.' });
        continue;
      }
      update(i, { result, state: target === 'folder' ? 'done' : 'running', fraction: target === 'folder' ? 1 : null });
      if (target === 'blitframe') await publish(i, controller.signal);
    }

    abort.current = null;
    active.current = false;
    const seconds = (Date.now() - started) / 1000;
    showValidator(target);
    const done = items.current.map((i) => ({ ...i }));
    if (quiet.current && done.every((i) => i.state === 'cancelled')) finish();
    else if (done.every((i) => i.state === 'done') && (quiet.current || projectSettings(services).skipDoneView)) finish();
    else commit({ finished: true, stopping: false, seconds });
    void refresh();
    return done;
  };

  const requestExport = async (target: Target, list: CompositionInfo[], silent = false, to?: Link): Promise<RunItem[] | null> => {
    if (!list.length) return null;
    if (upload && !(await sameDocument())) return null;
    if (active.current || running || services.exporter.busy) {
      setClash('An export is already running. Send again when it finishes.');
      return null;
    }
    destination.current = to ?? null;
    quiet.current = silent;
    setQuietRun(silent);
    let gradients = 0;
    let unsaved = false;
    let neverSaved = false;
    try {
      for (const comp of list) {
        const check = await host.exportCheck(comp.id);
        gradients += check.gradients;
        unsaved = unsaved || !check.saved || check.dirty;
        neverSaved = neverSaved || !check.saved;
      }
    } catch {
      gradients = 0;
    }
    // The exporter names the export after the project file, so a project never saved cannot export; asked before the Save dialog, since
    // where a composition exports is remembered per project file.
    if (neverSaved) {
      setNotice({ target, list, gradients, neverSaved, quiet: silent, to: to ?? null });
      return null;
    }
    if (target === 'folder') {
      for (const comp of list) {
        if (!destinationFor(services, project, comp) && !chooseDestination(comp)) return null;
      }
    }
    const clashing = findClash(list);
    setClash(clashing);
    if (clashing) return null;
    // The exporter reads gradient colours from the saved project file, so a composition with gradients needs the latest changes saved.
    if (gradients && unsaved) {
      setNotice({ target, list, gradients, neverSaved, quiet: silent, to: to ?? null });
      return null;
    }
    return runExports(target, list);
  };

  // The export starts again once the list has re-read the saved project, so it sees the project's file and its remembered folders.
  const saveAndExport = async (target: Target, list: CompositionInfo[], silent: boolean, to: Link | null) => {
    if (upload && !(await sameDocument())) return;
    try {
      if (!(await host.saveProject())) return;
    } catch {
      return;
    }
    setNotice(null);
    afterSave.current = { target, list, quiet: silent, to };
    await refresh();
  };

  useEffect(() => {
    const pending = afterSave.current;
    if (!pending || !project) return;
    afterSave.current = null;
    const list = pending.list.map((c) => project.items.find((x) => x.id === c.id)).filter((c): c is CompositionInfo => !!c);
    if (!list.length) setClash('The composition is no longer in the After Effects project.');
    else void requestExport(pending.target, list, pending.quiet, pending.to ?? undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);

  const cancel = async () => {
    stop.current = true;
    commit({ stopping: true });
    fontsAsk?.answer(null);
    abort.current?.abort();
    if (items.current.some((i) => i.state === 'running' && !i.result)) await services.exporter.cancel();
  };

  const resend = async (index: number, choice?: ResendChoice) => {
    if (!run || active.current) return;
    active.current = true;
    const controller = new AbortController();
    abort.current = controller;
    setQuietRun(quiet.current);
    commit({ finished: false });
    await publish(index, controller.signal, choice);
    abort.current = null;
    active.current = false;
    showValidator(run.target);
    if (quiet.current && items.current.every((i) => i.state === 'done' || i.state === 'cancelled')) {
      finish();
      void refresh();
      return;
    }
    commit({ finished: true });
  };

  const dismiss = () => {
    setNotice(null);
    setClash(null);
  };

  const saveText =
    notice &&
    (notice.neverSaved
      ? 'Save the project first: a project that has never been saved cannot be exported.'
      : 'Save the project first: the colours of its ' + plural(notice.gradients, 'gradient', 'gradients') + ' are read from the saved file.');

  const banners = (
    <>
      {clash && (
        <div className="banner" data-clash-notice>
          <p title={clash}>{clash}</p>
          <button className="icon" aria-label="Dismiss" onClick={onComplete ? finish : () => setClash(null)}>
            <Icon name="close" />
          </button>
        </div>
      )}

      {notice && (
        <div className="banner" data-save-notice>
          <p title={saveText || undefined}>{saveText}</p>
          <button onClick={() => void saveAndExport(notice.target, notice.list, notice.quiet, notice.to)}>Save and export</button>
          {onComplete && <button onClick={finish}>Cancel upload</button>}
          {!notice.neverSaved && (
            <button
              onClick={async () => {
                if (upload && !(await sameDocument())) return;
                if (active.current || running || services.exporter.busy) return;
                setNotice(null);
                destination.current = notice.to;
                quiet.current = notice.quiet;
                setQuietRun(notice.quiet);
                void runExports(notice.target, notice.list);
              }}
            >
              Export anyway
            </button>
          )}
        </div>
      )}
    </>
  );

  const failed = !!run?.finished && run.items.some((i) => i.state !== 'done');
  const attention = (): Exports['attention'] => {
    if (notice) return 'Save required';
    if (clash) return 'Upload failed';
    if (!failed) return null;
    const item = run.items[0];
    if (item.fix === 'fonts') return 'Review fonts';
    if (item.fix === 'check') return 'Review composition';
    return item.resume ? 'Check upload status' : 'Upload failed';
  };
  const current = run && !run.finished ? (run.items.find((i) => i.state === 'running') ?? null) : null;
  const progress = running && quietRun ? { step: current?.step ?? '', fraction: current?.fraction ?? null, importing: !!current?.importing } : null;

  const retryExport =
    run && !run.items[0]?.result?.ok && (onComplete || run.items[0]?.result?.scriptsBlocked)
      ? () => {
          cleanup();
          setRun(null);
          void requestExport(
            run.target,
            run.items.filter((i) => i.state !== 'done').map((i) => i.comp),
            !!onComplete,
            destination.current ?? undefined,
          );
        }
      : undefined;
  const issue = failed && run && !run.items[0].fix ? run.items[0] : null;
  const screen =
    run && fontsAsk ? (
      <FontsView key={fontsAsk.comp} comp={fontsAsk.comp} fonts={fontsAsk.fonts} onContinue={fontsAsk.answer} onCancel={() => void cancel()} />
    ) : run && (!quietRun || failed) ? (
      <ExportRun
        run={run}
        onResend={(i, choice) => void resend(i, choice)}
        onRetryExport={retryExport}
        onCancel={() => void cancel()}
        onDone={finish}
        onOpenReport={onOpenReport}
      />
    ) : null;

  return {
    running,
    requestExport,
    progress,
    importingProjectId: run?.items[0]?.projectId,
    attention: attention(),
    failure:
      issue && onComplete
        ? {
            message: issue.error || 'The composition could not be sent.',
            retry: issue.result?.scriptsBlocked
              ? () => void host.openScriptingSettings().then((allowed) => allowed && retryExport?.())
              : () => (issue.result?.ok ? void resend(0) : retryExport?.()),
            retryLabel: issue.resume
              ? 'Check status'
              : issue.result?.scriptsBlocked
                ? 'Open settings'
                : issue.result?.ok
                  ? 'Retry upload'
                  : 'Retry export',
            dismiss: finish,
          }
        : undefined,
    cancel,
    chooseDestination,
    dismiss,
    banners,
    screen,
  };
}
