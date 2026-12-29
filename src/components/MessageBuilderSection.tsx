'use client';

import React, { useState, useRef } from 'react';
import {
  MessageSquare,
  Plus,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  Hash,
  Layers,
  Info,
  ImagePlus,
  X,
  Shuffle,
  Sparkles,
  ArrowUp,
  ArrowDown,
  Clock,
  Mic,
  FileText,
  Lock,
} from 'lucide-react';
import { openLicenseUpgradeCheckout } from '@/components/TrialFeatureLock';
import {
  MessageVariation,
  VariationCondition,
  VariationConditionOperator,
  VariationStep,
  VariationStepType,
  CsvParseResult,
  CsvRow,
} from '@/types/automation';
import {
  validateVariablesAgainstHeaders,
  renderMessageTemplate,
  getVariationConditions,
  getEditableVariationConditions,
  formatVariationConditionsSummary,
  getUniqueColumnValues,
  rowMatchesVariationConditions,
} from '@/lib/template-engine';
import { detectTextDirection } from '@/lib/bidi';

const SPINTAX_BLOCK_REGEX = /\{([^{}\r\n]+\|[^{}\r\n]+)\}/g;

const SPINTAX_PRESETS = [
  { label: 'Greeting', snippet: '{Hello|Hi|Hey}' },
  { label: 'Follow-up', snippet: '{quick question|brief update|checking in}' },
  { label: 'CTA', snippet: '{let me know|happy to chat|reply if interested}' },
];

function extractSpintaxBlocks(text: string): string[][] {
  if (!text) return [];
  const blocks: string[][] = [];
  const regex = new RegExp(SPINTAX_BLOCK_REGEX.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const options = m[1].split('|').map((s) => s.trim()).filter(Boolean);
    if (options.length > 1) blocks.push(options);
  }
  return blocks;
}

function resolveSpintaxWithSeed(text: string, seed: number): string {
  if (!text) return '';
  let blockIdx = 0;
  return text.replace(new RegExp(SPINTAX_BLOCK_REGEX.source, 'g'), (_full, inner) => {
    const options = String(inner).split('|').map((s) => s.trim());
    if (options.length === 0) return '';
    const pick = options[(seed + blockIdx) % options.length];
    blockIdx += 1;
    return pick;
  });
}

function renderPreviewWithSpintax(template: string, row: CsvRow, spinSeed: number): string {
  // Temporarily protect {a|b} spintax blocks before variable interpolation, then resolve spintax
  const placeholders: string[] = [];
  const protectedTpl = template.replace(new RegExp(SPINTAX_BLOCK_REGEX.source, 'g'), (match) => {
    const token = `__SPINTAX_${placeholders.length}__`;
    placeholders.push(match);
    return token;
  });
  let interpolated = renderMessageTemplate(protectedTpl, row);
  placeholders.forEach((raw, idx) => {
    interpolated = interpolated.replace(`__SPINTAX_${idx}__`, raw);
  });
  return resolveSpintaxWithSeed(interpolated, spinSeed);
}

interface MessageBuilderSectionProps {
  parseResult: CsvParseResult | null;
  variations: MessageVariation[];
  onUpdateVariations: (updated: MessageVariation[]) => void;
  insertedVariableSignal?: { varName: string; timestamp: number } | null;
  hideInlinePreview?: boolean;
  onActiveVariationChange?: (index: number) => void;
  onDirectionModeChange?: (dir: 'auto' | 'rtl' | 'ltr') => void;
  maxVariations?: number | null;
  maxFollowUpSteps?: number | null;
}

