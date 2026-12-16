import { useLayoutEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';
import { Icon } from './ui';

export function Modal({
  title,
  children,
  onClose,
  busy = false,
  className = '',
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    // Close before React detaches the dialog so the browser restores focus to its opener.
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={('srez-dialog ' + className).trim()}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="srez-dialog__heading">
        <h2 id={id}>{title}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Закрыть окно"
          disabled={busy}
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
