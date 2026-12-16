import { NoThumbnail } from './NoThumbnail';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { ScrollPages } from '../components/ScrollPages';
import { VariationList, variationLabel, type VariationBrowser } from './VariationList';
import { useServices } from '../services';
import type { Page, Version } from '../../core/blitframe/types';
import { ago } from '../../core/format';
import { Icon } from '../components/Icon';
import { useMenu } from '../hooks';
import type { Renders } from './useRenders';
import type { Upload } from './UploadTask';

const ratio = (c?: Version['composition']) => (c ? c.width + ' / ' + c.height : '16 / 9');

// The ad's versions in Blitframe, newest first, each with its video. The chosen one plays on top and opens in After Effects from
// there, as a new composition or in place of the one from this ad; the one in After Effects is marked.
export function VersionsPanel({
  projectId,
  variation,
  firstPage,
  pendingVersion,
  pendingPoster,
  historyReset,
  browser,
  pinned,
  loading,
  empty,
  hereId,
  selectedId,
  autoPlay,
  busy,
  waitingId,
  replaceName,
  upload,
  onCancelUpload,
  listHeight,
  compact,
  renders,
  onSelect: select,
  onOpen,
  onOpenUrl,
  onUpload,
  sendName,
  onSend,
  onRestore,
  onCopy,
}: {
  projectId: string;
  variation: string;
  firstPage: Page<Version> | null;
  pendingVersion?: Version;
  pendingPoster?: string | null;
  historyReset: number;
  browser: VariationBrowser;
  pinned: Version | null;
  loading: boolean;
  empty: ReactNode;
  hereId: string | null;
  selectedId: string | null;
  autoPlay: boolean;
  busy: boolean;
  waitingId: string | null;
  replaceName: string | null;
  upload?: Upload;
  onCancelUpload?: () => void;
  listHeight: number | null;
  compact: boolean;
  renders: Renders;
  onSelect: (v: Version, play?: boolean) => void;
  onOpen: (v: Version, replace: boolean) => void;
  onOpenUrl: (url: string) => void;
  onUpload: (() => void) | null;
  sendName?: string | null;
  onSend?: (() => void) | null;
  onRestore?: (v: Version) => void;
  onCopy?: (v: Version) => void;
}) {
  const { blitframe } = useServices();
  const uploading = upload?.status.text;
  const failed = !!upload?.status.failure;
  const versions = firstPage?.items;
  const hasVariations =
    browser.first?.items.length === 0 ||
    variation !== 'main' ||
    browser.open ||
    !!browser.first?.next ||
    !!browser.first?.items.some((v) => v.name !== 'main');
  const looking = browser.open;
  // The tabbed browser searches variations only. Keep the standalone
  // history search for compositions with multiple pages and no variations.
  const [historySearch, setHistorySearch] = useState<{ reset: number; text: string } | null>(null);
  const standalone = !hasVariations && !!firstPage?.next;
  const query = standalone && historySearch?.reset === historyReset ? historySearch.text : null;
  const setQuery = (text: string | null) => setHistorySearch(text === null ? null : { reset: historyReset, text });
  const q = query?.trim() ?? '';
  const display = variationLabel(variation);
  const linked = !q && pinned && versions && !versions.some((item) => item.id === pinned.id) ? pinned : null;
  const originalHead = variation !== 'main' ? browser.first?.items.find((item) => item.name === 'main')?.headVersionId : undefined;
  const [chosen, setChosen] = useState<Version | null>(null);
  const onSelect = (version: Version, play = true) => {
    setChosen(version);
    select(version, play);
  };
  const [menuFor, setMenuFor] = useState<{ id: string; at: CSSProperties } | null>(null);
  const [menuOpen, setMenuOpen, menuRoot] = useMenu<HTMLDivElement>();
  const [broken, setBroken] = useState<string | null>(null);
  const shownMenu = menuOpen ? (menuFor?.id ?? null) : null;
  const [openMenu, setOpenMenu, openRoot] = useMenu<HTMLDivElement>();
  const hereNumber = (versions?.find((v) => v.id === hereId) ?? (pinned?.id === hereId ? pinned : null))?.number ?? null;
  const selected =
    versions?.find((v) => v.id === selectedId) ??
    (chosen?.id === selectedId ? chosen : null) ??
    (pinned?.id === selectedId ? pinned : null) ??
    versions?.[0] ??
    pendingVersion ??
    null;
  // Frame the composition once. A portrait variation in a landscape campaign
  // fits inside that frame rather than pushing the tabs down the panel.
  const [frame, setFrame] = useState<string>();
  if (hasVariations && !frame && selected?.composition) setFrame(ratio(selected.composition));
  const problemOf = (v: Version) =>
    v.renderable
      ? ''
      : "Can't render: " + (v.problems[0] ?? 'it has a problem') + (v.problems.length > 1 ? ' (and ' + (v.problems.length - 1) + ' more)' : '');
  const mp4Of = (v: Version) => {
    const video = renders.videoOf(v.id);
    return video?.status === 'succeeded' ? (video.output?.mp4Url ?? null) : null;
  };

  const head = (
    <div key="header" className={'versions-head' + (hasVariations ? ' with-variations' : '')} data-searching={query !== null || undefined}>
      {hasVariations ? (
        <>
          <button className="colhead v-tab" aria-pressed={!looking} onClick={() => browser.switchTab(false)}>
            Versions
            <span className="muted version-count">
              {versions?.length ?? (loading ? '…' : '')}
              {firstPage?.next ? '+' : ''}
            </span>
          </button>
          <button className="colhead v-tab" aria-pressed={looking} onClick={() => browser.switchTab(true)}>
            Variations
            {browser.first && !browser.first.next && browser.first.items.length > 1 && (
              <span className="muted">{browser.first.items.length - 1}</span>
            )}
          </button>
        </>
      ) : (
        <>
          <span className="colhead">Versions</span>
          {versions && (
            <span className="muted">
              {versions.length}
              {firstPage?.next ? '+' : ''}
            </span>
          )}
        </>
      )}
      {query !== null && (
        <div className="history-find">
          <input
            type="search"
            autoFocus
            aria-label="Search versions"
            maxLength={200}
            placeholder="Search versions"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setQuery(null);
              }
            }}
          />
          <button className="icon" title="Close search" aria-label="Close version search" onClick={() => setQuery(null)}>
            <Icon name="close" />
          </button>
        </div>
      )}
      {query === null && standalone && (
        <button className="icon" title="Search versions" aria-label="Search versions" onClick={() => setQuery('')}>
          <Icon name="search" />
        </button>
      )}
      <span className="spacer" />
      {uploading && (
        <span className="muted versions-uploading" data-versions-uploading>
          {failed ? <Icon name="warn" /> : <Icon name="spinner" className="spin" />}
          <span className="ellipsis" title={uploading}>
            {uploading}
          </span>
          {onCancelUpload && (
            <button className="link" onClick={onCancelUpload} data-versions-upload-cancel>
              Cancel
            </button>
          )}
        </span>
      )}
      {sendName && onSend && !uploading && (
        <button className="versions-site versions-send" onClick={onSend} title={'Add a version from ' + sendName} data-versions-send>
          <Icon name="arrowUp" />
          <span className="label ellipsis">From {sendName}</span>
          <span className="version-short">Add Version</span>
        </button>
      )}
      {onUpload && !uploading && (
        <button
          className="versions-site"
          onClick={onUpload}
          title={sendName ? 'Choose another composition' : 'Add a version from an After Effects composition'}
          aria-label={sendName ? 'Choose another composition' : 'Add version from a composition'}
          data-versions-upload
        >
          <Icon name={sendName ? 'more' : 'arrowUp'} />
          {!sendName && <span className="label">Add Version</span>}
        </button>
      )}
    </div>
  );
  // Keep the list mounted through preview loads and give both tabs the
  // same footprint, including the search field in Variations.
  const history = (timeline: ReactNode) => (
    <div className="history-body" key="history" style={listHeight ? ({ '--list-height': listHeight + 'px' } as CSSProperties) : undefined}>
      {looking ? (
        <VariationList browser={browser} projectId={projectId} variation={variation} head={versions?.[0] ?? pendingVersion} renders={renders} />
      ) : (
        timeline
      )}
    </div>
  );

  if (!selected || (!versions && !looking))
    return (
      <div className="versions" data-versions aria-busy={loading}>
        {upload?.to.kind === 'new' ? (
          <>
            <div className="player upload-preview" style={{ aspectRatio: upload.comp.width + ' / ' + upload.comp.height }} data-player>
              <div className="player-state">
                <Icon name="film" />
                <span>Preview pending</span>
              </div>
            </div>
            <div className="player-caption">
              <div className="player-title">
                <strong>Version 1</strong>
                <span className="muted ellipsis" title={upload.ad.name}>
                  {upload.ad.name}
                </span>
              </div>
            </div>
          </>
        ) : hasVariations ? (
          <>
            <div className="preview-area" style={{ aspectRatio: frame ?? '16 / 9' }} aria-busy={loading}>
              <div className="player" data-player>
                {loading && pendingPoster ? (
                  <img className="pending-poster" src={pendingPoster} alt="" />
                ) : loading ? (
                  <Icon name="spinner" className="spin" />
                ) : looking && !versions ? (
                  empty
                ) : null}
              </div>
            </div>
            <div className="player-caption">
              <div className="player-title">
                <strong className="ellipsis">{display}</strong>
                <span className="muted">{loading ? 'Loading…' : 'No preview'}</span>
              </div>
            </div>
          </>
        ) : loading ? (
          <div className="player player-none" data-player>
            <Icon name="spinner" className="spin" />
          </div>
        ) : null}
        {head}
        {history(
          upload?.to.kind === 'new' ? (
            <ul className="timeline" style={listHeight ? { maxHeight: listHeight } : undefined} data-timeline>
              <li className="v picked">
                <div className="v-main">
                  <span className="v-thumb">
                    <Icon name="spinner" className="spin" />
                  </span>
                  <span className="v-text">
                    <strong>v1</strong>
                    <span className="v-sub ellipsis muted" title={upload.ad.name}>
                      {upload.ad.name}
                    </span>
                  </span>
                </div>
              </li>
            </ul>
          ) : loading ? (
            <ul className="timeline" aria-busy="true" data-versions-loading>
              {[0, 1, 2].map((i) => (
                <li key={i} className="v skeleton-row">
                  <span className="v-thumb skeleton" />
                  <span className="skeleton" style={{ width: '60%' }} />
                </li>
              ))}
            </ul>
          ) : !versions ? (
            <div className="versions-empty">{empty}</div>
          ) : null,
        )}
      </div>
    );

  const video = renders.videoOf(selected.id);
  const url = mp4Of(selected);
  const pending = video?.status === 'queued' || video?.status === 'rendering' || renders.starting(selected.id);
  const error =
    renders.errorOf(selected.id) ?? (video?.status === 'failed' ? 'The render failed: ' + (video.error?.message ?? 'no reason given') : null);
  const poster = renders.posterOf(selected);
  const c = selected.composition;
  const here = selected.id === hereId;
  const newer = hereNumber !== null && selected.number > hereNumber;
  const openAction = waitingId === selected.id ? 'Waiting for ' : 'Open in ';

  return (
    <div className="versions" data-versions aria-busy={loading}>
      <div className="preview-area" style={{ aspectRatio: frame ?? ratio(c) }}>
        <div className="player" style={{ aspectRatio: ratio(c) }} data-player={selected.number}>
          {url && broken !== video!.id ? (
            <>
              <video
                key={video!.id}
                src={url}
                poster={video!.output?.posterUrl ?? undefined}
                controls
                autoPlay={autoPlay}
                playsInline
                onPlay={(e) => e.currentTarget.toggleAttribute('data-playing', true)}
                onPause={(e) => e.currentTarget.toggleAttribute('data-playing', false)}
                onError={() => (Date.parse(video!.output!.expiresAt) < Date.now() + 60_000 ? renders.reload() : setBroken(video!.id))}
                data-player-video
              />
              <Icon name="play" className="play-hint" />
            </>
          ) : (
            <div
              className="player-state"
              style={poster ? { backgroundImage: 'linear-gradient(rgba(0,0,0,.6), rgba(0,0,0,.6)), url("' + poster + '")' } : undefined}
            >
              {url ? (
                <>
                  <span>This video doesn't play here.</span>
                  <button className="outline" onClick={() => onOpenUrl(url)} data-player-download>
                    Download MP4
                  </button>
                </>
              ) : renders.loadingPreview ? (
                <Icon name="spinner" className="spin" />
              ) : renders.previewError ? (
                <>
                  <span className="error-text">{renders.previewError}</span>
                  <button className="outline" onClick={renders.retryPreview}>
                    Retry preview
                  </button>
                </>
              ) : pending ? (
                <>
                  <Icon name="spinner" className="spin" />
                  <span>{video?.status === 'rendering' ? 'Rendering version ' + selected.number + '…' : 'Waiting to render…'}</span>
                </>
              ) : !selected.renderable ? (
                <span className="error-text" title={selected.problems.join('\n')}>
                  {problemOf(selected)}
                </span>
              ) : (
                <>
                  {error ? <span className="error-text">{error}</span> : <span className="muted">No video of version {selected.number} yet</span>}
                  <button
                    className="outline"
                    disabled={!renders.loaded(selected.id)}
                    onClick={() => {
                      onSelect(selected);
                      void renders.render(selected.id);
                    }}
                    data-player-render
                  >
                    {error ? 'Try again' : 'Render video'}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        {selected.warnings.some((w) => w.includes('substitute font')) && (
          <div className="font-warning" role="status">
            {selected.warnings
              .filter((w) => w.includes('substitute font'))
              .map((w) => (
                <p key={w}>{w}</p>
              ))}
          </div>
        )}
      </div>
      <div className="player-caption">
        <div className="player-title">
          <strong className="version-context" title={display + ' · Version ' + selected.number} aria-live="polite">
            {hasVariations && <span className="ellipsis">{display}</span>}
            <span>
              {hasVariations ? ' · ' : ''}
              {compact && hasVariations ? 'v' : 'Version '}
              {selected.number}
            </span>
          </strong>
          <span className="muted ellipsis" title={selected.name || selected.message}>
            {selected.name || selected.message}
          </span>
        </div>
        {here ? (
          <span className="v-tag here" data-player-here>
            In After Effects
          </span>
        ) : (
          <div className={'menu-anchor split-button' + (replaceName ? ' has-menu' : '')} ref={openRoot}>
            <button
              className={newer ? 'primary' : 'outline'}
              disabled={busy || waitingId === selected.id}
              aria-label={openAction + 'After Effects'}
              onClick={() => onOpen(selected, false)}
              title={'Open version ' + selected.number + ' in After Effects as a new composition'}
              data-player-open
            >
              {openAction + (compact ? 'AE' : 'After Effects')}
            </button>
            {replaceName && (
              <button
                className={(newer ? 'primary' : 'outline') + ' split-more'}
                disabled={busy || waitingId === selected.id}
                aria-label="More ways to open"
                aria-expanded={openMenu}
                onClick={() => setOpenMenu(!openMenu)}
                data-player-open-more
              >
                <Icon name="chevronDown" />
              </button>
            )}
            {openMenu && replaceName && (
              <div className="menu up open-menu" role="menu" data-open-menu>
                <button
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(false);
                    onOpen(selected, false);
                  }}
                  data-open-new
                >
                  <span>Open as a new composition</span>
                  <span className="muted ellipsis" title={'Keeps ' + replaceName + ' as it is'}>
                    Keeps {replaceName} as it is
                  </span>
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(false);
                    onOpen(selected, true);
                  }}
                  data-open-replace
                >
                  <span className="ellipsis" title={'Replace ' + replaceName}>
                    Replace {replaceName}
                  </span>
                  <span className="muted ellipsis" title={'Layers that use it switch to version ' + selected.number}>
                    Layers that use it switch to version {selected.number}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {head}
      {history(
        <ScrollPages
          key={JSON.stringify([variation, historyReset, q])}
          label="versions"
          height={hasVariations ? null : listHeight}
          query={q}
          first={q || !firstPage ? undefined : linked ? { ...firstPage, items: [linked, ...firstPage.items] } : firstPage}
          load={async (before, signal) => {
            const page = await blitframe.listVersions(projectId, variation, signal, { before, q });
            return linked ? { ...page, items: page.items.filter((v) => v.id !== linked.id) } : page;
          }}
        >
          {(items) =>
            items.map((v) => {
              const isHere = v.id === hereId;
              const fresh = v.id === versions?.[0]?.id && hereNumber !== null && v.number > hereNumber;
              const r = renders.videoOf(v.id);
              const poster = renders.posterOf(v);
              const busyRender = renders.starting(v.id) || r?.status === 'queued' || r?.status === 'rendering';
              const problem = problemOf(v);
              const mp4 = mp4Of(v);
              return (
                <li
                  key={v.id}
                  className={'v' + (isHere ? ' here' : '') + (v.id === selected.id ? ' picked' : '') + (shownMenu === v.id ? ' menu-open' : '')}
                  data-version={v.number}
                >
                  <button
                    className="v-main"
                    aria-pressed={v.id === selected.id}
                    onClick={() => onSelect(v)}
                    title={'Play version ' + v.number}
                    data-version-select
                  >
                    <span className={poster || busyRender ? 'v-thumb' : 'preview-empty'}>
                      {poster && <img src={poster} alt="" loading="lazy" decoding="async" />}
                      {busyRender && <Icon name="spinner" className="spin" />}
                      {!poster && !busyRender && <NoThumbnail />}
                    </span>
                    <span className="v-text">
                      <span className="v-title">
                        <strong>v{v.number}</strong>
                        {isHere && <span className="v-tag here">In After Effects</span>}
                        {!isHere && v.id === originalHead && (
                          <span className="v-tag" title="Also the latest version of Original">
                            Original
                          </span>
                        )}
                        {fresh && <span className="v-tag fresh">New</span>}
                      </span>
                      <span
                        className={'v-sub ellipsis' + (problem ? ' error-text' : ' muted')}
                        title={problem ? v.problems.join('\n') : v.name || v.message}
                      >
                        <span title={new Date(v.createdAt).toLocaleString()}>{ago(Date.parse(v.createdAt))}</span>
                        {' · ' + (problem || v.name || v.message)}
                      </span>
                    </span>
                  </button>
                  <div className="menu-anchor v-more" ref={shownMenu === v.id ? menuRoot : undefined}>
                    <button
                      className="icon"
                      aria-label={'More for version ' + v.number}
                      aria-expanded={shownMenu === v.id}
                      onClick={(e) => {
                        // Check for an existing video before offering a paid render. Opening More should not start playback.
                        if (shownMenu !== v.id && selected.id !== v.id && !renders.loaded(v.id)) onSelect(v, false);
                        const box = e.currentTarget.getBoundingClientRect();
                        const up = box.bottom + 150 > window.innerHeight;
                        setMenuFor({
                          id: v.id,
                          at: {
                            right: window.innerWidth - box.right,
                            ...(up ? { top: 'auto', bottom: window.innerHeight - box.top + 2 } : { top: box.bottom + 2 }),
                          },
                        });
                        setMenuOpen(shownMenu !== v.id);
                      }}
                      data-version-more
                    >
                      <Icon name="more" />
                    </button>
                    {shownMenu === v.id && (
                      <div className="menu v-menu" role="menu" style={menuFor?.at} data-version-menu>
                        <button
                          role="menuitem"
                          disabled={busy || isHere || waitingId === v.id}
                          onClick={() => {
                            setMenuOpen(false);
                            onOpen(v, false);
                          }}
                          data-version-open
                        >
                          {isHere ? 'In After Effects' : waitingId === v.id ? 'Waiting for After Effects' : 'Open in After Effects'}
                        </button>
                        {replaceName && !isHere && (
                          <button
                            role="menuitem"
                            disabled={busy || waitingId === v.id}
                            onClick={() => {
                              setMenuOpen(false);
                              onOpen(v, true);
                            }}
                            data-version-replace
                          >
                            <span className="ellipsis" title={'Replace ' + replaceName}>
                              Replace {replaceName}
                            </span>
                          </button>
                        )}
                        <button
                          role="menuitem"
                          disabled={!mp4}
                          title={mp4 || !renders.loaded(v.id) ? undefined : 'Render the video first'}
                          onClick={() => {
                            setMenuOpen(false);
                            if (mp4) onOpenUrl(mp4);
                          }}
                          data-version-download
                        >
                          Download MP4
                        </button>
                        <button
                          role="menuitem"
                          disabled={!v.renderable || busyRender || !renders.loaded(v.id)}
                          title={problem || undefined}
                          onClick={() => {
                            setMenuOpen(false);
                            onSelect(v);
                            void renders.render(v.id);
                          }}
                          data-version-render
                        >
                          {!renders.loaded(v.id)
                            ? renders.previewError
                              ? 'Preview unavailable'
                              : 'Checking video…'
                            : mp4
                              ? 'Render again'
                              : 'Render video'}
                        </button>
                        {(onRestore || onCopy) && <hr />}
                        {onRestore && v.id !== versions?.[0]?.id && (
                          <button
                            role="menuitem"
                            title={'Add a new version with the files of version ' + v.number}
                            onClick={() => {
                              setMenuOpen(false);
                              onRestore(v);
                            }}
                            data-version-restore
                          >
                            Make this the newest
                          </button>
                        )}
                        {onCopy && (
                          <button
                            role="menuitem"
                            onClick={() => {
                              setMenuOpen(false);
                              onCopy(v);
                            }}
                            data-version-copy
                          >
                            New Composition from this version
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              );
            })
          }
        </ScrollPages>,
      )}
    </div>
  );
}
