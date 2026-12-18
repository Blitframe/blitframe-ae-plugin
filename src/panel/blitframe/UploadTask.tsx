import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Published } from '../../core/blitframe/publish';
import type { CompositionInfo, CompositionList } from '../../shared/bridge';
import { Icon } from '../components/Icon';
import { useExports, type Link } from '../export/useExports';
import { errorMessage } from '../hooks';
import { useServices } from '../services';
import type { AdRef } from './chats';

export interface UploadStatus {
  text: string;
  paused: boolean;
  importingProjectId?: string;
  cancel?: () => void;
  failure?: { message: string; retry: () => void; retryLabel: string };
}

export interface Upload {
  ad: AdRef;
  comp: CompositionInfo;
  to: Link;
  from?: string;
  folderId: string | null;
  workspaceId: string;
  documentId?: string;
  status: UploadStatus;
}

// Each upload owns its export and any questions or failed package, even while its chat is closed.
export function UploadTask({
  upload,
  project,
  open,
  inlineErrors,
  schedule,
  refresh,
  onOpenReport,
  onStatus,
  onComplete,
  onBack,
}: {
  upload: Upload;
  project: CompositionList | null;
  open: boolean;
  inlineErrors: boolean;
  schedule: (start: () => Promise<void>) => Promise<void>;
  refresh: () => Promise<void>;
  onOpenReport: (path: string) => void;
  onStatus: (status: UploadStatus) => void;
  onComplete: (published: Published | null) => void;
  onBack: () => void;
}) {
  const { connection } = useServices();
  const [error, setError] = useState('');
  const exports = useExports(project, refresh, onOpenReport, { workspaceId: upload.workspaceId, documentId: upload.documentId, onComplete });
  const latest = useRef(exports);
  useEffect(() => {
    latest.current = exports;
  });
  const start = useEffectEvent(async () => {
    const current = connection.current;
    if (current.status !== 'signedIn' || current.identity.workspaceId !== upload.workspaceId) return onComplete(null);
    try {
      await latest.current.requestExport('blitframe', [upload.comp], true, upload.to);
    } catch (err) {
      setError(errorMessage(err));
    }
  });
  useEffect(() => {
    let gone = false;
    void schedule(async () => {
      if (!gone) await start();
    });
    return () => {
      gone = true;
    };
  }, [schedule]);

  const { attention, progress, importingProjectId } = exports;
  const paused = !!attention || !!error;
  const text = error
    ? 'Upload failed'
    : (attention ??
      (progress
        ? (progress.step || 'Uploading') + (progress.fraction === null ? '…' : ' · ' + Math.round(progress.fraction * 100) + '%')
        : 'Waiting for After Effects'));
  // Once Blitframe has the ZIP, closing the request cannot cancel its import.
  const cancellable = !!progress && !progress.importing && !paused;
  const failure = inlineErrors ? exports.failure : undefined;
  const message = failure?.message;
  const retryLabel = failure?.retryLabel;
  const report = useEffectEvent(onStatus);
  useEffect(() => {
    report({
      text,
      paused,
      importingProjectId,
      cancel: retryLabel ? () => latest.current.failure?.dismiss() : cancellable ? () => void latest.current.cancel() : undefined,
      failure: message && retryLabel ? { message, retryLabel, retry: () => latest.current.failure?.retry() } : undefined,
    });
  }, [text, paused, importingProjectId, cancellable, message, retryLabel]);

  if (!open || !paused || failure) return null;
  return (
    <>
      <div className="bf-head upload-head">
        <button className="quiet ad-back" onClick={onBack} title="All Compositions" data-back>
          <Icon name="back" /> Compositions
        </button>
        <strong className="ellipsis" title={upload.ad.name}>
          {upload.ad.name}
        </strong>
      </div>
      {error ? (
        <div className="banner" role="alert">
          <p>{error}</p>
          <button onClick={() => onComplete(null)}>Cancel upload</button>
        </div>
      ) : (
        <>
          {exports.banners}
          {exports.screen}
        </>
      )}
    </>
  );
}
