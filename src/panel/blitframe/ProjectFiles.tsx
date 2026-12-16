import { useEffect, useRef, useState } from 'react';
import type { ProjectFile } from '../../shared/bridge';
import { Icon } from '../components/Icon';
import { Pager, useLocalPage } from '../components/Paging';
import { errorMessage } from '../hooks';
import { useServices } from '../services';
import { MediaPreview, fileInfo, mediaKind } from './MediaPreview';

export const nameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;

export function ProjectFiles({ attached, onAdd, onClose }: { attached: string[]; onAdd: (paths: string[]) => void; onClose: () => void }) {
  const { host, blitframe } = useServices();
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<ProjectFile[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState(new Set<string>());
  const [preview, setPreview] = useState<ProjectFile | null>(null);
  const previewButton = useRef<HTMLButtonElement | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    searchInput.current?.focus();
    return () => el.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([host.projectFiles(), blitframe.attachmentExtensions(signal)])
      .then(([items, extensions]) => {
        if (signal.aborted) return;
        const seen = new Set<string>();
        setFiles(
          items.filter(({ path }) => {
            if (seen.has(path) || !extensions.includes(path.slice(path.lastIndexOf('.')).toLowerCase())) return false;
            seen.add(path);
            return true;
          }),
        );
      })
      .catch((err) => !signal.aborted && setError(errorMessage(err)));
    return () => controller.abort();
  }, [host, blitframe, attempt]);

  useEffect(() => {
    if (preview) back.current?.focus();
    else previewButton.current?.focus({ preventScroll: true });
  }, [preview]);
  const q = search.trim().toLowerCase();
  const matches = (files ?? []).filter((f) => !q || [f.name, f.folder, f.path, mediaKind(f.path)].some((s) => s.toLowerCase().includes(q)));
  const page = useLocalPage(matches, q, 50);
  const checkbox = (file: ProjectFile) => (
    <input
      type="checkbox"
      checked={attached.includes(file.path) || picked.has(file.path)}
      disabled={attached.includes(file.path)}
      onChange={(e) => {
        const next = new Set(picked);
        if (e.target.checked) next.add(file.path);
        else next.delete(file.path);
        setPicked(next);
      }}
    />
  );
  return (
    <dialog
      className="dialog project-files"
      aria-label="After Effects project files"
      style={{ ['--rows' as string]: preview ? 5 : (files?.length ?? 3) }}
      ref={dialog}
      onCancel={(e) => {
        if (!preview) return onClose();
        e.preventDefault();
        setPreview(null);
      }}
      data-project-files
    >
      <div className="dialog-head">
        {preview ? (
          <button className="quiet files-back" ref={back} onClick={() => setPreview(null)} data-files-back>
            <Icon name="back" /> Back to files
          </button>
        ) : (
          <>
            <h2>Project files</h2>
            <span className="file-hint muted">Click a thumbnail to preview</span>
          </>
        )}
        <button className="icon" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {preview && (
        <div className="file-inspector" data-file-inspector>
          <MediaPreview path={preview.path} large />
          <label className="file-detail" title={preview.path}>
            {checkbox(preview)}
            <span>
              <strong>{nameOf(preview.path)}</strong>
              <span className="muted">{fileInfo(preview)}</span>
              {preview.name !== nameOf(preview.path) && <span>{preview.name}</span>}
              <span className="muted">{preview.path}</span>
            </span>
          </label>
        </div>
      )}
      <div className="files-browser" hidden={!!preview}>
        <input
          type="search"
          ref={searchInput}
          aria-label="Search project files"
          placeholder="Search files and folders"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="file-rows" key={q + '/' + page.controls.index}>
          {error ? (
            <p role="alert">
              {error}{' '}
              <button
                className="link"
                onClick={() => {
                  setError('');
                  setAttempt(attempt + 1);
                }}
              >
                Retry
              </button>
            </p>
          ) : !files ? (
            <p role="status">Reading project files…</p>
          ) : !files.length ? (
            <p className="muted">No supported source files found. Import footage or relink missing files in After Effects.</p>
          ) : (
            !matches.length && <p className="muted">No matching files</p>
          )}
          {page.items.map((item) => {
            const { name, path, folder } = item;
            const added = attached.includes(path);
            const file = nameOf(path);
            const parts = path.split(/[\\/]/);
            const directory = parts[parts.length - 2];
            const source = [added && 'Attached', folder, directory && directory !== folder && directory, name !== file && name]
              .filter(Boolean)
              .join(' · ');
            return (
              <div key={path} className={'project-file' + (picked.has(path) || added ? ' picked' : '')}>
                <button
                  className="file-thumb"
                  type="button"
                  title={'Preview ' + file}
                  aria-label={'Preview ' + file}
                  onClick={(e) => {
                    previewButton.current = e.currentTarget;
                    setPreview(item);
                  }}
                  data-preview-file
                >
                  <MediaPreview path={path} />
                </button>
                <label title={fileInfo(item) + '\n' + path}>
                  <span className="file-text">
                    <strong className="ellipsis">{file}</strong>
                    <span className="muted ellipsis">{fileInfo(item)}</span>
                    {source && <span className="muted ellipsis">{source}</span>}
                  </span>
                  {checkbox(item)}
                </label>
              </div>
            );
          })}
        </div>
        <Pager controls={page.controls} label="project files" />
      </div>
      <div className="dialog-foot">
        <span className="muted file-total" aria-live="polite">
          {files && (picked.size ? picked.size + ' selected' : matches.length + (matches.length === 1 ? ' file' : ' files'))}
        </span>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!picked.size} onClick={() => onAdd([...picked])} data-project-files-add>
          {picked.size ? 'Add ' + picked.size + (picked.size === 1 ? ' file' : ' files') : 'Add files'}
        </button>
      </div>
    </dialog>
  );
}
