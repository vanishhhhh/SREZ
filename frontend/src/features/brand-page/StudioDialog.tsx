import { useLayoutEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../../components/ui';

export function StudioDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="studio-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="studio-dialog__bar">
        <h3 id={id}>{title}</h3>
        <Button variant="ghost" onClick={close}>
          Закрыть
        </Button>
      </header>
      {children}
    </dialog>
  );
}
