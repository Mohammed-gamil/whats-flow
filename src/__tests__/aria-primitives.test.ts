import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as fs from 'fs';
import * as path from 'path';

import { AlertBanner } from '@/components/ui/AlertBanner';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { LogFeed } from '@/components/ui/LogFeed';
import { ToastProvider, toastReducer, ToastItem } from '@/components/ui/ToastProvider';
import {
  ConfirmDialog,
  computeNextFocusIndex,
  handleConfirmDialogKeyDown,
} from '@/components/ui/ConfirmDialog';
import { AutomationMonitorSection } from '@/components/AutomationMonitorSection';
import { CsvUploader } from '@/components/CsvUploader';
import { SavedTemplatesSection } from '@/components/SavedTemplatesSection';
import { OpenWaSessionCard } from '@/components/OpenWaSessionCard';
import { CreateSessionModal } from '@/components/CreateSessionModal';
import { AutoGroupJoiner } from '@/components/groups/AutoGroupJoiner';
import { BulkGroupGenerator } from '@/components/groups/BulkGroupGenerator';

describe('Shared ARIA feedback primitives', () => {
  describe('AlertBanner', () => {
    it('renders assertive alert semantics for error variant', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          AlertBanner,
          { id: 'form-error', variant: 'error', title: 'Validation Error' },
          'Session name is required.'
        )
      );

      expect(html).toContain('id="form-error"');
      expect(html).toContain('role="alert"');
      expect(html).toContain('aria-live="assertive"');
      expect(html).toContain('aria-atomic="true"');
      expect(html).toContain('Validation Error');
      expect(html).toContain('Session name is required.');
    });

    it('renders polite status semantics for status variant', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          AlertBanner,
          { variant: 'status' },
          'Settings saved successfully.'
        )
      );

      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain('aria-atomic="true"');
      expect(html).toContain('Settings saved successfully.');
    });
  });

  describe('ProgressBar', () => {
    it('renders valid progressbar role, bounds, clamped value, and label without aria-live', () => {
      const html = renderToStaticMarkup(
        React.createElement(ProgressBar, {
          value: 42,
          'aria-label': 'Total Batch Progress',
          'aria-valuetext': '42% complete',
        })
      );

      expect(html).toContain('role="progressbar"');
      expect(html).toContain('aria-valuenow="42"');
      expect(html).toContain('aria-valuemin="0"');
      expect(html).toContain('aria-valuemax="100"');
      expect(html).toContain('aria-label="Total Batch Progress"');
      expect(html).toContain('aria-valuetext="42% complete"');
      expect(html).not.toContain('aria-live');
    });

    it('clamps out-of-range and NaN values safely', () => {
      const highHtml = renderToStaticMarkup(
        React.createElement(ProgressBar, { value: 150, 'aria-label': 'Over' })
      );
      expect(highHtml).toContain('aria-valuenow="100"');

      const lowHtml = renderToStaticMarkup(
        React.createElement(ProgressBar, { value: -20, 'aria-label': 'Under' })
      );
      expect(lowHtml).toContain('aria-valuenow="0"');

      const nanHtml = renderToStaticMarkup(
        React.createElement(ProgressBar, { value: Number.NaN, 'aria-label': 'NaN' })
      );
      expect(nanHtml).toContain('aria-valuenow="0"');
    });
  });

  describe('LogFeed', () => {
    it('renders polite log live region with keyboard focusability', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          LogFeed,
          { 'aria-label': 'Execution Log' },
          React.createElement('div', null, 'Batch started')
        )
      );

      expect(html).toContain('role="log"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain('aria-relevant="additions text"');
      expect(html).toContain('aria-label="Execution Log"');
      expect(html).toContain('tabindex="0"');
      expect(html).toContain('Batch started');
    });
  });

  describe('ToastProvider', () => {
    it('pre-mounts both assertive role="alert" and polite role="status" live regions in the DOM', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          ToastProvider,
          null,
          React.createElement('main', null, 'App Content')
        )
      );

      expect(html).toContain('App Content');
      expect(html).toContain('role="alert"');
      expect(html).toContain('aria-live="assertive"');
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
    });

    it('routes error toasts to assertive alert region and status toasts to polite status region', () => {
      const errorToast: ToastItem = {
        id: 't1',
        message: 'Failed to start background automation',
        variant: 'error',
        duration: 7000,
      };
      const statusToast: ToastItem = {
        id: 't2',
        message: 'WhatsApp AI Settings saved.',
        variant: 'status',
        duration: 5000,
      };

      let state = toastReducer([], { type: 'ADD', toast: errorToast });
      state = toastReducer(state, { type: 'ADD', toast: statusToast });
      expect(state).toHaveLength(2);

      const html = renderToStaticMarkup(
        React.createElement(ToastProvider, { initialToasts: state }, null)
      );

      const alertRegionMatch = html.match(/role="alert"[^>]*>([\s\S]*?)role="status"/);
      expect(alertRegionMatch).not.toBeNull();
      expect(alertRegionMatch![1]).toContain('Failed to start background automation');
      expect(alertRegionMatch![1]).not.toContain('WhatsApp AI Settings saved.');

      const statusRegionIdx = html.indexOf('role="status"');
      expect(statusRegionIdx).toBeGreaterThan(-1);
      expect(html.slice(statusRegionIdx)).toContain('WhatsApp AI Settings saved.');

      const afterDismiss = toastReducer(state, { type: 'DISMISS', id: 't1' });
      expect(afterDismiss).toHaveLength(1);
      expect(afterDismiss[0].id).toBe('t2');
    });
  });

  describe('ConfirmDialog', () => {
    it('renders nothing when closed', () => {
      const html = renderToStaticMarkup(
        React.createElement(ConfirmDialog, {
          isOpen: false,
          title: 'Delete Template?',
          description: 'This cannot be undone.',
          onConfirm: () => {},
          onCancel: () => {},
        })
      );

      expect(html).toBe('');
    });

    it('renders alertdialog semantics with matching aria-labelledby and aria-describedby when open', () => {
      const html = renderToStaticMarkup(
        React.createElement(ConfirmDialog, {
          isOpen: true,
          title: 'Force-Kill Engine Process?',
          description: 'Use only if session is stuck.',
          confirmLabel: 'Force Kill',
          cancelLabel: 'Cancel',
          onConfirm: () => {},
          onCancel: () => {},
        })
      );

      expect(html).toContain('role="alertdialog"');
      expect(html).toContain('aria-modal="true"');
      expect(html).toContain('Force-Kill Engine Process?');
      expect(html).toContain('Use only if session is stuck.');

      const labelledByMatch = html.match(/aria-labelledby="([^"]+)"/);
      const describedByMatch = html.match(/aria-describedby="([^"]+)"/);
      expect(labelledByMatch).not.toBeNull();
      expect(describedByMatch).not.toBeNull();
      expect(html).toContain(`id="${labelledByMatch![1]}"`);
      expect(html).toContain(`id="${describedByMatch![1]}"`);
    });

    it('computes circular Tab and Shift+Tab focus trap indices correctly', () => {
      expect(computeNextFocusIndex(0, 2, false)).toBe(1);
      expect(computeNextFocusIndex(1, 2, false)).toBe(0);
      expect(computeNextFocusIndex(-1, 2, false)).toBe(0);

      expect(computeNextFocusIndex(1, 2, true)).toBe(0);
      expect(computeNextFocusIndex(0, 2, true)).toBe(1);
      expect(computeNextFocusIndex(-1, 2, true)).toBe(1);

      expect(computeNextFocusIndex(0, 0, false)).toBe(-1);
    });

    it('traps Tab/Shift+Tab focus within dialog controls and cancels on Escape', () => {
      let active: unknown = null;
      const cancelBtn = { focus: jest.fn(() => { active = cancelBtn; }) };
      const confirmBtn = { focus: jest.fn(() => { active = confirmBtn; }) };
      const onCancel = jest.fn();

      // Start focused on Cancel button
      active = cancelBtn;

      // Tab moves forward to Confirm button
      const tab1 = { key: 'Tab', shiftKey: false, preventDefault: jest.fn() };
      handleConfirmDialogKeyDown({
        event: tab1,
        focusables: [cancelBtn, confirmBtn],
        activeElement: active,
        isLoading: false,
        onCancel,
      });
      expect(tab1.preventDefault).toHaveBeenCalledTimes(1);
      expect(confirmBtn.focus).toHaveBeenCalledTimes(1);
      expect(active).toBe(confirmBtn);

      // Tab from last button wraps back to first button
      const tab2 = { key: 'Tab', shiftKey: false, preventDefault: jest.fn() };
      handleConfirmDialogKeyDown({
        event: tab2,
        focusables: [cancelBtn, confirmBtn],
        activeElement: active,
        isLoading: false,
        onCancel,
      });
      expect(tab2.preventDefault).toHaveBeenCalledTimes(1);
      expect(cancelBtn.focus).toHaveBeenCalledTimes(1);
      expect(active).toBe(cancelBtn);

      // Shift+Tab from first button wraps to last button
      const shiftTab = { key: 'Tab', shiftKey: true, preventDefault: jest.fn() };
      handleConfirmDialogKeyDown({
        event: shiftTab,
        focusables: [cancelBtn, confirmBtn],
        activeElement: active,
        isLoading: false,
        onCancel,
      });
      expect(shiftTab.preventDefault).toHaveBeenCalledTimes(1);
      expect(confirmBtn.focus).toHaveBeenCalledTimes(2);
      expect(active).toBe(confirmBtn);

      // Escape while loading does NOT cancel
      const escLoading = { key: 'Escape', shiftKey: false, preventDefault: jest.fn() };
      handleConfirmDialogKeyDown({
        event: escLoading,
        focusables: [cancelBtn, confirmBtn],
        activeElement: active,
        isLoading: true,
        onCancel,
      });
      expect(onCancel).not.toHaveBeenCalled();

      // Escape when idle cancels dialog
      const escIdle = { key: 'Escape', shiftKey: false, preventDefault: jest.fn() };
      handleConfirmDialogKeyDown({
        event: escIdle,
        focusables: [cancelBtn, confirmBtn],
        activeElement: active,
        isLoading: false,
        onCancel,
      });
      expect(escIdle.preventDefault).toHaveBeenCalledTimes(1);
      expect(onCancel).toHaveBeenCalledTimes(1);
    });
  });

  describe('Component ARIA integrations', () => {
    it('AutomationMonitorSection renders accessible ProgressBar and LogFeed', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          ToastProvider,
          null,
          React.createElement(AutomationMonitorSection, {
            parseResult: null,
            variations: [],
            delaySettings: { delayMinutes: 0.5, delaySeconds: 30 },
          })
        )
      );

      expect(html).toContain('role="progressbar"');
      expect(html).toContain('aria-valuemin="0"');
      expect(html).toContain('aria-valuemax="100"');
      expect(html).toContain('aria-valuenow="0"');
      expect(html).toContain('role="log"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain('tabindex="0"');
    });

    it('CsvUploader renders AlertBanner and links file input with aria-invalid and aria-describedby on parse errors', () => {
      const html = renderToStaticMarkup(
        React.createElement(CsvUploader, {
          parseResult: {
            headers: [],
            recipientColumn: null,
            rows: [],
            totalRows: 0,
            validRowsCount: 0,
            errors: ['Missing phone column in CSV file.'],
            filename: 'bad.csv',
          },
          onCsvParsed: () => {},
        })
      );

      expect(html).toContain('id="csv-upload-errors"');
      expect(html).toContain('role="alert"');
      expect(html).toContain('aria-invalid="true"');
      expect(html).toContain('aria-describedby="csv-upload-errors"');
      expect(html).toContain('Missing phone column in CSV file.');
    });

    it('SavedTemplatesSection pre-mounts a persistent role="status" live region', () => {
      const html = renderToStaticMarkup(
        React.createElement(SavedTemplatesSection, {
          csvHeaders: ['name', 'phone'],
          onApplyTemplate: () => {},
          currentVariations: [],
        })
      );

      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
    });

    it('OpenWaSessionCard renders Force Kill button for loaded engine sessions', () => {
      const html = renderToStaticMarkup(
        React.createElement(OpenWaSessionCard, {
          session: {
            id: 'sess-1',
            name: 'sales-bot',
            status: 'ready',
            engineLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
          baseUrl: 'http://localhost:2785/api',
          apiKey: '',
          onRefresh: () => {},
        })
      );

      expect(html).toContain('Force Kill');
      expect(html).toContain('Delete');
    });

    it('CreateSessionModal, AutoGroupJoiner, and BulkGroupGenerator render labeled form inputs', () => {
      const modalHtml = renderToStaticMarkup(
        React.createElement(CreateSessionModal, {
          baseUrl: 'http://localhost:2785/api',
          apiKey: '',
          onClose: () => {},
          onSessionCreated: () => {},
        })
      );
      expect(modalHtml).toContain('for="session-name-input"');
      expect(modalHtml).toContain('id="session-name-input"');

      const joinerHtml = renderToStaticMarkup(
        React.createElement(AutoGroupJoiner, {
          sessions: [],
          selectedSessionId: '',
        })
      );
      expect(joinerHtml).toContain('for="group-invite-links-input"');
      expect(joinerHtml).toContain('id="group-invite-links-input"');

      const generatorHtml = renderToStaticMarkup(
        React.createElement(BulkGroupGenerator, {
          sessions: [],
          selectedSessionId: '',
        })
      );
      expect(generatorHtml).toContain('for="bulk-group-name-input"');
      expect(generatorHtml).toContain('id="bulk-group-name-input"');
      expect(generatorHtml).toContain('for="bulk-group-members-input"');
      expect(generatorHtml).toContain('id="bulk-group-members-input"');
    });

    it('contains zero native alert() or confirm() calls across src/components/', () => {
      const componentsDir = path.resolve(__dirname, '../components');
      const collectTsxFiles = (dir: string): string[] => {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        return entries.flatMap((entry) => {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) return collectTsxFiles(fullPath);
          return entry.name.endsWith('.tsx') ? [fullPath] : [];
        });
      };

      const files = collectTsxFiles(componentsDir);
      expect(files.length).toBeGreaterThan(0);

      const offending: string[] = [];
      for (const file of files) {
        const content = fs.readFileSync(file, 'utf-8');
        if (/\b(?:alert|confirm)\s*\(/.test(content)) {
          offending.push(path.relative(componentsDir, file));
        }
      }

      expect(offending).toEqual([]);
    });
  });
});
