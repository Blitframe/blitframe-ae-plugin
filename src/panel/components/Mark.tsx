export function Mark({ large = false }: { large?: boolean }) {
  return <span className={'mark' + (large ? ' large' : '')} role="img" aria-label="Blitframe" title="Blitframe" />;
}
