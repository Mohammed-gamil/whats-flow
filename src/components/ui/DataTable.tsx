'use client';

import React from 'react';
import { cn } from '@/lib/utils';

export interface DataTableColumn<T> {
  key: string;
  header: React.ReactNode;
  headerClassName?: string;
  cellClassName?: string;
  isRowHeader?: boolean;
  render: (row: T, index: number) => React.ReactNode;
}

export interface DataTableProps<T> {
  caption: string;
  captionVisible?: boolean;
  captionClassName?: string;
  columns: DataTableColumn<T>[];
  data: T[];
  getRowKey: (row: T, index: number) => string | number;
  getRowClassName?: (row: T, index: number) => string;
  className?: string;
  theadClassName?: string;
  tbodyClassName?: string;
}

export function DataTable<T>({
  caption,
  captionVisible = false,
  captionClassName,
  columns,
  data,
  getRowKey,
  getRowClassName,
  className,
  theadClassName,
  tbodyClassName,
}: DataTableProps<T>) {
  return (
    <table className={cn('w-full text-left text-xs font-mono', className)}>
      <caption
        className={cn(
          captionVisible
            ? 'text-left text-xs text-white/60 font-medium px-3 py-2 border-b border-white/10'
            : 'sr-only',
          captionClassName
        )}
      >
        {caption}
      </caption>
      <thead className={theadClassName}>
        <tr>
          {columns.map((col) => (
            <th key={col.key} scope="col" className={col.headerClassName}>
              {col.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className={tbodyClassName}>
        {data.map((row, idx) => (
          <tr key={getRowKey(row, idx)} className={getRowClassName?.(row, idx)}>
            {columns.map((col) =>
              col.isRowHeader ? (
                <th
                  key={col.key}
                  scope="row"
                  className={cn('font-normal text-left', col.cellClassName)}
                >
                  {col.render(row, idx)}
                </th>
              ) : (
                <td key={col.key} className={col.cellClassName}>
                  {col.render(row, idx)}
                </td>
              )
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
