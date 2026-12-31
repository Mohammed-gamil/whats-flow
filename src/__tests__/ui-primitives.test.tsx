import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';

describe('FormField', () => {
  it('binds label htmlFor to the wrapped input id using React useId()', () => {
    const html = renderToStaticMarkup(
      <FormField label="Session Name">
        <input type="text" placeholder="sales-agent-1" />
      </FormField>
    );

    const forMatch = html.match(/<label[^>]*for="([^"]+)"/);
    const idMatch = html.match(/<input[^>]*id="([^"]+)"/);

    expect(forMatch).not.toBeNull();
    expect(idMatch).not.toBeNull();
    expect(forMatch![1]).toBeTruthy();
    expect(forMatch![1]).toBe(idMatch![1]);
    expect(html).toContain('Session Name');
  });

  it('supports visuallyHiddenLabel with sr-only class', () => {
    const html = renderToStaticMarkup(
      <FormField label="Search sessions" visuallyHiddenLabel>
        <input type="text" />
      </FormField>
    );

    expect(html).toMatch(/<label[^>]*class="[^"]*\bsr-only\b[^"]*"/);
    expect(html).toContain('Search sessions');
  });

  it('links helperText and error via aria-describedby and sets aria-invalid on error', () => {
    const html = renderToStaticMarkup(
      <FormField
        label="Phone Number"
        helperText="Digits only, no spaces."
        error="Phone number is required."
      >
        <input type="text" />
      </FormField>
    );

    const idMatch = html.match(/<input[^>]*\bid="([^"]+)"/);
    expect(idMatch).not.toBeNull();
    const controlId = idMatch![1];

    expect(html).toContain(`id="${controlId}-helper"`);
    expect(html).toContain(`id="${controlId}-error"`);
    expect(html).toContain(`aria-describedby="${controlId}-helper ${controlId}-error"`);
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('role="alert"');
  });

  it('supports render-prop children for composite layouts', () => {
    const html = renderToStaticMarkup(
      <FormField label="Custom Delay" helperText="Minimum 5 seconds">
        {(fieldProps) => (
          <div className="relative">
            <input {...fieldProps} type="number" defaultValue={30} />
            <span>sec</span>
          </div>
        )}
      </FormField>
    );

    const forMatch = html.match(/<label[^>]*for="([^"]+)"/);
    const idMatch = html.match(/<input[^>]*id="([^"]+)"/);

    expect(forMatch).not.toBeNull();
    expect(idMatch).not.toBeNull();
    expect(forMatch![1]).toBe(idMatch![1]);
    expect(html).toContain(`aria-describedby="${idMatch![1]}-helper"`);
  });

  it('generates distinct IDs for multiple FormField instances', () => {
    const html = renderToStaticMarkup(
      <div>
        <FormField label="First Field">
          <input type="text" />
        </FormField>
        <FormField label="Second Field">
          <input type="text" />
        </FormField>
      </div>
    );

    const ids = [...html.matchAll(/<input[^>]*id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe('IconButton', () => {
  it('forwards aria-label, defaults to type="button", and marks icon children aria-hidden="true"', () => {
    const html = renderToStaticMarkup(
      <IconButton aria-label="Close modal" className="p-2">
        <svg data-testid="close-icon" />
      </IconButton>
    );

    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="Close modal"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('class="p-2"');
  });

  it('wraps text glyph children in aria-hidden="true" span', () => {
    const html = renderToStaticMarkup(
      <IconButton aria-label="Dismiss dialog">✕</IconButton>
    );

    expect(html).toContain('aria-label="Dismiss dialog"');
    expect(html).toContain('<span aria-hidden="true">✕</span>');
  });

  it('allows overriding button type and forwarding native props', () => {
    const html = renderToStaticMarkup(
      <IconButton
        aria-label="Stop and reset queue"
        type="submit"
        disabled
        title="Stop & Reset Queue"
      >
        <svg />
      </IconButton>
    );

    expect(html).toContain('type="submit"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('title="Stop &amp; Reset Queue"');
  });
});
