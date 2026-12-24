import { useLayoutEffect, useRef, type ReactNode } from "react";

interface ModalProps {
  titleId: string;
  onDismiss?: () => void;
  children: ReactNode;
}

export default function Modal({ titleId, onDismiss, children }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="reviewOverlay"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss?.();
      }}
    >
      {children}
    </dialog>
  );
}
