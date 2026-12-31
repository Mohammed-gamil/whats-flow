'use client';

import React, { useState, useEffect } from 'react';
import {
  Bookmark,
  Sparkles,
  Trash2,
  Save,
  Check,
  ArrowRight,
  Plus,
} from 'lucide-react';
import { SavedTemplate, MessageVariation } from '@/types/automation';
import {
  fetchServerTemplates,
  saveTemplateAsync,
  deleteTemplateAsync,
  findCompatibleTemplates,
  TemplateCompatibility,
} from '@/lib/template-store';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

interface SavedTemplatesSectionProps {
  csvHeaders: string[];
  onApplyTemplate: (template: SavedTemplate) => void;
  onStartNewTemplate?: () => void;
  currentVariations: MessageVariation[];
}

export function SavedTemplatesSection({
  csvHeaders,
  onApplyTemplate,
  onStartNewTemplate,
  currentVariations,
}: SavedTemplatesSectionProps) {
  const [templates, setTemplates] = useState<SavedTemplate[]>([]);
  const [compatibilities, setCompatibilities] = useState<TemplateCompatibility[]>([]);
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState('');
  const [newTemplateDesc, setNewTemplateDesc] = useState('');
  const [justAppliedId, setJustAppliedId] = useState<string | null>(null);
  const [pendingDeleteTemplateId, setPendingDeleteTemplateId] = useState<string | null>(null);

  const loadTemplates = async () => {
    const list = await fetchServerTemplates();
    setTemplates(list);
    const comps = findCompatibleTemplates(csvHeaders, list);
    setCompatibilities(comps);
  };

  useEffect(() => {
    loadTemplates();
  }, [csvHeaders]);

  const handleSaveCurrentBuilder = async () => {
    if (!newTemplateName.trim()) return;
    const nextList = await saveTemplateAsync(newTemplateName.trim(), currentVariations, newTemplateDesc.trim());
    setTemplates(nextList);
    setCompatibilities(findCompatibleTemplates(csvHeaders, nextList));
    setNewTemplateName('');
    setNewTemplateDesc('');
    setIsSaveModalOpen(false);
  };

  const handleDeleteTemplate = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setPendingDeleteTemplateId(id);
  };

  const handleConfirmDeleteTemplate = async () => {
    if (!pendingDeleteTemplateId) return;
    const nextList = await deleteTemplateAsync(pendingDeleteTemplateId);
    setTemplates(nextList);
    setCompatibilities(findCompatibleTemplates(csvHeaders, nextList));
    setPendingDeleteTemplateId(null);
  };

  const handleApply = (tpl: SavedTemplate) => {
    onApplyTemplate(tpl);
    setJustAppliedId(tpl.id);
    setTimeout(() => setJustAppliedId(null), 2000);
  };

  const compatibleCount = compatibilities.filter((c) => c.isCompatible).length;

  return (
    <div className="wa-card p-6 md:p-7 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--wa-border)] pb-4">
        <div className="flex items-center gap-3.5">
          <div className="w-8 h-8 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-ink)] flex items-center justify-center text-sm font-semibold text-[var(--wa-ink)] shrink-0">
            2
          </div>
          <div>
            <h2 className="text-[20px] font-normal text-[var(--wa-ink)] flex items-center gap-2.5 flex-wrap">
              <span>Saved templates</span>
              {csvHeaders.length > 0 && (
                <span
                  className={`px-3 py-0.5 rounded-full text-xs border font-medium ${
                    compatibleCount > 0
                      ? 'bg-[#E7FCE3] text-[#111B21] border-[#111B21]/30'
                      : 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink-muted)] border-[var(--wa-border-strong)]'
                  }`}
                >
                  {compatibleCount} compatible
                </span>
              )}
            </h2>
            <p className="text-xs text-[var(--wa-ink-muted)] mt-0.5">
              Save presets and automatically match templates to your CSV columns.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {onStartNewTemplate && (
            <button
              type="button"
              onClick={onStartNewTemplate}
              className="px-4 py-2 text-xs wa-pill-primary flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              title="Clear composer and start a fresh blank template"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New template</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsSaveModalOpen(true)}
            disabled={currentVariations.every((v) => !v.content.trim())}
            className="px-4 py-2 text-xs wa-pill-secondary disabled:opacity-40 flex items-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5 text-[#008069]" />
            <span>Save current as template</span>
          </button>
        </div>
      </div>

      {/* Compatible Templates List */}
      <div className="space-y-3">
        {csvHeaders.length > 0 && compatibleCount > 0 && (
          <div className="p-3.5 rounded-2xl wa-alert-mint flex items-center gap-2 text-xs font-medium">
            <Sparkles className="w-4 h-4 text-[#008069] shrink-0" />
            <span>
              {compatibleCount} saved template(s) match 100% of your uploaded CSV columns.
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {compatibilities.map(({ template, isCompatible, compatibilityPercentage }) => {
            const isJustApplied = justAppliedId === template.id;
            return (
              <div
                key={template.id}
                onClick={() => isCompatible && handleApply(template)}
                className={`group relative p-4 rounded-2xl border transition-colors cursor-pointer flex flex-col justify-between space-y-3 ${
                  isCompatible
                    ? 'bg-[var(--wa-panel)] border-[var(--wa-border-ink)] hover:bg-[var(--wa-panel-alt)]'
                    : 'bg-[var(--wa-panel-alt)] border-[var(--wa-border-strong)] opacity-80 hover:opacity-100'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-semibold text-[var(--wa-ink)] line-clamp-1">
                      {template.name}
                    </h3>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isCompatible ? (
                        <span className="px-2.5 py-0.5 rounded-full bg-[#E7FCE3] text-[#111B21] text-[10px] font-medium border border-[#111B21]/30">
                          100% Match
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 rounded-full bg-[var(--wa-panel)] text-[var(--wa-ink-muted)] text-[10px] border border-[var(--wa-border-strong)]">
                          {compatibilityPercentage}%
                        </span>
                      )}
                      <button
                        onClick={(e) => handleDeleteTemplate(template.id, e)}
                        className="p-1 rounded-full text-[var(--wa-ink-muted)] hover:text-[#991B1B] hover:bg-[#FEF2F2] transition-colors"
                        title="Delete template"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {template.description && (
                    <p className="text-xs text-[var(--wa-ink-muted)] mt-1 line-clamp-2">{template.description}</p>
                  )}

                  {/* Required variables tags */}
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {template.requiredVariables.map((v) => {
                      const isPresent = csvHeaders.some((h) => h.toLowerCase() === v.toLowerCase());
                      return (
                        <span
                          key={v}
                          className={`px-2 py-0.5 rounded-full text-[10px] font-mono border ${
                            isPresent
                              ? 'bg-[#E7FCE3] text-[#111B21] border-[#111B21]/25'
                              : 'wa-alert-error'
                          }`}
                        >
                          &#123;&#123;{v}&#125;&#125;
                        </span>
                      );
                    })}
                  </div>
                </div>

                <div className="pt-2.5 border-t border-[var(--wa-border)] flex items-center justify-between">
                  <span className="text-[11px] text-[var(--wa-ink-muted)]">
                    {template.variations.length} variation(s)
                  </span>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleApply(template);
                    }}
                    className={`px-3.5 py-1.5 text-xs rounded-full transition-colors flex items-center gap-1.5 cursor-pointer ${
                      isJustApplied || isCompatible
                        ? 'wa-pill-primary'
                        : 'wa-pill-secondary'
                    }`}
                  >
                    {isJustApplied ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Applied</span>
                      </>
                    ) : (
                      <>
                        <span>Use template</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Save Template Modal */}
      {isSaveModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="wa-card max-w-md w-full p-6 space-y-4">
            <h3 className="text-base font-semibold text-[var(--wa-ink)] flex items-center gap-2">
              <Bookmark className="w-5 h-5 text-[#008069]" />
              <span>Save message template</span>
            </h3>

            <p className="text-xs text-[var(--wa-ink-muted)]">
              Save your current {currentVariations.length} message variation(s) for quick reuse.
            </p>

            <div className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-[var(--wa-ink)] block mb-1">
                  Template name
                </label>
                <input
                  type="text"
                  value={newTemplateName}
                  onChange={(e) => setNewTemplateName(e.target.value)}
                  placeholder="e.g., Monthly Exam Results Broadcast"
                  className="w-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-xl p-2.5 text-xs text-[var(--wa-ink)] focus:outline-none focus:border-[#008069]"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-[var(--wa-ink)] block mb-1">
                  Description (optional)
                </label>
                <textarea
                  value={newTemplateDesc}
                  onChange={(e) => setNewTemplateDesc(e.target.value)}
                  placeholder="e.g., Requires name, result, and course columns"
                  rows={3}
                  className="w-full bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-xl p-2.5 text-xs text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:outline-none focus:border-[var(--quart-accent)]"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--wa-border)]">
              <button
                type="button"
                onClick={() => setIsSaveModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveCurrentBuilder}
                disabled={!newTemplateName.trim()}
                className="px-5 py-2 text-xs font-semibold rounded-full bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] disabled:opacity-40 transition-all cursor-pointer"
              >
                Save Template
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={pendingDeleteTemplateId !== null}
        title="Delete template?"
        description="This permanently removes the saved message template from your library."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={() => void handleConfirmDeleteTemplate()}
        onCancel={() => setPendingDeleteTemplateId(null)}
      />
    </div>
  );
}
