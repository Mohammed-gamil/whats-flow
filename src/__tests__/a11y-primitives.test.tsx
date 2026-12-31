/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom';
import React, { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Tabs, TabList, Tab, TabPanel } from '@/components/ui/Tabs';
import { DataTable } from '@/components/ui/DataTable';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { OpenWaQrPairingModal } from '@/components/OpenWaQrPairingModal';
import { CsvUploader } from '@/components/CsvUploader';
import { SavedTemplatesSection } from '@/components/SavedTemplatesSection';
import { AutomationMonitorSection } from '@/components/AutomationMonitorSection';
import { WhatsAppAgentTab } from '@/components/WhatsAppAgentTab';
import { OpenWaClient } from '@/lib/openwa-client';

function DemoTabs() {
  const [active, setActive] = useState('one');
  return (
    <Tabs value={active} onValueChange={setActive} idPrefix="demo">
      <TabList aria-label="Demo workspaces">
        <Tab value="one">Tab One</Tab>
        <Tab value="two">Tab Two</Tab>
        <Tab value="three">Tab Three</Tab>
      </TabList>
      <TabPanel value="one">Panel One Content</TabPanel>
      <TabPanel value="two">Panel Two Content</TabPanel>
      <TabPanel value="three">Panel Three Content</TabPanel>
    </Tabs>
  );
}

describe('Accessible Tabs primitive', () => {
  it('exposes WAI-ARIA tablist, tab, tabpanel relationships and roving tabIndex', () => {
    render(<DemoTabs />);

    const tablist = screen.getByRole('tablist', { name: 'Demo workspaces' });
    expect(tablist).toBeInTheDocument();

    const tab1 = screen.getByRole('tab', { name: 'Tab One' });
    const tab2 = screen.getByRole('tab', { name: 'Tab Two' });
    const tab3 = screen.getByRole('tab', { name: 'Tab Three' });

    expect(tab1).toHaveAttribute('type', 'button');
    expect(tab1).toHaveAttribute('aria-selected', 'true');
    expect(tab1).toHaveAttribute('tabindex', '0');
    expect(tab2).toHaveAttribute('aria-selected', 'false');
    expect(tab2).toHaveAttribute('tabindex', '-1');
    expect(tab3).toHaveAttribute('aria-selected', 'false');
    expect(tab3).toHaveAttribute('tabindex', '-1');

    const panel1 = screen.getByRole('tabpanel');
    expect(panel1).toHaveTextContent('Panel One Content');
    expect(tab1).toHaveAttribute('aria-controls', panel1.id);
    expect(panel1).toHaveAttribute('aria-labelledby', tab1.id);
  });

  it('supports ArrowRight, ArrowLeft, Home, and End navigation with wrap-around', () => {
    render(<DemoTabs />);

    const tab1 = screen.getByRole('tab', { name: 'Tab One' });
    const tab2 = screen.getByRole('tab', { name: 'Tab Two' });
    const tab3 = screen.getByRole('tab', { name: 'Tab Three' });

    tab1.focus();
    fireEvent.keyDown(tab1, { key: 'ArrowRight' });
    expect(tab2).toHaveFocus();
    expect(tab2).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Panel Two Content');

    fireEvent.keyDown(tab2, { key: 'End' });
    expect(tab3).toHaveFocus();
    expect(tab3).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Panel Three Content');

    // Wrap around from last to first on ArrowRight
    fireEvent.keyDown(tab3, { key: 'ArrowRight' });
    expect(tab1).toHaveFocus();
    expect(tab1).toHaveAttribute('aria-selected', 'true');

    // Wrap around from first to last on ArrowLeft
    fireEvent.keyDown(tab1, { key: 'ArrowLeft' });
    expect(tab3).toHaveFocus();
    expect(tab3).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(tab3, { key: 'Home' });
    expect(tab1).toHaveFocus();
    expect(tab1).toHaveAttribute('aria-selected', 'true');
  });
});