export function MessageBuilderSection({
  parseResult,
  variations,
  onUpdateVariations,
  insertedVariableSignal,
  hideInlinePreview = false,
  onActiveVariationChange,
  onDirectionModeChange,
  maxVariations = null,
  maxFollowUpSteps = null,
}: MessageBuilderSectionProps) {
  const [activeVariationIndex, setActiveVariationIndex] = useState(0);
  const [previewRowIndex, setPreviewRowIndex] = useState(0);
  const [spinSeed, setSpinSeed] = useState(0);
  const [selectedText, setSelectedText] = useState('');
  const [stepSelectedText, setStepSelectedText] = useState<Record<string, string>>({});
  const [showRuleEditor, setShowRuleEditor] = useState(false);
  const [dirMode, setDirMode] = useState<'auto' | 'rtl' | 'ltr'>('auto');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const variationNameInputRef = useRef<HTMLInputElement>(null);
  const stepTextareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});

  const selectVariationIndex = (idx: number) => {
    setActiveVariationIndex(idx);
    setSelectedText('');
    onActiveVariationChange?.(idx);
  };

  const handleSetDirMode = (mode: 'auto' | 'rtl' | 'ltr') => {
    setDirMode(mode);
    onDirectionModeChange?.(mode);
  };

  const csvHeaders = parseResult?.headers || [];
  const rows = parseResult?.rows || [];
  const currentVariation = variations[activeVariationIndex] || variations[0];

  const rawValidation = validateVariablesAgainstHeaders(variations, csvHeaders);
  // Ignore spintax blocks like {Hello|Hi|Hey} if matched by single-brace variable regex
  const filteredMissing = rawValidation.missingVariables.filter((v) => !v.includes('|'));
  const validation = {
    ...rawValidation,
    missingVariables: filteredMissing,
    isValid: filteredMissing.length === 0,
  };

  const spintaxBlocks = extractSpintaxBlocks(currentVariation?.content || '');
  const spintaxVariantCount = spintaxBlocks.reduce((acc, opts) => acc * opts.length, 1);

  const handleVariationTitleChange = (title: string) => {
    const updated = [...variations];
    if (updated[activeVariationIndex]) {
      updated[activeVariationIndex] = {
        ...updated[activeVariationIndex],
        title,
      };
      onUpdateVariations(updated);
    }
  };

  const handleVariationTitleBlur = () => {
    const current = variations[activeVariationIndex];
    if (current && !current.title.trim()) {
      handleVariationTitleChange(`Variation ${activeVariationIndex + 1}`);
    }
  };

  const handleTextareaChange = (val: string) => {
    const updated = [...variations];
    if (updated[activeVariationIndex]) {
      updated[activeVariationIndex] = {
        ...updated[activeVariationIndex],
        content: val,
      };
      onUpdateVariations(updated);
    }
  };

  const variationsLocked =
    typeof maxVariations === 'number' && maxVariations > 0 && variations.length >= maxVariations;

  const handleAddVariation = () => {
    if (variationsLocked) {
      void openLicenseUpgradeCheckout(true);
      return;
    }
    const nextNum = variations.length + 1;
    const newVar: MessageVariation = {
      id: `var_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
      title: `Variation ${nextNum}`,
      content: `Hello {{name}}, hope you are doing well!`,
    };
    const updated = [...variations, newVar];
    onUpdateVariations(updated);
    selectVariationIndex(updated.length - 1);
  };

  const handleDeleteVariation = (index: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (variations.length <= 1) return;
    const updated = variations.filter((_, i) => i !== index);
    onUpdateVariations(updated);
    if (activeVariationIndex >= updated.length) {
      selectVariationIndex(updated.length - 1);
    }
  };

  const insertSnippetAtCursor = (snippet: string) => {
    const textarea = textareaRef.current;
    const currentText = currentVariation?.content || '';
    if (!textarea) {
      handleTextareaChange(currentText ? `${currentText} ${snippet}` : snippet);
      return;
    }

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const newText = currentText.substring(0, start) + snippet + currentText.substring(end);

    handleTextareaChange(newText);

    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(start + snippet.length, start + snippet.length);
    }, 50);
  };

  const insertVariableAtCursor = (varName: string) => {
    insertSnippetAtCursor(`{{${varName}}}`);
  };

  const syncSelection = () => {
    const textarea = textareaRef.current;
    if (!textarea) {
      setSelectedText('');
      return;
    }
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? 0;
    if (end > start) {
      setSelectedText((currentVariation?.content || '').slice(start, end));
    } else {
      setSelectedText('');
    }
  };

  const wrapSelectionInSpintax = () => {
    const textarea = textareaRef.current;
    const currentText = currentVariation?.content || '';
    if (!textarea) {
      insertSnippetAtCursor('{Option 1|Option 2}');
      return;
    }

    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? 0;
    const rawSelected = currentText.slice(start, end);
    const core = rawSelected.trim();

    if (end > start && core.length > 0) {
      const leading = rawSelected.match(/^\s*/)?.[0] || '';
      const trailing = rawSelected.match(/\s*$/)?.[0] || '';
      const wrapped = `${leading}{${core}|}${trailing}`;
      const newText = currentText.slice(0, start) + wrapped + currentText.slice(end);
      const caretPos = start + leading.length + 1 + core.length + 1;

      handleTextareaChange(newText);
      setSelectedText('');

      setTimeout(() => {
        textarea.focus();
        textarea.setSelectionRange(caretPos, caretPos);
      }, 20);
      return;
    }

    insertSnippetAtCursor('{Option 1|Option 2}');
  };

  const handleImageUrlChange = (url: string) => {
    const updated = [...variations];
    if (updated[activeVariationIndex]) {
      updated[activeVariationIndex] = {
        ...updated[activeVariationIndex],
        imageUrl: url || undefined,
      };
      onUpdateVariations(updated);
    }
  };

  const clearImageUrl = () => {
    handleImageUrlChange('');
  };

  const currentSteps: VariationStep[] = Array.isArray(currentVariation?.steps)
    ? currentVariation.steps
    : [];

  const updateCurrentSteps = (nextSteps: VariationStep[]) => {
    const updated = [...variations];
    if (updated[activeVariationIndex]) {
      updated[activeVariationIndex] = {
        ...updated[activeVariationIndex],
        steps: nextSteps,
      };
      onUpdateVariations(updated);
    }
  };

  const followUpsLocked =
    typeof maxFollowUpSteps === 'number' && maxFollowUpSteps >= 0 && currentSteps.length >= maxFollowUpSteps;

  const handleAddStep = () => {
    if (followUpsLocked) {
      void openLicenseUpgradeCheckout(true);
      return;
    }
    const nextStep: VariationStep = {
      id: `step_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      content: '',
      delayBeforeSeconds: 3,
    };
    updateCurrentSteps([...currentSteps, nextStep]);
  };

  const handleUpdateStep = (stepIdx: number, patch: Partial<VariationStep>) => {
    const next = currentSteps.map((s, i) => (i === stepIdx ? { ...s, ...patch } : s));
    updateCurrentSteps(next);
  };

  const handleDeleteStep = (stepIdx: number) => {
    updateCurrentSteps(currentSteps.filter((_, i) => i !== stepIdx));
  };

  const handleMoveStep = (stepIdx: number, delta: -1 | 1) => {
    const targetIdx = stepIdx + delta;
    if (targetIdx < 0 || targetIdx >= currentSteps.length) return;
    const next = [...currentSteps];
    const [moved] = next.splice(stepIdx, 1);
    next.splice(targetIdx, 0, moved);
    updateCurrentSteps(next);
  };

  const insertSnippetIntoStep = (stepIdx: number, stepId: string, snippet: string) => {
    const step = currentSteps[stepIdx];
    if (!step) return;
    const el = stepTextareaRefs.current[stepId];
    const currentText = step.content || '';
    if (el) {
      const start = el.selectionStart ?? currentText.length;
      const end = el.selectionEnd ?? currentText.length;
      const newText = currentText.slice(0, start) + snippet + currentText.slice(end);
      const nextCaret = start + snippet.length;
      handleUpdateStep(stepIdx, { content: newText });
      setTimeout(() => {
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      }, 20);
      return;
    }
    handleUpdateStep(stepIdx, { content: currentText + snippet });
  };

  const wrapStepSelectionInSpintax = (stepIdx: number, stepId: string) => {
    const step = currentSteps[stepIdx];
    if (!step) return;
    const el = stepTextareaRefs.current[stepId];
    const currentText = step.content || '';
    if (!el) {
      insertSnippetIntoStep(stepIdx, stepId, '{Option 1|Option 2}');
      return;
    }
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const rawSelected = currentText.slice(start, end);
    const core = rawSelected.trim();
    if (end > start && core.length > 0) {
      const leading = rawSelected.match(/^\s*/)?.[0] || '';
      const trailing = rawSelected.match(/\s*$/)?.[0] || '';
      const wrapped = `${leading}{${core}|}${trailing}`;
      const newText = currentText.slice(0, start) + wrapped + currentText.slice(end);
      const caretPos = start + leading.length + 1 + core.length + 1;
      handleUpdateStep(stepIdx, { content: newText });
      setStepSelectedText((prev) => ({ ...prev, [stepId]: '' }));
      setTimeout(() => {
        el.focus();
        el.setSelectionRange(caretPos, caretPos);
      }, 20);
      return;
    }
    insertSnippetIntoStep(stepIdx, stepId, '{Option 1|Option 2}');
  };

  React.useEffect(() => {
    if (insertedVariableSignal?.varName) {
      insertVariableAtCursor(insertedVariableSignal.varName);
    }
  }, [insertedVariableSignal]);

  const currentConditions = getEditableVariationConditions(currentVariation);
  const activeConditions = getVariationConditions(currentVariation);
  const conditionMatchMode = currentVariation?.conditionMatch === 'any' ? 'any' : 'all';

  const updateCurrentConditions = (
    nextConditions: VariationCondition[],
    nextMatch?: 'all' | 'any'
  ) => {
    const updated = [...variations];
    const target = updated[activeVariationIndex];
    if (!target) return;
    updated[activeVariationIndex] = {
      ...target,
      condition: undefined, // Migrate legacy singular field to conditions[]
      conditions: nextConditions.length > 0 ? nextConditions : undefined,
      conditionMatch: nextMatch ?? (target.conditionMatch === 'any' ? 'any' : 'all'),
    };
    onUpdateVariations(updated);
  };

  const handleToggleRuleEditor = () => {
    if (!showRuleEditor && currentConditions.length === 0) {
      updateCurrentConditions([
        {
          column: csvHeaders[0] || '',
          operator: 'is',
          value: '',
        },
      ]);
      setShowRuleEditor(true);
      return;
    }
    setShowRuleEditor((v) => !v);
  };

  const matchingRowsForInline = React.useMemo(() => {
    if (activeConditions.length === 0) return rows;
    return rows.filter((r) => rowMatchesVariationConditions(r, currentVariation));
  }, [rows, currentVariation, activeConditions.length]);

  const currentPreviewRow: CsvRow | null =
    matchingRowsForInline.length > 0
      ? matchingRowsForInline[Math.min(previewRowIndex, matchingRowsForInline.length - 1)]
      : null;
  const renderedPreviewText = currentPreviewRow
    ? renderPreviewWithSpintax(currentVariation?.content || '', currentPreviewRow, spinSeed)
    : resolveSpintaxWithSeed(currentVariation?.content || '', spinSeed) ||
      'Upload CSV data to view live recipient preview.';
  const resolvedComposerDir: 'rtl' | 'ltr' =
    dirMode === 'auto' ? detectTextDirection(currentVariation?.content || '') : dirMode;

  return (
    <div className="wa-card p-5 md:p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--wa-border)] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="quart-step-badge">02</span>
            <span className="quart-eyebrow">MESSAGE &amp; SPINTAX COMPOSER</span>
            <span className="px-2.5 py-0.5 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] text-[11px] font-mono text-[var(--wa-ink)] tabular-nums">
              {variations.length} variation(s)
            </span>
          </div>
          <p className="text-xs text-[var(--wa-ink-muted)]">
            Full RTL &amp; BiDi support with dynamic &#123;&#123;variables&#125;&#125; and &#123;Spintax|options&#125;.
          </p>
        </div>

        <button
          type="button"
          onClick={handleAddVariation}
          className={`px-4 py-1.5 text-xs wa-pill-secondary flex items-center gap-1.5 cursor-pointer self-start sm:self-auto ${
            variationsLocked ? 'opacity-80' : ''
          }`}
          title={variationsLocked ? `Free Trial limit: ${maxVariations} variation. Upgrade to unlock A/B variations.` : 'Add message variation'}
        >
          {variationsLocked ? <Lock className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          <span>{variationsLocked ? 'Add variation (Locked — Upgrade)' : 'Add variation'}</span>
        </button>
      </div>

      {/* Variable Validation Warning / Success Alert */}
      {csvHeaders.length > 0 && (
        <div className="min-h-[44px] flex items-center">
          {!validation.isValid ? (
            <div className="w-full p-4 rounded-2xl wa-alert-warn space-y-1">
              <div className="flex items-center gap-2 font-semibold text-xs">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Unmapped dynamic variables detected:</span>
              </div>
              <p className="text-xs pl-6">
                Missing from CSV headers:{' '}
                {validation.missingVariables.map((v) => (
                  <span key={v} className="font-mono bg-white/60 dark:bg-black/30 px-1.5 py-0.5 rounded font-semibold mx-1">
                    &#123;&#123;{v}&#125;&#125;
                  </span>
                ))}
              </p>
            </div>
          ) : validation.usedVariables.length > 0 ? (
            <div className="w-full p-3.5 rounded-2xl wa-alert-mint flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="w-4 h-4 text-[#008069] dark:text-[#25D366] shrink-0" />
                <span>
                  All dynamic variables match CSV headers ({validation.validVariables.length} mapped tags).
                </span>
              </div>
            </div>
          ) : (
            <div className="w-full p-3.5 rounded-2xl wa-card-soft text-[var(--wa-ink-muted)] flex items-center gap-2 text-xs">
              <Info className="w-4 h-4 shrink-0" />
              <span>Use double curly braces like &#123;&#123;name&#125;&#125; to personalize each message.</span>
            </div>
          )}
        </div>
      )}

      {/* Variation Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-2 border-b border-[var(--wa-border)] scrollbar-thin">
        {variations.map((varObj, idx) => {
          const isActive = idx === activeVariationIndex;
          return (
            <div
              key={varObj.id}
              onClick={() => selectVariationIndex(idx)}
              onDoubleClick={() => {
                selectVariationIndex(idx);
                setTimeout(() => variationNameInputRef.current?.select(), 30);
              }}
              title="Click to edit, double-click to rename"
              className={`px-3.5 py-1.5 rounded-full text-xs font-medium cursor-pointer border transition-all flex items-center gap-2 whitespace-nowrap ${
                isActive
                  ? 'bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] border-[var(--quart-cta-bg)] font-semibold'
                  : 'bg-[var(--wa-panel)] text-[var(--wa-ink-muted)] border-[var(--wa-border-strong)] hover:text-[var(--wa-ink)] hover:border-[var(--wa-border-ink)]'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>{varObj.title}</span>
              {getVariationConditions(varObj).length > 0 && (
                <span
                  className="w-1.5 h-1.5 rounded-full bg-[#1D63FF] shrink-0"
                  title={`Only when ${formatVariationConditionsSummary(varObj)}`}
                />
              )}
              {variations.length > 1 && (
                <button
                  onClick={(e) => handleDeleteVariation(idx, e)}
                  className="p-0.5 rounded-full hover:bg-black/10 transition-colors cursor-pointer"
                  title="Remove variation"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Editor & Live Preview Grid */}
      <div className={`grid grid-cols-1 ${hideInlinePreview ? '' : 'lg:grid-cols-2'} gap-6`}>
        {/* Left Column: Textarea & Variable Inserter */}
        <div className="space-y-3">
          {/* Editable Variation Name (used in Campaign X-Ray A/B Winner stats) */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 p-2.5 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border)]">
            <label
              htmlFor="variation-name-input"
              className="text-[11px] font-mono uppercase tracking-wider font-semibold text-[var(--wa-ink-muted)] shrink-0"
            >
              Variation Name
            </label>
            <input
              id="variation-name-input"
              ref={variationNameInputRef}
              type="text"
              dir="auto"
              value={currentVariation?.title || ''}
              onChange={(e) => handleVariationTitleChange(e.target.value)}
              onBlur={handleVariationTitleBlur}
              placeholder="e.g. Direct Price Offer, Short Curiosity Hook, Gulf Formal"
              className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-xs font-semibold text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] placeholder:font-normal focus:border-[var(--quart-accent)] bidi-plaintext"
            />
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <label className="text-xs font-semibold text-[var(--wa-ink)]">
              Message content ({currentVariation?.title || `Variation ${activeVariationIndex + 1}`})
            </label>
            <div className="flex items-center gap-2 flex-wrap">
              {selectedText.trim().length > 0 && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={wrapSelectionInSpintax}
                  className="px-2.5 py-0.5 rounded-full bg-[#1D63FF] text-white border border-[#1D63FF] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-transform active:scale-95 bidi-isolate"
                  title="Wrap selected text in Spintax so you can add alternatives"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>
                    Wrap in Spintax &#123;
                    {selectedText.trim().length > 18
                      ? `${selectedText.trim().slice(0, 18)}…`
                      : selectedText.trim()}
                    |&#125;
                  </span>
                </button>
              )}
              <div
                className="inline-flex items-center rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] p-0.5 text-[10px] font-mono"
                title="Text direction"
              >
                {(['auto', 'rtl', 'ltr'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => handleSetDirMode(m)}
                    className={`px-2 py-0.5 rounded-full uppercase cursor-pointer transition-colors ${
                      dirMode === m
                        ? 'bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] font-semibold'
                        : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)] hover:bg-[var(--wa-hover)]'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <span className="text-[11px] text-[var(--wa-ink-muted)] font-mono tabular-nums">
                {currentVariation?.content.length || 0} chars
              </span>
              <button
                type="button"
                onClick={handleToggleRuleEditor}
                className={`px-2 py-0.5 rounded-full text-[10px] font-mono border cursor-pointer transition-colors whitespace-nowrap ${
                  activeConditions.length > 0
                    ? 'bg-[#1D63FF]/10 text-[#1D63FF] border-[#1D63FF]/40 font-semibold'
                    : 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink-muted)] border-[var(--wa-border-strong)] hover:text-[var(--wa-ink)]'
                }`}
                title="Optional: only send this variation when column rule(s) match"
              >
                {activeConditions.length === 1
                  ? `If ${formatVariationConditionsSummary(currentVariation)}`
                  : activeConditions.length > 1
                  ? `${activeConditions.length} rules (${conditionMatchMode.toUpperCase()})`
                  : '+ Rule'}
              </button>
            </div>
          </div>

          {(showRuleEditor || activeConditions.length > 0) && (
            <div className="px-3 py-2.5 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] text-[11px] text-[var(--wa-ink-muted)] space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-[var(--wa-ink)] whitespace-nowrap">
                    Only send if
                  </span>
                  {currentConditions.length > 1 && (
                    <div className="inline-flex items-center rounded-full bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] p-0.5 text-[10px] font-mono">
                      {(['all', 'any'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => updateCurrentConditions(currentConditions, mode)}
                          className={`px-2 py-0.5 rounded-full uppercase cursor-pointer transition-colors ${
                            conditionMatchMode === mode
                              ? 'bg-[#1D63FF] text-white font-semibold'
                              : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
                          }`}
                        >
                          {mode === 'all' ? 'ALL (AND)' : 'ANY (OR)'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {activeConditions.length > 0 && rows.length > 0 && (
                  <span
                    className={`text-[10px] font-mono tabular-nums px-2 py-0.5 rounded-full border ${
                      matchingRowsForInline.length > 0
                        ? 'bg-[#1D63FF]/10 text-[#1D63FF] border-[#1D63FF]/30'
                        : 'wa-alert-warn'
                    }`}
                  >
                    {matchingRowsForInline.length} / {rows.length} match
                  </span>
                )}
              </div>

              <div className="space-y-1.5">
                {(currentConditions.length > 0
                  ? currentConditions
                  : [{ column: csvHeaders[0] || '', operator: 'is' as VariationConditionOperator, value: '' }]
                ).map((cond, condIdx) => {
                  const uniqueValues = getUniqueColumnValues(rows, cond.column || '');
                  const op: VariationConditionOperator =
                    cond.operator === 'is_not' ? 'is_not' : 'is';
                  const hasSavedValueNotInList =
                    Boolean(cond.value?.trim()) &&
                    uniqueValues.length > 0 &&
                    !uniqueValues.some(
                      (v) => v.trim().toLowerCase() === cond.value.trim().toLowerCase()
                    );

                  const updateRow = (patch: Partial<VariationCondition>) => {
                    const base =
                      currentConditions.length > 0
                        ? [...currentConditions]
                        : [{ column: csvHeaders[0] || '', operator: 'is' as VariationConditionOperator, value: '' }];
                    base[condIdx] = { ...base[condIdx], ...patch };
                    updateCurrentConditions(base);
                  };

                  return (
                    <div key={condIdx} className="flex items-center gap-1.5 flex-wrap">
                      {condIdx > 0 && (
                        <span className="text-[10px] font-mono uppercase text-[var(--wa-ink-muted)] w-8 shrink-0">
                          {conditionMatchMode === 'any' ? 'OR' : 'AND'}
                        </span>
                      )}

                      {csvHeaders.length > 0 ? (
                        <select
                          value={cond.column || ''}
                          onChange={(e) => {
                            const nextCol = e.target.value;
                            const nextVals = getUniqueColumnValues(rows, nextCol);
                            const keepValue =
                              cond.value &&
                              nextVals.some(
                                (v) => v.trim().toLowerCase() === cond.value.trim().toLowerCase()
                              );
                            updateRow({ column: nextCol, value: keepValue ? cond.value : '' });
                          }}
                          className="bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-lg px-2 py-1 text-[11px] text-[var(--wa-ink)] font-mono max-w-[160px]"
                        >
                          <option value="">Column…</option>
                          {csvHeaders.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={cond.column || ''}
                          onChange={(e) => updateRow({ column: e.target.value })}
                          placeholder="column (e.g. entity)"
                          className="w-32 bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-lg px-2 py-1 text-[11px] text-[var(--wa-ink)] font-mono"
                        />
                      )}

                      <select
                        value={op}
                        onChange={(e) =>
                          updateRow({ operator: e.target.value as VariationConditionOperator })
                        }
                        className="bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-lg px-2 py-1 text-[11px] text-[var(--wa-ink)] font-medium"
                      >
                        <option value="is">is</option>
                        <option value="is_not">is not</option>
                      </select>

                      {uniqueValues.length > 0 ? (
                        <select
                          dir="auto"
                          value={cond.value || ''}
                          onChange={(e) => updateRow({ value: e.target.value })}
                          className="flex-1 min-w-[120px] bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-lg px-2 py-1 text-[11px] text-[var(--wa-ink)]"
                        >
                          <option value="">Select value…</option>
                          {hasSavedValueNotInList && (
                            <option value={cond.value}>{cond.value}</option>
                          )}
                          {uniqueValues.map((val) => (
                            <option key={val} value={val}>
                              {val}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          dir="auto"
                          value={cond.value || ''}
                          onChange={(e) => updateRow({ value: e.target.value })}
                          placeholder={
                            cond.column
                              ? 'value (load sheet for dropdown)'
                              : 'value (e.g. teacher)'
                          }
                          className="flex-1 min-w-[120px] bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-lg px-2 py-1 text-[11px] text-[var(--wa-ink)]"
                        />
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          const next = currentConditions.filter((_, i) => i !== condIdx);
                          updateCurrentConditions(next);
                          if (next.length === 0) setShowRuleEditor(false);
                        }}
                        className="p-1 rounded-full hover:bg-[var(--wa-hover)] text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)] cursor-pointer shrink-0"
                        title="Remove condition"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() =>
                    updateCurrentConditions([
                      ...currentConditions,
                      { column: csvHeaders[0] || '', operator: 'is', value: '' },
                    ])
                  }
                  className="inline-flex items-center gap-1 text-[10px] font-mono font-medium text-[#1D63FF] hover:underline cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add condition</span>
                </button>

                {currentConditions.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      updateCurrentConditions([]);
                      setShowRuleEditor(false);
                    }}
                    className="text-[10px] font-mono text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)] cursor-pointer"
                  >
                    Clear all
                  </button>
                )}
              </div>
            </div>
          )}

          <textarea
            ref={textareaRef}
            dir={resolvedComposerDir}
            value={currentVariation?.content || ''}
            onChange={(e) => handleTextareaChange(e.target.value)}
            onSelect={syncSelection}
            onKeyUp={syncSelection}
            onMouseUp={syncSelection}
            onBlur={() => setSelectedText('')}
            rows={6}
            placeholder="Type your WhatsApp message here... Use {{name}}, {{Agency Name}}, and {Hello|Hi} Spintax."
            className={`w-full bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-xl p-4 text-[13px] font-sans text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:border-[var(--quart-accent)] leading-[1.65] resize-y bidi-plaintext ${
              resolvedComposerDir === 'rtl' ? 'text-right' : 'text-left'
            }`}
          />

          {/* Quick Insert Variable Pills */}
          {csvHeaders.length > 0 ? (
            <div className="space-y-1.5 pt-1">
              <span className="text-xs text-[var(--wa-ink-muted)] font-medium flex items-center gap-1">
                <Hash className="w-3 h-3 text-[#008069]" />
                Insert variable:
              </span>
              <div className="flex flex-wrap gap-1.5">
                {csvHeaders.map((header) => (
                  <button
                    key={header}
                    type="button"
                    onClick={() => insertVariableAtCursor(header)}
                    className="px-2.5 py-1 rounded-full bg-[#E7FFDB] hover:opacity-90 border border-[#B7E4B0] text-[#143322] dark:bg-[#133629] dark:text-[#7CE8A6] dark:border-[#1F5B44] text-xs font-mono transition-transform hover:-translate-y-0.5 active:scale-95 cursor-pointer bidi-isolate"
                  >
                    + &#123;&#123;{header}&#125;&#125;
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="p-3 rounded-xl wa-card-soft text-xs text-[var(--wa-ink-muted)] flex items-center gap-2">
              <Info className="w-4 h-4 shrink-0" />
              <span>Upload a CSV file in Step 1 to auto-detect variable tags like &#123;&#123;name&#125;&#125;.</span>
            </div>
          )}

          {/* Quick Insert Spintax Anti-Ban Helper */}
          <div className="space-y-1.5 pt-2 border-t border-[var(--wa-border)]">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs text-[var(--wa-ink-muted)] font-medium flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#008069]" />
                <span>Spintax helper (randomizes wording per recipient):</span>
              </span>
              {spintaxBlocks.length > 0 && (
                <span className="px-2.5 py-0.5 rounded-full wa-alert-mint text-[10px] font-semibold">
                  {spintaxBlocks.length} block(s) • {spintaxVariantCount} variants
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {SPINTAX_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => insertSnippetAtCursor(preset.snippet)}
                  className="px-3 py-1 rounded-full wa-pill-secondary text-xs font-mono cursor-pointer"
                  title={`Insert ${preset.snippet}`}
                >
                  + {preset.snippet}
                </button>
              ))}
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={wrapSelectionInSpintax}
                className={`px-3 py-1 rounded-full text-xs font-mono cursor-pointer transition-colors ${
                  selectedText.trim().length > 0
                    ? 'bg-[#25D366] text-[#111B21] border border-[#111B21] font-semibold'
                    : 'wa-pill-secondary'
                }`}
                title={
                  selectedText.trim().length > 0
                    ? 'Wrap selected text in Spintax and place cursor after |'
                    : 'Insert {Option 1|Option 2} or select text first to wrap it'
                }
              >
                {selectedText.trim().length > 0
                  ? `+ {${
                      selectedText.trim().length > 16
                        ? `${selectedText.trim().slice(0, 16)}…`
                        : selectedText.trim()
                    }|}`
                  : '+ {A|B}'}
              </button>
            </div>
          </div>

          {/* Image Attachment (per variation) */}
          <div className="space-y-2 pt-2 border-t border-[var(--wa-border)]">
            <label className="text-xs font-semibold text-[var(--wa-ink)] flex items-center gap-1.5">
              <ImagePlus className="w-3.5 h-3.5 text-[#008069]" />
              <span>Attach image to this variation (optional)</span>
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={currentVariation?.imageUrl || ''}
                onChange={(e) => handleImageUrlChange(e.target.value)}
                placeholder="Paste image URL (https://...) — supports {{variables}}"
                className="flex-1 bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-xl px-3.5 py-2 text-xs text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:border-[var(--quart-accent)] transition-colors"
              />
              {currentVariation?.imageUrl && (
                <button
                  onClick={clearImageUrl}
                  className="p-2 rounded-full wa-alert-error cursor-pointer"
                  title="Remove image"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {currentVariation?.imageUrl && (
              <div className="flex items-start gap-3 p-3 rounded-xl wa-card-soft">
                <div className="w-14 h-14 rounded-lg overflow-hidden bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] shrink-0 flex items-center justify-center">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={currentVariation.imageUrl}
                    alt="Preview"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = 'none';
                    }}
                  />
                </div>
                <div className="text-[11px] text-[var(--wa-ink)] space-y-0.5 min-w-0">
                  <p className="font-semibold">Image attached to this variation</p>
                  <p className="text-[var(--wa-ink-muted)] font-mono text-[10px] truncate max-w-[220px]">
                    {currentVariation.imageUrl}
                  </p>
                  <p className="text-[var(--wa-ink-muted)] text-[10px]">
                    Message text is sent as the image caption.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Follow-up Sequence (Ordered Messages) */}
          <div className="space-y-3 pt-3 border-t border-[var(--wa-border)]">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="space-y-0.5">
                <label className="text-xs font-semibold text-[var(--wa-ink)] flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-[#1D63FF]" />
                  <span>Follow-up sequence (ordered messages)</span>
                </label>
                <p className="text-[11px] text-[var(--wa-ink-muted)]">
                  Send extra messages strictly in order after Message 1 (e.g. greeting → offer → image), with simulated typing in between.
                </p>
              </div>
              <button
                type="button"
                onClick={handleAddStep}
                className={`px-3 py-1.5 rounded-full wa-pill-secondary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  followUpsLocked ? 'opacity-80' : ''
                }`}
                title={followUpsLocked ? `Free Trial limit: ${maxFollowUpSteps} follow-up message. Upgrade for multi-step sequences.` : 'Add follow-up message'}
              >
                {followUpsLocked ? <Lock className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                <span>{followUpsLocked ? 'Add follow-up (Locked — Upgrade)' : 'Add follow-up message'}</span>
              </button>
            </div>

            {currentSteps.length > 0 && (
              <div className="space-y-2.5">
                {currentSteps.map((step, stepIdx) => {
                  const stepDir: 'rtl' | 'ltr' =
                    dirMode === 'auto' ? detectTextDirection(step.content || '') : dirMode;
                  const delayVal = Number.isFinite(Number(step.delayBeforeSeconds))
                    ? Number(step.delayBeforeSeconds)
                    : 3;

                  return (
                    <div
                      key={step.id}
                      className="rounded-xl border border-[var(--wa-border-strong)] bg-[var(--wa-panel-alt)] p-3 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="px-2 py-0.5 rounded-full bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] text-[10px] font-mono font-semibold whitespace-nowrap">
                            Message {stepIdx + 2}
                          </span>
                          <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--wa-ink-muted)] whitespace-nowrap">
                            <Clock className="w-3 h-3 text-[#1D63FF]" />
                            <span>Wait &amp; simulate typing:</span>
                            <input
                              type="number"
                              min={1}
                              max={60}
                              value={delayVal}
                              onChange={(e) => {
                                const parsed = parseInt(e.target.value, 10);
                                handleUpdateStep(stepIdx, {
                                  delayBeforeSeconds: Number.isFinite(parsed)
                                    ? Math.min(Math.max(parsed, 1), 60)
                                    : 3,
                                });
                              }}
                              className="w-12 px-1.5 py-0.5 rounded-lg bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-center text-[11px] font-mono tabular-nums text-[var(--wa-ink)]"
                            />
                            <span>sec</span>
                          </label>
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleMoveStep(stepIdx, -1)}
                            disabled={stepIdx === 0}
                            className="p-1 rounded-lg border border-[var(--wa-border-strong)] bg-[var(--wa-panel)] text-[var(--wa-ink)] disabled:opacity-30 cursor-pointer hover:bg-[var(--wa-hover)]"
                            title="Move up"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMoveStep(stepIdx, 1)}
                            disabled={stepIdx === currentSteps.length - 1}
                            className="p-1 rounded-lg border border-[var(--wa-border-strong)] bg-[var(--wa-panel)] text-[var(--wa-ink)] disabled:opacity-30 cursor-pointer hover:bg-[var(--wa-hover)]"
                            title="Move down"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteStep(stepIdx)}
                            className="p-1 rounded-lg wa-alert-error cursor-pointer ml-0.5"
                            title="Delete follow-up step"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {/* Step type selector: Text / Image / Voice Note / PDF */}
                      <div className="flex items-center gap-1 flex-wrap">
                        {([
                          { key: 'text', label: 'Text', icon: MessageSquare },
                          { key: 'image', label: 'Image', icon: ImagePlus },
                          { key: 'audio', label: 'Voice Note', icon: Mic },
                          { key: 'document', label: 'PDF / Doc', icon: FileText },
                        ] as Array<{ key: VariationStepType; label: string; icon: any }>).map((opt) => {
                          const Icon = opt.icon;
                          const activeType: VariationStepType =
                            step.stepType ||
                            (step.audioUrl ? 'audio' : step.documentUrl ? 'document' : step.imageUrl ? 'image' : 'text');
                          const isSelected = activeType === opt.key;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() =>
                                handleUpdateStep(stepIdx, {
                                  stepType: opt.key,
                                  ...(opt.key === 'text' ? { imageUrl: undefined, audioUrl: undefined, documentUrl: undefined, documentFilename: undefined } : {}),
                                  ...(opt.key === 'image' ? { audioUrl: undefined, documentUrl: undefined, documentFilename: undefined } : {}),
                                  ...(opt.key === 'audio' ? { imageUrl: undefined, documentUrl: undefined, documentFilename: undefined } : {}),
                                  ...(opt.key === 'document' ? { imageUrl: undefined, audioUrl: undefined } : {}),
                                })
                              }
                              className={`px-2.5 py-1 rounded-full text-[10px] font-medium inline-flex items-center gap-1 border cursor-pointer transition-colors ${
                                isSelected
                                  ? 'bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] border-[var(--quart-cta-bg)] font-semibold'
                                  : 'bg-[var(--wa-panel)] text-[var(--wa-ink-muted)] border-[var(--wa-border-strong)] hover:text-[var(--wa-ink)]'
                              }`}
                            >
                              <Icon className="w-3 h-3" />
                              <span>{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      {/* Voice Note URL */}
                      {(step.stepType === 'audio' || Boolean(step.audioUrl)) && (
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-2">
                            <Mic className="w-3.5 h-3.5 text-[#1D63FF] shrink-0" />
                            <input
                              type="text"
                              value={step.audioUrl || ''}
                              onChange={(e) =>
                                handleUpdateStep(stepIdx, {
                                  stepType: 'audio',
                                  audioUrl: e.target.value || undefined,
                                })
                              }
                              placeholder="Voice note URL (.ogg / .mp3) — sends with 'recording…' presence"
                              className="flex-1 bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-xl px-3 py-1.5 text-[11px] text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:border-[var(--quart-accent)]"
                            />
                          </div>
                          {step.audioUrl && (
                            <p className="text-[10px] text-[var(--wa-ink-muted)] pl-5">
                              Sends as a WhatsApp voice note (PTT mic bubble) after showing <span className="font-mono">recording…</span>.
                            </p>
                          )}
                        </div>
                      )}

                      {/* Document / PDF URL */}
                      {(step.stepType === 'document' || Boolean(step.documentUrl)) && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <div className="flex items-center gap-2 sm:col-span-2">
                            <FileText className="w-3.5 h-3.5 text-[#008069] shrink-0" />
                            <input
                              type="text"
                              value={step.documentUrl || ''}
                              onChange={(e) =>
                                handleUpdateStep(stepIdx, {
                                  stepType: 'document',
                                  documentUrl: e.target.value || undefined,
                                })
                              }
                              placeholder="PDF / document URL (https://.../brochure.pdf)"
                              className="flex-1 bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-xl px-3 py-1.5 text-[11px] text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:border-[var(--quart-accent)]"
                            />
                          </div>
                          <input
                            type="text"
                            value={step.documentFilename || ''}
                            onChange={(e) =>
                              handleUpdateStep(stepIdx, {
                                documentFilename: e.target.value || undefined,
                              })
                            }
                            placeholder="Filename (offer.pdf)"
                            className="bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-xl px-3 py-1.5 text-[11px] text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:border-[var(--quart-accent)]"
                          />
                        </div>
                      )}

                      <textarea
                        ref={(el) => {
                          stepTextareaRefs.current[step.id] = el;
                        }}
                        dir={stepDir}
                        rows={3}
                        value={step.content}
                        onChange={(e) => handleUpdateStep(stepIdx, { content: e.target.value })}
                        onSelect={(e) => {
                          const el = e.currentTarget;
                          const s = el.selectionStart ?? 0;
                          const en = el.selectionEnd ?? 0;
                          const val = el.value.slice(s, en);
                          setStepSelectedText((prev) => ({ ...prev, [step.id]: val }));
                        }}
                        onBlur={() =>
                          setStepSelectedText((prev) => (prev[step.id] ? { ...prev, [step.id]: '' } : prev))
                        }
                        placeholder="Follow-up message text... supports {{variables}} and {Spintax|options}"
                        className={`w-full bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-xl p-3 text-xs font-sans text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:border-[var(--quart-accent)] leading-[1.6] resize-y bidi-plaintext ${
                          stepDir === 'rtl' ? 'text-right' : 'text-left'
                        }`}
                      />

                      {/* Quick Variable & Spintax Toolbar for this follow-up step */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {csvHeaders.map((header) => (
                          <button
                            key={header}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => insertSnippetIntoStep(stepIdx, step.id, `{{${header}}}`)}
                            className="px-2 py-0.5 rounded-full bg-[#E7FFDB] hover:opacity-90 border border-[#B7E4B0] text-[#143322] dark:bg-[#133629] dark:text-[#7CE8A6] dark:border-[#1F5B44] text-[10px] font-mono cursor-pointer bidi-isolate"
                          >
                            + &#123;&#123;{header}&#125;&#125;
                          </button>
                        ))}
                        {SPINTAX_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => insertSnippetIntoStep(stepIdx, step.id, preset.snippet)}
                            className="px-2 py-0.5 rounded-full wa-pill-secondary text-[10px] font-mono cursor-pointer"
                            title={`Insert ${preset.snippet}`}
                          >
                            + {preset.snippet}
                          </button>
                        ))}
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => wrapStepSelectionInSpintax(stepIdx, step.id)}
                          className={`px-2 py-0.5 rounded-full text-[10px] font-mono cursor-pointer transition-colors ${
                            (stepSelectedText[step.id] || '').trim().length > 0
                              ? 'bg-[#1D63FF] text-white border border-[#1D63FF] font-semibold'
                              : 'wa-pill-secondary'
                          }`}
                          title="Select text in this follow-up message and click to wrap in Spintax"
                        >
                          {(stepSelectedText[step.id] || '').trim().length > 0
                            ? `Wrap {${
                                stepSelectedText[step.id].trim().length > 14
                                  ? `${stepSelectedText[step.id].trim().slice(0, 14)}…`
                                  : stepSelectedText[step.id].trim()
                              }|}`
                            : '+ {A|B}'}
                        </button>
                      </div>

                      <div className="flex items-center gap-2">
                        <ImagePlus className="w-3.5 h-3.5 text-[#008069] shrink-0" />
                        <input
                          type="text"
                          value={step.imageUrl || ''}
                          onChange={(e) =>
                            handleUpdateStep(stepIdx, {
                              imageUrl: e.target.value || undefined,
                            })
                          }
                          placeholder="Optional image URL for this step (https://...)"
                          className="flex-1 bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-xl px-3 py-1.5 text-[11px] text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:border-[var(--quart-accent)] transition-colors"
                        />
                        {step.imageUrl && (
                          <button
                            type="button"
                            onClick={() => handleUpdateStep(stepIdx, { imageUrl: undefined })}
                            className="p-1.5 rounded-full wa-alert-error cursor-pointer"
                            title="Remove step image"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                      {step.imageUrl && (
                        <div className="flex items-start gap-3 p-2.5 rounded-xl wa-card-soft">
                          <div className="w-12 h-12 rounded-lg overflow-hidden bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] shrink-0 flex items-center justify-center">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={step.imageUrl}
                              alt={`Message ${stepIdx + 2} preview`}
                              className="w-full h-full object-cover"
                              onError={(e) => {
                                (e.target as HTMLImageElement).style.display = 'none';
                              }}
                            />
                          </div>
                          <div className="text-[11px] text-[var(--wa-ink)] space-y-0.5 min-w-0">
                            <p className="font-semibold">Image attached to Message {stepIdx + 2}</p>
                            <p className="text-[var(--wa-ink-muted)] font-mono text-[10px] truncate max-w-[240px]">
                              {step.imageUrl}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Authentic WhatsApp Bubble Preview (shown only when inline preview is enabled) */}
        {!hideInlinePreview && (
        <div className="rounded-2xl border border-[var(--wa-border-ink)] overflow-hidden flex flex-col justify-between bg-[var(--wa-panel)]">
          <div className="px-4 py-3 bg-[var(--wa-panel-alt)] border-b border-[var(--wa-border)] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--wa-ink)]">
              <Eye className="w-4 h-4 text-[#008069]" />
              <span>WhatsApp live preview</span>
              {spintaxBlocks.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSpinSeed((s) => s + 1)}
                  className="px-2.5 py-0.5 rounded-full bg-[#E7FCE3] text-[#111B21] border border-[#111B21]/30 text-[10px] font-medium flex items-center gap-1 cursor-pointer"
                  title="Preview a different random Spintax combination"
                >
                  <Shuffle className="w-3 h-3" />
                  <span>Spin</span>
                </button>
              )}
            </div>

            {rows.length > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-[var(--wa-ink-muted)]">
                  Row {previewRowIndex + 1} / {rows.length}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPreviewRowIndex((prev) => Math.max(0, prev - 1))}
                    disabled={previewRowIndex === 0}
                    className="p-1 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] disabled:opacity-30 text-[var(--wa-ink)] cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() =>
                      setPreviewRowIndex((prev) => Math.min(rows.length - 1, prev + 1))
                    }
                    disabled={previewRowIndex >= rows.length - 1}
                    className="p-1 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] disabled:opacity-30 text-[var(--wa-ink)] cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Target Recipient Strip */}
          {currentPreviewRow && (
            <div className="px-4 py-2 bg-[var(--wa-panel)] border-b border-[var(--wa-border)] text-xs flex items-center justify-between">
              <span className="text-[var(--wa-ink-muted)]">To:</span>
              <span className="font-mono font-semibold text-[#008069] dark:text-[#25D366]">
                {currentPreviewRow[parseResult?.recipientColumn || 'phone'] ||
                  currentPreviewRow.name ||
                  currentPreviewRow.__id}
              </span>
            </div>
          )}

          {/* Authentic WhatsApp Chat Wallpaper & Bubble */}
          <div className="flex-1 p-5 wa-chat-bg flex flex-col justify-end min-h-[240px]">
            <div className="ml-auto max-w-[88%] px-3.5 py-2.5 rounded-xl rounded-tr-none bg-[var(--wa-bubble-out)] text-[var(--wa-ink)] shadow-sm space-y-1.5 border border-black/5">
              {currentVariation?.imageUrl && (
                <div className="flex items-center gap-1.5 py-1 px-2 rounded-lg bg-black/5 text-[11px] font-medium">
                  <ImagePlus className="w-3.5 h-3.5 shrink-0 text-[#008069]" />
                  <span>Image attachment</span>
                </div>
              )}
              <p className="whitespace-pre-wrap text-[13px] leading-relaxed">
                {renderedPreviewText}
              </p>
              <div className="flex items-center justify-end gap-1 text-[10px] text-[var(--wa-ink-muted)]">
                <span>{currentVariation?.title}</span>
                <span>✓✓</span>
              </div>
            </div>
          </div>

          <div className="px-4 py-2.5 bg-[var(--wa-panel-alt)] border-t border-[var(--wa-border)] text-[11px] text-[var(--wa-ink-muted)]">
            Each recipient receives 1 randomly selected variation from your configured list.
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
