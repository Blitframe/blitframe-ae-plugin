const PATHS = {
  chevronDown: 'M3.5 5.5 7 9l3.5-3.5',
  chevronUp: 'M3.5 8.5 7 5l3.5 3.5',
  chevronRight: 'M5.5 3.5 9 7l-3.5 3.5',
  back: 'M8.5 3.5 5 7l3.5 3.5',
  folder: 'M1.5 4v7h11V5H7L5.5 3.5h-4z',
  external: 'M6 3H3v8h8V8M8 3h3v3M11 3 6.5 7.5',
  close: 'M4 4l6 6M10 4l-6 6',
  more: 'M7 3.2v.1M7 7v.1M7 10.8v.1',
  ok: 'M4.5 7.2 6.3 9l3.2-3.6M12.5 7a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0',
  warn: 'M7 1.8 12.6 11.8H1.4zM7 5.8v3M7 10.4v.1',
  error: 'M12.5 7a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0M5 5l4 4M9 5l-4 4',
  target: 'M11 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M7 1v2.5M7 10.5V13M1 7h2.5M10.5 7H13',
  search: 'M9.8 6a3.8 3.8 0 1 1-7.6 0 3.8 3.8 0 0 1 7.6 0M9 9l3.2 3.2',
  gear: 'M6.1 1.5h1.8l.3 1.4 1 .4 1.2-.8 1.3 1.3-.8 1.2.4 1 1.4.3v1.8l-1.4.3-.4 1 .8 1.2-1.3 1.3-1.2-.8-1 .4-.3 1.4H6.1l-.3-1.4-1-.4-1.2.8-1.3-1.3.8-1.2-.4-1-1.4-.3V6.1l1.4-.3.4-1-.8-1.2 1.3-1.3 1.2.8 1-.4zM8.6 7a1.6 1.6 0 1 1-3.2 0 1.6 1.6 0 0 1 3.2 0',
  file: 'M3.5 1.5h4.5l2.5 2.5v8.5h-7zM8 1.5V4h2.5M5 7h4M5 9.5h4',
  circle: 'M12.5 7a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0',
  spinner: 'M7 1.5a5.5 5.5 0 1 1-5.5 5.5',
  film: 'M1.5 3h11v8h-11zM4.5 3v8M9.5 3v8M1.5 7h3M9.5 7h3',
  image: 'M1.5 2.5h11v9h-11zM2 10l3-3 2 2 2.5-3 3 3M5.5 5a1 1 0 1 1-2 0 1 1 0 0 1 2 0',
  audio: 'M1.5 6v2M4.25 3v8M7 1.5v11M9.75 4.5v5M12.5 6v2',
  play: 'M4 2.5v9l7-4.5z',
  expand: 'M2 5V2h3M9 2h3v3M12 9v3H9M5 12H2V9',
  account: 'M9.5 4.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M2 12c0-4.5 10-4.5 10 0',
  cloud: 'M4 11.5h6.3a2.7 2.7 0 0 0 .4-5.4A3.7 3.7 0 0 0 3.6 5.6 3 3 0 0 0 4 11.5z',
  upload: 'M7 9V1.5M4 4.5l3-3 3 3M2 10v2.5h10V10',
  download: 'M7 1.5v7.5M4 6l3 3 3-3M2 10v2.5h10V10',
  checklist: 'M1.8 3.8 3 5l2.2-2.2M7 4h5.2M1.8 9 3 10.2l2.2-2.2M7 9.2h5.2',
  refresh: 'M11.6 7A4.6 4.6 0 1 1 10 3.5M11.8 1.6v2.6H9.2',
  sliders: 'M1.5 4h6.5M10.5 4h2M9.2 2.4v3.2M1.5 10h2M6 10h6.5M4.8 8.4v3.2',
  clipboard: 'M5 1.8h4v2H5zM9.5 2.8H11.5v9.7h-9V2.8h2M4.8 8.2l1.6 1.6 3-3.2',
  sidebar: 'M1.5 2.5h11v9h-11zM9 2.5v9',
  arrowUp: 'M7 11.5v-9M3.5 6 7 2.5 10.5 6',
  stop: 'M4.5 4.5h5v5h-5z',
  plus: 'M7 2.5v9M2.5 7h9',
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg className={'ico' + (className ? ' ' + className : '')} viewBox="0 0 14 14" aria-hidden="true">
      {name === 'spinner' ? (
        // SMIL, not a CSS animation: After Effects' CEF drops CSS-animated layers for whole frames while an agent runs.
        <g>
          <path d={PATHS[name]} />
          <animateTransform attributeName="transform" type="rotate" from="0 7 7" to="360 7 7" dur="0.9s" repeatCount="indefinite" />
        </g>
      ) : (
        <path d={PATHS[name]} />
      )}
    </svg>
  );
}