describe('Accessible DataTable primitive', () => {
  it('renders a caption as first child and enforces scope="col" and optional scope="row"', () => {
    const rows = [
      { id: '1', name: 'Alice', phone: '+201001112222' },
      { id: '2', name: 'Bob', phone: '+201003334444' },
    ];

    const { container } = render(
      <DataTable
        caption="Sample contacts table"
        data={rows}
        getRowKey={(r) => r.id}
        columns={[
          { key: 'id', header: '#', isRowHeader: true, render: (r) => r.id },
          { key: 'name', header: 'Name', render: (r) => r.name },
          { key: 'phone', header: 'Phone', render: (r) => r.phone },
        ]}
      />
    );

    const table = container.querySelector('table');
    expect(table).not.toBeNull();
    expect(table?.firstElementChild?.tagName.toLowerCase()).toBe('caption');
    expect(table?.firstElementChild).toHaveTextContent('Sample contacts table');

    const colHeaders = container.querySelectorAll('thead th[scope="col"]');
    expect(colHeaders).toHaveLength(3);

    const rowHeaders = container.querySelectorAll('tbody th[scope="row"]');
    expect(rowHeaders).toHaveLength(2);
    expect(rowHeaders[0]).toHaveTextContent('1');
  });
});

describe('Accessible StatusBadge primitive', () => {
  it('pairs non-color icon cues with explicit text labels across variants', () => {
    const { container } = render(
      <div>
        <StatusBadge variant="success" label="Connected" />
        <StatusBadge variant="error" label="[ERR]" />
        <StatusBadge variant="warning" label="[WARN]" />
        <StatusBadge variant="neutral" label="Offline" labelSrOnly />
      </div>
    );

    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('[ERR]')).toBeInTheDocument();
    expect(screen.getByText('[WARN]')).toBeInTheDocument();
    expect(screen.getByText('Offline')).toHaveClass('sr-only');

    const icons = container.querySelectorAll('[aria-hidden="true"]');
    expect(icons.length).toBeGreaterThanOrEqual(4);
  });
});

