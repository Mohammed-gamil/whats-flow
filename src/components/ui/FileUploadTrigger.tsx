'use client';

import React, { useRef, useState } from 'react';
import { cn } from '@/lib/utils';

export interface FileUploadTriggerProps {
  /** Compact inline button or full drag-and-drop upload zone. */
  variant?: 'compact' | 'dropzone';
  /** Accepted file extensions / MIME types passed to the native file input. */
  accept?: string;
  /** Disables triggering and drag-and-drop file selection. */
  disabled?: boolean;
  /** Called with the selected File from either the file picker or drag-and-drop. */
  onFileSelect: (file: File) => void;
  /** Optional explicit accessible name for the trigger button. */
  ariaLabel?: string;
  /** Optional aria-invalid attribute forwarded to the underlying file input. */
  ariaInvalid?: boolean | 'true' | 'false';
  /** Optional aria-describedby attribute forwarded to the file input and trigger button. */
  ariaDescribedBy?: string;
  /** Optional id for the underlying file input. */
  id?: string;
  /** Content rendered inside the trigger button. */
  children: React.ReactNode;
  /** Additional classes for the outer container (dropzone) or trigger button (compact). */
  className?: string;
  /** Additional classes for the inner trigger button in dropzone mode. */
  triggerClassName?: string;
}

export function FileUploadTrigger({
  variant = 'compact',
  accept,
  disabled = false,
  onFileSelect,
  ariaLabel,
  ariaInvalid,
  ariaDescribedBy,
  id,
  children,
  className,
  triggerClassName,
}: FileUploadTriggerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleTriggerClick = () => {
    if (disabled) return;
    inputRef.current?.click();
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onFileSelect(file);
    }
    // Reset input value so selecting the same file again still triggers onChange
    e.target.value = '';
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!disabled) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (disabled) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onFileSelect(file);
    }
  };

  if (variant === 'dropzone') {
    return (
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          'relative border-2 border-dashed rounded-xl transition-all',
          isDragging
            ? 'border-[#f05a28] bg-[#f05a28]/10 scale-[1.005]'
            : 'border-white/10 hover:border-[#f05a28]/50 bg-[#081419]/70 hover:bg-[#081419]',
          disabled && 'opacity-60 pointer-events-none',
          className
        )}
      >
        <input
          ref={inputRef}
          id={id}
          type="file"
          accept={accept}
          disabled={disabled}
          tabIndex={-1}
          aria-hidden="true"
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          className="sr-only"
          onChange={handleInputChange}
        />
        <button
          type="button"
          disabled={disabled}
          onClick={handleTriggerClick}
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
          className={cn(
            'group w-full rounded-[inherit] p-8 text-center cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f05a28] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a191e] disabled:cursor-not-allowed',
            triggerClassName
          )}
        >
          {children}
        </button>
      </div>
    );
  }

  return (
    <span className="inline-flex">
      <input
        ref={inputRef}
        id={id}
        type="file"
        accept={accept}
        disabled={disabled}
        tabIndex={-1}
        aria-hidden="true"
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        className="sr-only"
        onChange={handleInputChange}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={handleTriggerClick}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        className={cn(
          'px-3 py-1 bg-white/10 hover:bg-white/20 text-white text-[11px] rounded-lg cursor-pointer inline-flex items-center gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f05a28] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a191e] disabled:opacity-50 disabled:cursor-not-allowed',
          className
        )}
      >
        {children}
      </button>
    </span>
  );
}
