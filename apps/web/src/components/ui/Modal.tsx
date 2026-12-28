import * as Dialog from '@radix-ui/react-dialog';
import { useRef, type ReactNode } from 'react';
import { Button } from './Button';

/**
 * An accessible modal (Radix Dialog): focus is trapped and restored, Escape closes it,
 * and the title and description are announced.
 */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  dismissible = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  dismissible?: boolean;
}) {
  // Radix gives focus back only to a Dialog.Trigger. These dialogs are opened from state, so the element that had focus when
  // the dialog opened is remembered here (render runs before the dialog moves focus) and focused again on close (WCAG 2.4.3).
  const opener = useRef<HTMLElement | null>(null);
  if (open && opener.current === null && document.activeElement instanceof HTMLElement) {
    opener.current = document.activeElement === document.body ? null : document.activeElement;
  }
  return (
    <Dialog.Root open={open} onOpenChange={dismissible ? onOpenChange : () => undefined}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-overlay backdrop-blur-sm" />
        <Dialog.Content
          onCloseAutoFocus={(event) => {
            const target = opener.current;
            opener.current = null;
            if (target?.isConnected) {
              event.preventDefault();
              target.focus();
            }
          }}
          {...(description ? {} : { 'aria-describedby': undefined })}
          className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain rounded-card border border-line bg-surface-raised p-6 shadow-pop"
        >
          <Dialog.Title className="pr-10 text-xl font-bold text-ink">{title}</Dialog.Title>
          {description ? <Dialog.Description className="mt-2 text-ink-soft">{description}</Dialog.Description> : null}
          <div className="mt-4">{children}</div>
          {dismissible ? (
            <Dialog.Close asChild>
              <Button variant="ghost" size="sm" className="absolute right-3 top-3" aria-label="Close dialog">
                ✕
              </Button>
            </Dialog.Close>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
