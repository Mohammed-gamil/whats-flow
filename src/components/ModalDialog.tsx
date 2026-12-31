'use client';

import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

export type ModalDialogVariant = 'dialog' | 'alertdialog';

export interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  variant?: ModalDialogVariant;
  showCloseButton?: boolean;
  closeLabel?: string;
  closeOnBackdropClick?: boolean;
  fallbackFocusRef?: React.RefObject<HTMLElement | null>;
  maxWidthClassName?: string;
  backdropClassName?: string;
  panelClassName?: string;
  headerClassName?: string;
  titleClassName?: string;
  subtitleClassName?: string;
  descriptionClassName?: string;
  closeButtonClassName?: string;
  children?: React.ReactNode;
}

export interface DialogLike {
  open: boolean;
  showModal: () => void;
  close: () => void;
}

/**
 * Synchronizes the native HTML <dialog> open state with React state,
 * guarding showModal() and close() against InvalidStateError.
 */
export function syncDialogOpenState(
  dialog: DialogLike | null,
  open: boolean
): void {
  if (!dialog) return;

  if (open) {
    if (!dialog.open) {
      dialog.showModal();
    }
  } else if (dialog.open) {
    dialog.close();
  }
}

/**
 * Intercepts the native <dialog> cancel event (Escape key) so React state
 * controls dismissal cleanly.
 */
export function handleDialogCancelEvent(
  event: { preventDefault: () => void },
  onClose: () => void
): void {
  event.preventDefault();
  onClose();
}

/**
 * Dismisses the dialog when the user clicks directly on the native ::backdrop
 * (where event.target === dialog), unless backdrop dismissal is disabled.
 */
export function handleDialogBackdropClick(
  target: EventTarget | null,
  dialog: EventTarget | null,
  closeOnBackdropClick: boolean,
  onClose: () => void
): void {
  if (!closeOnBackdropClick || !dialog) return;
  if (target === dialog) {
    onClose();
  }
}

/**
 * Restores focus to the triggering element after a dialog closes, falling back
 * to a safe connected target if the original trigger unmounted (e.g. after delete).
 */
export function restoreDialogFocus(
  previousElement: HTMLElement | null,
  fallbackElement?: HTMLElement | null,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined
): void {
  if (previousElement && previousElement.isConnected) {
    previousElement.focus();
    return;
  }

  if (fallbackElement && fallbackElement.isConnected) {
    fallbackElement.focus();
    return;
  }

  if (!doc) return;

  const main = doc.querySelector<HTMLElement>('main, [role="main"]');
  if (main && main.isConnected) {
    if (!main.hasAttribute('tabindex')) {
      main.setAttribute('tabindex', '-1');
    }
    main.focus();
    return;
  }

  if (doc.body) {
    if (!doc.body.hasAttribute('tabindex')) {
      doc.body.setAttribute('tabindex', '-1');
    }
    doc.body.focus();
  }
}

export function ModalDialog({
  open,
  onClose,
  title,
  subtitle,
  description,
  icon,
  variant = 'dialog',
  showCloseButton = variant !== 'alertdialog',
  closeLabel = 'Close dialog',
  closeOnBackdropClick = variant !== 'alertdialog',
  fallbackFocusRef,
  maxWidthClassName = 'max-w-md',
  backdropClassName = 'backdrop:bg-black/80 backdrop:backdrop-blur-md',
  panelClassName = 'bg-[#0d2530] border border-white/10 rounded-2xl w-full p-6 space-y-5 shadow-2xl relative overflow-hidden',
  headerClassName = 'flex items-center justify-between gap-3 border-b border-white/10 pb-4',
  titleClassName = 'text-base font-bold text-white',
  subtitleClassName = 'text-xs text-white/50',
  descriptionClassName = 'text-xs text-slate-300 leading-relaxed',
  closeButtonClassName = 'p-1.5 rounded-lg bg-[#081419] hover:bg-white/10 text-white/60 hover:text-white transition-colors shrink-0',
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef<boolean>(false);
  const onCloseRef = useRef(onClose);
  const fallbackFocusRefLatest = useRef(fallbackFocusRef);

  onCloseRef.current = onClose;
  fallbackFocusRefLatest.current = fallbackFocusRef;

  const titleId = useId();
  const descriptionId = useId();
  const hasDescription = Boolean(description);
  const hasSubtitle = Boolean(subtitle);
  const describedById = hasDescription || hasSubtitle ? descriptionId : undefined;

  // Sync open prop with native showModal() / close() and manage focus lifecycle
  useEffect(() => {
    const dialog = dialogRef.current;

    if (open) {
      if (!wasOpenRef.current) {
        previousActiveElementRef.current =
          typeof document !== 'undefined' &&
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        wasOpenRef.current = true;
      }
      syncDialogOpenState(dialog, true);
    } else {
      syncDialogOpenState(dialog, false);
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        const previousEl = previousActiveElementRef.current;
        previousActiveElementRef.current = null;
        restoreDialogFocus(previousEl, fallbackFocusRefLatest.current?.current);
      }
    }
  }, [open]);

  // Ensure dialog closes and focus is restored if component unmounts while open
  useEffect(() => {
    return () => {
      const dialog = dialogRef.current;
      syncDialogOpenState(dialog, false);
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        const previousEl = previousActiveElementRef.current;
        previousActiveElementRef.current = null;
        restoreDialogFocus(previousEl, fallbackFocusRefLatest.current?.current);
      }
    };
  }, []);

  // Intercept native Escape cancel event to keep React state synchronized
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (event: Event) => {
      handleDialogCancelEvent(event, () => onCloseRef.current());
    };

    dialog.addEventListener('cancel', handleCancel);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
    };
  }, []);

  const handleBackdropClick = (event: React.MouseEvent<HTMLDialogElement>) => {
    handleDialogBackdropClick(
      event.target,
      dialogRef.current,
      closeOnBackdropClick,
      onClose
    );
  };

  return (
    <dialog
      ref={dialogRef}
      role={variant}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={describedById}
      onClick={handleBackdropClick}
      className={`p-0 m-auto bg-transparent border-0 text-inherit overflow-visible w-[calc(100%-2rem)] ${maxWidthClassName} ${backdropClassName}`}
    >
      <div className={panelClassName}>
        {/* Header */}
        <div className={headerClassName}>
          <div className="flex items-center gap-2.5 min-w-0">
            {icon}
            <div className="min-w-0">
              <h3 id={titleId} className={titleClassName}>
                {title}
              </h3>
              {hasSubtitle && (
                <p
                  id={!hasDescription ? descriptionId : undefined}
                  className={subtitleClassName}
                >
                  {subtitle}
                </p>
              )}
            </div>
          </div>

          {showCloseButton && (
            <button
              type="button"
              onClick={onClose}
              aria-label={closeLabel}
              className={closeButtonClassName}
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Optional body description linked via aria-describedby */}
        {hasDescription && (
          <p id={descriptionId} className={descriptionClassName}>
            {description}
          </p>
        )}

        {children}
      </div>
    </dialog>
  );
}
