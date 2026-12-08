'use client';
import { useEffect, useRef } from 'react';

/**
 * 7 Dec (point 10): every popup has a visible ✕, and a click outside no longer closes it. When something was typed in the popup,
 * closing asks first, so nothing is lost by accident.
 */
export function ModalX({ onClose }: { onClose: () => unknown }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const box = ref.current?.closest('.modal') as HTMLElement | null;
    if (!box) return;
    const typed = () => { box.dataset.dirty = '1'; };
    box.addEventListener('input', typed);
    return () => box.removeEventListener('input', typed);
  }, []);
  const close = () => {
    const box = ref.current?.closest('.modal') as HTMLElement | null;
    if (box?.dataset.dirty === '1' && !window.confirm('Close without saving? What you typed here will be lost.')) return;
    onClose();
  };
  return <button ref={ref} type="button" className="modal-x" aria-label="Close" title="Close" onClick={close}>×</button>;
}
