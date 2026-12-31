import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FileUploadTrigger } from '@/components/ui/FileUploadTrigger';
import { SelectableCard } from '@/components/ui/SelectableCard';
import { TabList, TabItem } from '@/components/ui/TabList';
import { CsvUploader } from '@/components/CsvUploader';
import { BulkGroupGenerator } from '@/components/groups/BulkGroupGenerator';
import { BulkMemberAdder } from '@/components/groups/BulkMemberAdder';
import { MessageBuilderSection } from '@/components/MessageBuilderSection';

describe('Accessible UI primitives', () => {
  describe('FileUploadTrigger', () => {
    it('renders compact variant with native button trigger and sr-only file input', () => {
      const html = renderToStaticMarkup(
        <FileUploadTrigger
          variant="compact"
          accept=".csv,.txt"
          onFileSelect={jest.fn()}
        >
          Upload CSV / Excel
        </FileUploadTrigger>
      );

      expect(html).toContain('<button type="button"');
      expect(html).toContain('Upload CSV / Excel');
      expect(html).toContain('<input type="file" accept=".csv,.txt"');
      expect(html).toContain('class="sr-only"');
      expect(html).not.toContain('class="hidden"');
      expect(html).toContain('focus-visible:ring-2');
    });

    it('renders dropzone variant with native button trigger, disabled propagation, and aria-label', () => {
      const html = renderToStaticMarkup(
        <FileUploadTrigger
          variant="dropzone"
          accept=".csv,.xlsx"
          disabled
          ariaLabel="Upload CSV or Excel file"
          onFileSelect={jest.fn()}
        >
          <span>Drop file here</span>
        </FileUploadTrigger>
      );

      expect(html).toContain('aria-label="Upload CSV or Excel file"');
      expect(html).toContain('<button type="button" disabled=""');
      expect(html).toContain('<input type="file" accept=".csv,.xlsx" disabled=""');
      expect(html).toContain('class="sr-only"');
      expect(html).not.toContain('class="hidden"');
      expect(html).toContain('focus-visible:ring-2');
    });
  });

  describe('SelectableCard', () => {
    it('renders non-interactive container with stretched primary button and sibling actions', () => {
      const html = renderToStaticMarkup(
        <SelectableCard
          label="Sarah (+12025550143)"
          onSelect={jest.fn()}
          selected
          selectionMode="current"
          actions={
            <button type="button" aria-label="Send Hook Now">
              Send Hook Now
            </button>
          }
        >
          <p>Latest message preview</p>
        </SelectableCard>
      );

      expect(html).toContain(
        '<button type="button" aria-label="Sarah (+12025550143)" aria-current="true"'
      );
      expect(html).toContain('focus-visible:ring-2');
      expect(html).toMatch(/<button type="button"[^>]*aria-current="true"[^>]*><\/button>/);
      expect(html).toContain(
        '<button type="button" aria-label="Send Hook Now">Send Hook Now</button>'
      );
    });

    it('supports aria-pressed selection mode and disabled primary trigger', () => {
      const html = renderToStaticMarkup(
        <SelectableCard
          label="Welcome Template"
          onSelect={jest.fn()}
          disabled
          selected={false}
          selectionMode="pressed"
          actions={
            <button type="button" aria-label="Delete template Welcome Template">
              Delete
            </button>
          }
        >
          <h3>Welcome Template</h3>
        </SelectableCard>
      );

      expect(html).toContain('disabled=""');
      expect(html).toContain('aria-pressed="false"');
      expect(html).toContain('aria-label="Delete template Welcome Template"');
    });
  });

  describe('TabList and TabItem', () => {
    it('renders role="tablist", native role="tab" buttons, and sibling action controls', () => {
      const html = renderToStaticMarkup(
        <TabList aria-label="Message variations">
          <TabItem
            id="variation-tab-1"
            controls="message-variation-panel"
            selected
            onSelect={jest.fn()}
            action={
              <button type="button" aria-label="Remove variation Variation 1">
                x
              </button>
            }
          >
            Variation 1
          </TabItem>
          <TabItem
            id="variation-tab-2"
            controls="message-variation-panel"
            selected={false}
            onSelect={jest.fn()}
          >
            Variation 2
          </TabItem>
        </TabList>
      );

      expect(html).toContain('role="tablist" aria-label="Message variations"');
      expect(html).toContain(
        '<button type="button" role="tab" id="variation-tab-1" aria-selected="true" aria-controls="message-variation-panel"'
      );
      expect(html).toContain(
        '<button type="button" role="tab" id="variation-tab-2" aria-selected="false" aria-controls="message-variation-panel"'
      );
      expect(html).toMatch(
        /Variation 1<\/button><div[^>]*><button type="button" aria-label="Remove variation Variation 1">x<\/button><\/div>/
      );
    });
  });

  describe('Adopted components', () => {
    it('CsvUploader renders FileUploadTrigger dropzone and sibling paste button without hidden file input', () => {
      const html = renderToStaticMarkup(
        <CsvUploader parseResult={null} onCsvParsed={jest.fn()} />
      );

      expect(html).toContain('aria-label="Upload CSV or Excel file"');
      expect(html).toContain('class="sr-only"');
      expect(html).not.toMatch(/<input[^>]*type="file"[^>]*class="hidden"/);
      expect(html).toMatch(
        /browse files<\/span><\/p>[\s\S]*?<\/button><\/div><div[^>]*><button type="button"[^>]*>[\s\S]*?Paste raw text data instead/
      );
    });

    it('BulkGroupGenerator and BulkMemberAdder render accessible compact FileUploadTrigger', () => {
      const groupHtml = renderToStaticMarkup(
        <BulkGroupGenerator sessions={[]} selectedSessionId="" />
      );
      const memberHtml = renderToStaticMarkup(
        <BulkMemberAdder sessions={[]} selectedSessionId="" />
      );

      for (const html of [groupHtml, memberHtml]) {
        expect(html).toContain('<input type="file" accept=".csv,.txt"');
        expect(html).toContain('class="sr-only"');
        expect(html).not.toMatch(/<input[^>]*type="file"[^>]*class="hidden"/);
        expect(html).toContain('Upload CSV / Excel');
        expect(html).toContain('focus-visible:ring-2');
      }
    });

    it('MessageBuilderSection renders semantic tablist, role="tab" buttons, and sibling remove buttons', () => {
      const html = renderToStaticMarkup(
        <MessageBuilderSection
          parseResult={null}
          variations={[
            { id: 'v1', title: 'Variation 1', content: 'Hello {{name}}' },
            { id: 'v2', title: 'Variation 2', content: 'Hi {{name}}' },
          ]}
          onUpdateVariations={jest.fn()}
        />
      );

      expect(html).toContain('role="tablist" aria-label="Message variations"');
      expect(html).toContain('role="tab" id="variation-tab-v1" aria-selected="true"');
      expect(html).toContain('role="tab" id="variation-tab-v2" aria-selected="false"');
      expect(html).toContain('aria-label="Remove variation Variation 1"');
      expect(html).toContain('aria-label="Remove variation Variation 2"');
      expect(html).toContain('role="tabpanel" id="message-variation-panel"');
    });
  });
});
