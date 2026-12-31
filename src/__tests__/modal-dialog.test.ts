import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ModalDialog,
  syncDialogOpenState,
  handleDialogCancelEvent,
  handleDialogBackdropClick,
  restoreDialogFocus,
  DialogLike,
} from '@/components/ModalDialog';

describe('ModalDialog', () => {
  describe('ARIA attributes and close button semantics', () => {
    it('renders standard dialog with aria-modal, aria-labelledby, aria-describedby, and labeled close button', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          ModalDialog,
          {
            open: true,
            onClose: jest.fn(),
            title: 'Create WhatsApp Session',
            subtitle: 'Register a new WhatsApp Gateway session instance',
          },
          React.createElement('div', null, 'Form body')
        )
      );

      expect(html).toContain('<dialog');
      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-modal="true"');

      const labelledByMatch = html.match(/aria-labelledby="([^"]+)"/);
      expect(labelledByMatch).not.toBeNull();
      const titleId = labelledByMatch![1];
      expect(html).toContain(`id="${titleId}"`);
      expect(html).toContain('Create WhatsApp Session');

      const describedByMatch = html.match(/aria-describedby="([^"]+)"/);
      expect(describedByMatch).not.toBeNull();
      const descId = describedByMatch![1];
      expect(html).toContain(`id="${descId}"`);
      expect(html).toContain('Register a new WhatsApp Gateway session instance');

      // Labeled close button with decorative icon hidden from screen readers
      expect(html).toContain('type="button"');
      expect(html).toContain('aria-label="Close dialog"');
      expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
    });

    it('omits aria-describedby when neither description nor subtitle is provided', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          ModalDialog,
          {
            open: true,
            onClose: jest.fn(),
            title: 'Start New Direct WhatsApp Outreach',
          },
          React.createElement('div', null, 'Content')
        )
      );

      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-labelledby="');
      expect(html).not.toContain('aria-describedby="');
    });

    it('renders alertdialog variant with role="alertdialog", aria-describedby, and no close button by default', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          ModalDialog,
          {
            open: true,
            onClose: jest.fn(),
            variant: 'alertdialog',
            title: 'Delete Session?',
            description: 'This will un-register the session and cannot be undone.',
          },
          React.createElement('div', null, 'Actions')
        )
      );

      expect(html).toContain('role="alertdialog"');
      expect(html).toContain('aria-modal="true"');

      const describedByMatch = html.match(/aria-describedby="([^"]+)"/);
      expect(describedByMatch).not.toBeNull();
      expect(html).toContain(`id="${describedByMatch![1]}"`);
      expect(html).toContain('This will un-register the session and cannot be undone.');
      expect(html).not.toContain('aria-label="Close dialog"');
    });

    it('supports custom closeLabel on the header close button', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          ModalDialog,
          {
            open: true,
            onClose: jest.fn(),
            title: 'Dossier',
            closeLabel: 'Close dossier dialog',
          },
          React.createElement('div', null, 'Body')
        )
      );

      expect(html).toContain('aria-label="Close dossier dialog"');
    });
  });

  describe('syncDialogOpenState (guarded showModal and close)', () => {
    function createMockDialog(initialOpen = false): DialogLike & {
      showModal: jest.Mock;
      close: jest.Mock;
    } {
      const dialog = {
        open: initialOpen,
        showModal: jest.fn(() => {
          if (dialog.open) {
            throw new Error('InvalidStateError: dialog is already open');
          }
          dialog.open = true;
        }),
        close: jest.fn(() => {
          dialog.open = false;
        }),
      };
      return dialog;
    }

    it('calls showModal() once when opening and does not throw on repeated renders', () => {
      const dialog = createMockDialog(false);

      syncDialogOpenState(dialog, true);
      expect(dialog.showModal).toHaveBeenCalledTimes(1);
      expect(dialog.open).toBe(true);

      // Repeated render while already open must not invoke showModal() again
      expect(() => syncDialogOpenState(dialog, true)).not.toThrow();
      expect(dialog.showModal).toHaveBeenCalledTimes(1);
    });

    it('calls close() only when dialog is currently open', () => {
      const dialog = createMockDialog(true);

      syncDialogOpenState(dialog, false);
      expect(dialog.close).toHaveBeenCalledTimes(1);
      expect(dialog.open).toBe(false);

      syncDialogOpenState(dialog, false);
      expect(dialog.close).toHaveBeenCalledTimes(1);
    });

    it('safely ignores null dialog ref', () => {
      expect(() => syncDialogOpenState(null, true)).not.toThrow();
      expect(() => syncDialogOpenState(null, false)).not.toThrow();
    });
  });

  describe('handleDialogCancelEvent (Escape dismissal)', () => {
    it('prevents default native close and invokes onClose callback', () => {
      const preventDefault = jest.fn();
      const onClose = jest.fn();

      handleDialogCancelEvent({ preventDefault }, onClose);

      expect(preventDefault).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('handleDialogBackdropClick', () => {
    it('dismisses non-destructive dialogs when clicking directly on the dialog backdrop', () => {
      const dialog = {} as EventTarget;
      const onClose = jest.fn();

      handleDialogBackdropClick(dialog, dialog, true, onClose);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('does not dismiss when clicking inside the dialog panel', () => {
      const dialog = {} as EventTarget;
      const innerButton = {} as EventTarget;
      const onClose = jest.fn();

      handleDialogBackdropClick(innerButton, dialog, true, onClose);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('does not dismiss when backdrop dismissal is disabled (alertdialog)', () => {
      const dialog = {} as EventTarget;
      const onClose = jest.fn();

      handleDialogBackdropClick(dialog, dialog, false, onClose);
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  describe('restoreDialogFocus', () => {
    it('restores focus to the triggering element when it is still connected', () => {
      const trigger = { isConnected: true, focus: jest.fn() } as unknown as HTMLElement;
      const fallback = { isConnected: true, focus: jest.fn() } as unknown as HTMLElement;

      restoreDialogFocus(trigger, fallback, undefined);

      expect(trigger.focus).toHaveBeenCalledTimes(1);
      expect(fallback.focus).not.toHaveBeenCalled();
    });

    it('falls back to fallbackElement when triggering element unmounted', () => {
      const disconnectedTrigger = { isConnected: false, focus: jest.fn() } as unknown as HTMLElement;
      const fallback = { isConnected: true, focus: jest.fn() } as unknown as HTMLElement;

      restoreDialogFocus(disconnectedTrigger, fallback, undefined);

      expect(disconnectedTrigger.focus).not.toHaveBeenCalled();
      expect(fallback.focus).toHaveBeenCalledTimes(1);
    });

    it('falls back to <main> landmark when trigger and fallback are disconnected', () => {
      const disconnectedTrigger = { isConnected: false, focus: jest.fn() } as unknown as HTMLElement;
      const mainEl = {
        isConnected: true,
        hasAttribute: jest.fn(() => false),
        setAttribute: jest.fn(),
        focus: jest.fn(),
      } as unknown as HTMLElement;
      const mockDoc = {
        querySelector: jest.fn(() => mainEl),
        body: null,
      } as unknown as Document;

      restoreDialogFocus(disconnectedTrigger, null, mockDoc);

      expect(mainEl.setAttribute).toHaveBeenCalledWith('tabindex', '-1');
      expect(mainEl.focus).toHaveBeenCalledTimes(1);
    });

    it('falls back to document.body when no <main> landmark exists', () => {
      const bodyEl = {
        hasAttribute: jest.fn(() => false),
        setAttribute: jest.fn(),
        focus: jest.fn(),
      } as unknown as HTMLElement;
      const mockDoc = {
        querySelector: jest.fn(() => null),
        body: bodyEl,
      } as unknown as Document;

      restoreDialogFocus(null, null, mockDoc);

      expect(bodyEl.setAttribute).toHaveBeenCalledWith('tabindex', '-1');
      expect(bodyEl.focus).toHaveBeenCalledTimes(1);
    });
  });
});
