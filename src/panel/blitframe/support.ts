import type { Chat, MadeVersion } from './chats';
import { variationTitle } from './turnResults';
import { shownNumber, type VersionNumbers } from './versionNumbers';

// Do not serialize chat storage. Tool inputs, raw output, attachment locations, sessions
// and API identifiers are private. Free text still needs the user's review.
export function redact(text: string) {
  return text
    .replace(/\b(?:https?|file):\/\/[^\s)>"']+/gi, '[link]')
    .replace(/\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key)\s*:[^\n]+/gi, '[redacted]')
    .replace(/\b(?:bearer\s+|(?:access[_-]?token|refresh[_-]?token|token|password|secret|api[_-]?key)\s*[:=]\s*["']?)[^\s"',}]+/gi, '[redacted]')
    .replace(/\b(?:sk-[\w-]{10,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, '[redacted]')
    .replace(/(?:[a-z]:[\\/]|\\\\|(?:^|\s|["'(])\/(?:Users|home|Volumes|private|tmp|var|mnt|opt)\/)[^\n"']+/gim, '[local path]');
}

export function supportText(chat: Chat, composition: string, environment: string, numbers: VersionNumbers | null = null) {
  const lines = [environment, 'Composition · ' + composition];
  const version = (v: MadeVersion) => {
    const shown = shownNumber(numbers, v);
    const saved = shown === v.number || !v.number ? '' : 'Number in Blitframe ' + v.number;
    lines.push([shown ? 'Version ' + shown : 'A version', variationTitle(v.variation ?? 'main'), saved, v.message].filter(Boolean).join(' · '));
  };
  for (const m of chat.messages) {
    lines.push('');
    switch (m.role) {
      case 'user': {
        const t = m.turn;
        if (t)
          lines.push(
            [
              new Date(t.at).toISOString(),
              t.agent,
              'Requested ' + t.model,
              'Reported ' + (t.actual ?? 'unknown'),
              variationTitle(t.variation),
              t.before ? 'Latest before edit, number in Blitframe ' + t.before : '',
              t.workingCopy ? 'Working copy ' + t.workingCopy : '',
              t.ms === undefined ? '' : t.ms + ' ms',
            ]
              .filter(Boolean)
              .join(' · '),
          );
        lines.push('User', m.text);
        if (m.files?.length) lines.push(m.files.length + ' attached file(s)');
        break;
      }
      case 'agent':
        lines.push('Agent', m.text);
        break;
      case 'error':
        lines.push('Error', m.text);
        break;
      case 'stopped':
        lines.push('Stopped');
        break;
      case 'steps':
        for (const step of m.steps) lines.push(step.name + ' · ' + step.state);
        break;
      case 'version':
        version(m.version);
        break;
      case 'results':
        m.versions.forEach(version);
        lines.push(m.variations.length + ' in batches · ' + m.failed + ' failed · ' + m.pending.length + ' batches pending');
        for (const v of m.variations) lines.push('• ' + variationTitle(v.name));
        break;
    }
  }
  return redact(lines.join('\n'));
}
