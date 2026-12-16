import { useRef } from 'react';
import { Icon } from '../components/Icon';

export function ResultSearch({
  label,
  placeholder = label,
  clearLabel,
  value,
  onChange,
  focusFirst,
}: {
  label: string;
  placeholder?: string;
  clearLabel: string;
  value: string;
  onChange: (value: string) => void;
  focusFirst: (input: HTMLInputElement) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    onChange('');
    input.current?.focus();
  };
  return (
    <div className="result-find">
      <Icon name="search" />
      <input
        ref={input}
        type="search"
        aria-label={label}
        placeholder={placeholder}
        maxLength={100}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            clear();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            focusFirst(e.currentTarget);
          }
        }}
      />
      {value && (
        <button type="button" className="icon" title="Clear search" aria-label={clearLabel} onClick={clear}>
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}
