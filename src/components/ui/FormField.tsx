'use client';

import React, { useId } from 'react';
import { cn } from '@/lib/utils';

export interface FormFieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  required?: boolean;
}

type FormFieldControlElement = React.ReactElement<
  Partial<FormFieldControlProps> & Record<string, unknown>
>;

export interface FormFieldProps {
  /** Visible or screen-reader-only label text (required for accessibility). */
  label: React.ReactNode;
  /** Optional explicit control ID; defaults to a deterministic React useId(). */
  id?: string;
  /** Hides the label visually using sr-only while keeping it accessible to screen readers. */
  visuallyHiddenLabel?: boolean;
  /** Optional helper text automatically linked via aria-describedby. */
  helperText?: React.ReactNode;
  /** Optional validation error message automatically linked via aria-describedby and aria-invalid. */
  error?: React.ReactNode;
  /** Optional required flag forwarded to the form control. */
  required?: boolean;
  /** Optional secondary UI rendered beside the label in a horizontal flex row. */
  labelAction?: React.ReactNode;
  /** Optional className for the outer field wrapper. */
  className?: string;
  /** Optional className for the <label> element. */
  labelClassName?: string;
  /** Optional className for the label + labelAction header row. */
  labelWrapperClassName?: string;
  /** Optional className for the helper text element. */
  helperClassName?: string;
  /** Optional className for the error message element. */
  errorClassName?: string;
  /** Form control element or render function receiving { id, aria-describedby, aria-invalid }. */
  children:
    | FormFieldControlElement
    | ((fieldProps: FormFieldControlProps) => React.ReactNode);
}

export function FormField({
  label,
  id,
  visuallyHiddenLabel = false,
  helperText,
  error,
  required,
  labelAction,
  className,
  labelClassName,
  labelWrapperClassName,
  helperClassName,
  errorClassName,
  children,
}: FormFieldProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const helperId = `${controlId}-helper`;
  const errorId = `${controlId}-error`;

  const describedByIds: string[] = [];
  if (helperText) describedByIds.push(helperId);
  if (error) describedByIds.push(errorId);
  const ariaDescribedBy = describedByIds.length > 0 ? describedByIds.join(' ') : undefined;

  const fieldProps: FormFieldControlProps = {
    id: controlId,
    ...(ariaDescribedBy ? { 'aria-describedby': ariaDescribedBy } : {}),
    ...(error ? { 'aria-invalid': true } : {}),
    ...(required !== undefined ? { required } : {}),
  };

  let renderedControl: React.ReactNode;
  if (typeof children === 'function') {
    renderedControl = children(fieldProps);
  } else if (React.isValidElement(children)) {
    const existingDescribedBy = children.props['aria-describedby'];
    const mergedDescribedBy = [existingDescribedBy, ariaDescribedBy]
      .filter(Boolean)
      .join(' ') || undefined;

    renderedControl = React.cloneElement(children, {
      ...fieldProps,
      id: children.props.id ?? controlId,
      ...(mergedDescribedBy ? { 'aria-describedby': mergedDescribedBy } : {}),
      ...(error ? { 'aria-invalid': true } : children.props['aria-invalid'] !== undefined ? { 'aria-invalid': children.props['aria-invalid'] } : {}),
    });
  } else {
    renderedControl = children;
  }

  const labelElement = (
    <label
      htmlFor={controlId}
      className={cn(
        visuallyHiddenLabel
          ? 'sr-only'
          : 'text-xs font-semibold text-slate-200 block mb-1',
        labelClassName
      )}
    >
      {label}
    </label>
  );

  return (
    <div className={cn(className) || undefined}>
      {labelAction ? (
        <div className={cn('flex items-center justify-between', labelWrapperClassName)}>
          {labelElement}
          {labelAction}
        </div>
      ) : (
        labelElement
      )}

      {renderedControl}

      {helperText && (
        <p
          id={helperId}
          className={cn('text-[10px] text-white/40 mt-1 block', helperClassName)}
        >
          {helperText}
        </p>
      )}

      {error && (
        <p
          id={errorId}
          role="alert"
          className={cn('text-xs text-rose-300 mt-1', errorClassName)}
        >
          {error}
        </p>
      )}
    </div>
  );
}
