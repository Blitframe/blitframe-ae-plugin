import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import type { ConnectionState } from '../core/auth/session';
import { useServices } from './services';

export function useConnection(): ConnectionState {
  const { connection } = useServices();
  return useSyncExternalStore(
    (onChange) => connection.subscribe(onChange),
    () => connection.current,
  );
}

// A value kept in the panel's store across sessions.
export function useStored<T>(key: string, fallback: T): [T, (value: T) => void] {
  const { store } = useServices();
  const [value, setValue] = useState<T>(() => store.get(key, fallback));
  return [
    value,
    (next: T) => {
      store.set(key, next);
      setValue(next);
    },
  ];
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'NetworkError') return 'Blitframe could not be reached. Check your connection and try again.';
    return err.message;
  }
  return String(err);
}

export function isCancel(err: unknown): boolean {
  return err instanceof Error && (err.name === 'HttpCancelled' || err.name === 'AbortError' || err.message === 'Cancelled.');
}

export function useEscape(onEscape: () => void, enabled = true): void {
  const escape = useEffectEvent(onEscape);
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && escape();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}

export function usePanelWidth(): number {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener('resize', onChange);
      return () => window.removeEventListener('resize', onChange);
    },
    () => window.innerWidth,
  );
}

// Below 600px the panel switches to its narrow layout: stacked rows instead of table columns.
export function useWide(): boolean {
  return usePanelWidth() >= 600;
}

// A menu's open state; it closes on a click outside the element the ref points to, or on Escape.
export function useMenu<T extends HTMLElement>(): [boolean, (open: boolean) => void, RefObject<T | null>] {
  const [open, setOpen] = useState(false);
  const root = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const close = () => setOpen(false);
    window.addEventListener('blur', close);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('blur', close);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return [open, setOpen, root];
}
