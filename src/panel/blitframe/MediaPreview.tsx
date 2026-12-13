import { useEffect, useRef, useState } from 'react';
import type { ProjectFile } from '../../shared/bridge';
import { Icon } from '../components/Icon';
import { useServices } from '../services';

export function mediaKind(path: string) {
  const extension = path.split('.').pop()?.toLowerCase();
  if (/^(avif|bmp|gif|heic|heif|jfif|jpe?g|png|psd|tga|tiff?|webp)$/.test(extension ?? '')) return 'image';
  if (/^(aac|flac|m4a|mp3|oga|ogg|opus|wav)$/.test(extension ?? '')) return 'audio';
  if (/^(avi|flv|m2ts|m4v|mkv|mov|mp4|mpe?g|mts|ts|webm|wmv)$/.test(extension ?? '')) return 'video';
  return 'file';
}

export function fileInfo(file: ProjectFile) {
  const seconds = Math.max(1, Math.round(file.duration));
  return [
    file.path.split('.').pop()?.toUpperCase(),
    file.width && file.height ? file.width + '×' + file.height : '',
    file.duration > 0 ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

// Only mount decoders for visible rows. Reading an AE project must not start playing or attaching any media.
export function MediaPreview({ path, large = false }: { path: string; large?: boolean }) {
  const { files } = useServices();
  const root = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null>();
  const kind = mediaKind(path);
  const playable = kind === 'audio' || kind === 'video';
  const canLoad = kind !== 'file' && (large || kind !== 'audio');
  useEffect(() => {
    if (!canLoad) return;
    let active = true;
    const load = () => {
      files.mediaUrl(path).then(
        (url) => active && setSrc(url),
        () => active && setSrc(null),
      );
    };
    if (large) {
      load();
      return () => {
        active = false;
      };
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        active = entry.isIntersecting;
        if (active) load();
        else setSrc(undefined);
      },
      { rootMargin: '60px' },
    );
    observer.observe(root.current!);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [canLoad, files, large, path]);

  const failed = () => setSrc(null);
  const fallback = kind === 'video' ? 'film' : kind;
  return (
    <span className={'media-preview ' + kind + (large ? ' large' : '')} ref={root}>
      {src && kind === 'image' ? (
        <img src={src} alt="" decoding="async" onError={failed} />
      ) : src && kind === 'video' ? (
        <video
          src={src}
          preload="metadata"
          playsInline
          controls={large}
          muted={!large}
          onLoadedMetadata={(e) => {
            const video = e.currentTarget;
            if (!large && video.duration > 0) video.currentTime = Math.min(0.5, video.duration / 5);
          }}
          onError={failed}
        />
      ) : src && kind === 'audio' ? (
        <audio src={src} controls preload="metadata" onError={failed} />
      ) : (
        <>
          <Icon name={fallback} />
          {large && (src === null || !canLoad) && <span>Preview unavailable</span>}
        </>
      )}
      {!large && canLoad && src && (
        <span className="preview-corner">
          <Icon name={playable ? 'play' : 'expand'} />
        </span>
      )}
    </span>
  );
}
