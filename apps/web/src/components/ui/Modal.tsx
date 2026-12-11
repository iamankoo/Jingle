import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';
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
  return (
    <Dialog.Root open={open} onOpenChange={dismissible ? onOpenChange : () => undefined}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/50" />
        <Dialog.Content
          {...(description ? {} : { 'aria-describedby': undefined })}
          className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-card bg-white p-6 shadow-card"
        >
          <Dialog.Title className="text-xl font-bold text-ink">{title}</Dialog.Title>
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