describe('OpenWaQrPairingModal tabs and QR scan motion control', () => {
  beforeAll(() => {
    if (typeof HTMLDialogElement !== 'undefined') {
      if (!HTMLDialogElement.prototype.showModal) {
        HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
          this.setAttribute('open', '');
        };
      }
      if (!HTMLDialogElement.prototype.close) {
        HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
          this.removeAttribute('open');
        };
      }
    }
  });

  beforeEach(() => {
    jest.spyOn(OpenWaClient.prototype, 'fetchQrCode').mockResolvedValue({
      qrCode: 'data:image/png;base64,AAAA',
    } as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('exposes accessible tabs and toggles the QR scan laser animation with aria-pressed', async () => {
    render(
      <OpenWaQrPairingModal
        session={{
          id: 'sess-1',
          name: 'Sales Bot',
          status: 'qr_ready',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          engineLoaded: true,
        }}
        baseUrl="http://localhost:3001"
        apiKey="test-key"
        onClose={jest.fn()}
      />
    );

    // Wait for QR image & laser to appear
    await waitFor(() => {
      expect(screen.getByAltText('WhatsApp Gateway QR Code')).toBeInTheDocument();
    });

    expect(screen.getByTestId('qr-scan-laser')).toBeInTheDocument();

    const pauseBtn = screen.getByRole('button', { name: /Pause Scan Animation/i });
    expect(pauseBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(pauseBtn);
    expect(screen.queryByTestId('qr-scan-laser')).not.toBeInTheDocument();

    const resumeBtn = screen.getByRole('button', { name: /Resume Scan Animation/i });
    expect(resumeBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(resumeBtn);
    expect(screen.getByTestId('qr-scan-laser')).toBeInTheDocument();

    // Verify tab keyboard navigation in modal
    const qrTab = screen.getByRole('tab', { name: /Scan QR Code/i });
    const pairingTab = screen.getByRole('tab', { name: /8-Digit Pairing Code/i });
    qrTab.focus();
    fireEvent.keyDown(qrTab, { key: 'ArrowRight' });
    expect(pairingTab).toHaveFocus();
    expect(pairingTab).toHaveAttribute('aria-selected', 'true');
  });
});

describe('Migrated data table and non-color status indicators', () => {
  it('CsvUploader renders sample preview with caption and scoped column headers', () => {
    const { container } = render(
      <CsvUploader
        parseResult={{
          headers: ['Name', 'Phone'],
          recipientColumn: 'Phone',
          rows: [{ __id: 'r1', Name: 'Sara', Phone: '+201001112222' }],
          totalRows: 1,
          validRowsCount: 1,
          errors: [],
        }}
        onCsvParsed={jest.fn()}
      />
    );

    expect(container.querySelector('table > caption')).toBeInTheDocument();
    expect(container.querySelectorAll('thead th[scope="col"]')).toHaveLength(3);
  });

  it('SavedTemplatesSection renders explicit Matched and Missing text labels on variable pills', async () => {
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        templates: [
          {
            id: 'tpl-1',
            name: 'Welcome Outreach',
            description: 'Initial hello',
            requiredVariables: ['Name', 'Company'],
            variations: [{ id: 'v1', title: 'V1', content: 'Hi {{Name}} from {{Company}}' }],
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    });
    (global as any).fetch = mockFetch;

    render(
      <SavedTemplatesSection
        csvHeaders={['Name']}
        onApplyTemplate={jest.fn()}
        currentVariations={[]}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('{{Name}} · Matched')).toBeInTheDocument();
      expect(screen.getByText('{{Company}} · Missing')).toBeInTheDocument();
    });
  });

  it('AutomationMonitorSection renders queue DataTable with caption/scopes and explicit log severity tags', async () => {
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        state: {
          status: 'paused',
          queue: [
            {
              id: 'q1',
              rowIndex: 0,
              recipientContact: '+201001112222',
              resolvedMessage: 'Hello Sara',
              assignedVariation: { id: 'v1', title: 'Var A', content: 'Hello {{Name}}' },
              status: 'failed',
              error: 'Timeout',
            },
          ],
          currentIndex: 0,
          sentCount: 0,
          failedCount: 1,
          logs: [
            { id: 'l1', timestamp: Date.now(), type: 'success', message: 'Sent msg' },
            { id: 'l2', timestamp: Date.now(), type: 'error', message: 'Failed msg' },
            { id: 'l3', timestamp: Date.now(), type: 'warning', message: 'Slow response' },
            { id: 'l4', timestamp: Date.now(), type: 'step', message: 'Next batch' },
            { id: 'l5', timestamp: Date.now(), type: 'info', message: 'Idle' },
          ],
        },
      }),
    });
    (global as any).fetch = mockFetch;

    const { container } = render(
      <AutomationMonitorSection
        parseResult={null}
        variations={[]}
        delaySettings={{ delaySeconds: 10 }}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('[OK]')).toBeInTheDocument();
      expect(screen.getByText('[ERR]')).toBeInTheDocument();
      expect(screen.getByText('[WARN]')).toBeInTheDocument();
      expect(screen.getByText('[STEP]')).toBeInTheDocument();
      expect(screen.getByText('[INFO]')).toBeInTheDocument();
    });

    expect(container.querySelector('table > caption')).toBeInTheDocument();
    expect(container.querySelectorAll('thead th[scope="col"]')).toHaveLength(3);
  });

  it('WhatsAppAgentTab exposes accessible tablist and non-color connection StatusBadge', async () => {
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, sessions: [], outreaches: [] }),
    });
    (global as any).fetch = mockFetch;

    render(<WhatsAppAgentTab />);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalled();
    });

    expect(
      screen.getByRole('tablist', { name: 'WhatsApp AI Agent sections' })
    ).toBeInTheDocument();
    expect(screen.getByText('Offline')).toBeInTheDocument();

    const convTab = screen.getByRole('tab', { name: /Conversations/i });
    const connTab = screen.getByRole('tab', { name: /Connection & QR/i });
    convTab.focus();
    fireEvent.keyDown(convTab, { key: 'ArrowRight' });
    expect(connTab).toHaveFocus();
    expect(connTab).toHaveAttribute('aria-selected', 'true');
  });
});
