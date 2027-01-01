"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  LYRIC_EFFECT_IDS,
  formatLyricTime,
  normalizeEffectId,
  type LyricLine,
  type LyricWord,
} from "../lib/lyrics";
import WordEffectEditor from "./WordEffectEditor";
import { Button } from "./ui/button";
import { GlassSurface } from "./ui/glass";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";
import { hasValidWordTiming, selectedWordIndices } from "../lib/wordTiming";
import type { ImageAsset, ImageClip } from "../lib/imageAssets";

/* ------------------------------------------------------------------ */
/*  TimelineInspector — right-pane property editor for the selected    */
/*  clip. Lyric clips: time readout, text, hook toggle, effect         */
/*  dropdown (stored IDs only). Image clips: thumbnail, start/end,     */
/*  remove. All edits commit through the shared page state, so they    */
/*  are undoable and reflected in LyricSync.                           */
/* ------------------------------------------------------------------ */

export type InspectorTarget =
  | { kind: "lyric"; line: LyricLine; nextStart?: number | null }
  | { kind: "image"; clip: ImageClip; asset?: ImageAsset };

interface TimelineInspectorProps {
  sustainMode?: "manual" | "auto";
  target: InspectorTarget | null;
  lyricsLocked: boolean;
  imagesLocked: boolean;
  onLyricTextChange: (id: string, text: string) => void;
  onWordEffectsChange: (id: string, words: LyricWord[]) => void;
  onToggleHook: (id: string) => void;
  onLyricEffectChange: (id: string, effectId: string | null) => void;
  onImageTimingChange: (id: string, start: number, end: number) => void;
  onRemoveImageClip: (id: string) => void;
  onClose: () => void;
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-1 text-[10px] font-semibold tracking-wider uppercase text-white/65">
      {children}
    </div>
  );
}

function LyricFields({
  sustainMode,
  nextStart,
  line,
  disabled,
  onTextChange,
  onWordsChange,
  onToggleHook,
  onEffectChange,
}: {
  line: LyricLine;
  nextStart?: number | null;
  disabled: boolean;
  sustainMode: "manual" | "auto";
  onTextChange: (text: string) => void;
  onWordsChange: (words: LyricWord[]) => void;
  onToggleHook: () => void;
  onEffectChange: (effectId: string | null) => void;
}) {
  const [selectedWords, setSelectedWords] = useState<number[]>([]);
  const [draft, setDraft] = useState(line.text);
  useEffect(() => { setDraft(line.text); setSelectedWords([]); }, [line.text, line.words?.length]);
  const commit = () => {
    const text = draft.trim();
    if (text.length > 0 && text !== line.text) onTextChange(text);
    else setDraft(line.text);
  };
  // Auto-grow the textarea to fit wrapped lines + explicit newlines.
  const textRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = textRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [draft]);
  const isHook = line.isHook === true;
  // Normalized so a stored legacy id (e.g. the retired "outline") displays
  // as its migrated value ("glow") instead of an unselectable option.
  const effectValue = normalizeEffectId(line.effectId) ?? "none";

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-sm bg-indigo-400" />
        <span className="text-[11px] font-semibold tracking-wider uppercase text-white/80">
          Lyric line
        </span>
        <span className="ml-auto font-mono text-[10px] text-white/65">
          {line.timestamp !== null ? formatLyricTime(line.timestamp) : "unsynced"}
        </span>
      </div>

      <div>
        <FieldLabel>Text</FieldLabel>
        {/* textarea (not input): <input type="text"> physically cannot hold
            line breaks, so Shift+Enter could never insert a newline. */}
        <textarea
          ref={textRef}
          aria-label="Lyric text"
          onSelect={event => { if (document.activeElement === event.currentTarget && draft === line.text && line.words) setSelectedWords(selectedWordIndices(line.words, event.currentTarget.selectionStart, event.currentTarget.selectionEnd)); }}
          rows={2}
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && !e.shiftKey) {
              // Plain Enter commits (no newline); Shift+Enter keeps the
              // native newline insertion.
              e.preventDefault();
              (e.target as HTMLTextAreaElement).blur();
            } else if (e.key === "Escape") {
              // Cancel the edit instead of closing the editor.
              setDraft(line.text);
              (e.target as HTMLTextAreaElement).blur();
            }
          }}
          className="glass-field w-full resize-none overflow-hidden px-2.5 py-1.5 text-xs leading-relaxed disabled:opacity-40"
        />
        <p className="mt-1 text-[10px] text-white/60">Shift+Enter for a new line · Enter to save</p>
      </div>

      {hasValidWordTiming(line) && draft === line.text ? <WordEffectEditor words={line.words!} selected={selectedWords} disabled={disabled} sustainMode={sustainMode} nextLineStart={nextStart}
        onSelect={indices => {
          setSelectedWords(indices);
          if (!indices.length || !textRef.current) return;
          const starts = line.words!.map((_, index) => line.words!.slice(0, index).reduce((sum, word) => sum + word.text.length, 0));
          const first = Math.min(...indices), last = Math.max(...indices);
          textRef.current.setSelectionRange(starts[first], starts[last] + line.words![last].text.trimEnd().length);
        }} onChange={onWordsChange} /> : <p className="text-xs text-white/65">Word Effects require valid word timestamps and saved text.</p>}

      <div>
        <label className="flex items-center justify-between text-xs text-white/85" title="Mark this line as a hook line (stored flag)">
          Hook line
          <Switch checked={isHook} disabled={disabled} onCheckedChange={onToggleHook} aria-label="Hook line" />
        </label>
      </div>

      <div>
        <FieldLabel>Effect</FieldLabel>
        <Select aria-label="Effect" className="w-full" value={effectValue} disabled={disabled} onValueChange={value => onEffectChange(normalizeEffectId(value))}
          options={LYRIC_EFFECT_IDS.map(id => ({ value: id, label: id === "none" ? "None" : id.charAt(0).toUpperCase() + id.slice(1) }))} />
        <p className="mt-1 text-[10px] leading-snug text-white/60">
          Hook lines render their effect in the preview while active.
        </p>
      </div>
    </div>
  );
}

function ImageFields({
  clip,
  asset,
  disabled,
  onTimingChange,
  onRemove,
}: {
  clip: ImageClip;
  asset?: ImageAsset;
  disabled: boolean;
  onTimingChange: (start: number, end: number) => void;
  onRemove: () => void;
}) {
  const [startDraft, setStartDraft] = useState(clip.start.toFixed(1));
  const [endDraft, setEndDraft] = useState(clip.end.toFixed(1));
  const commit = () => {
    const s = parseFloat(startDraft);
    const e = parseFloat(endDraft);
    if (isFinite(s) && isFinite(e)) onTimingChange(s, e);
    else {
      setStartDraft(clip.start.toFixed(1));
      setEndDraft(clip.end.toFixed(1));
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-sm bg-emerald-400" />
        <span className="text-[11px] font-semibold tracking-wider uppercase text-white/80">
          Image clip
        </span>
      </div>

      {asset && (
        <div className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.07] p-2">
          <img
            src={asset.url}
            alt={asset.name}
            draggable={false}
            className="h-10 w-10 shrink-0 rounded object-cover border border-white/15 bg-black/40"
          />
          <p className="min-w-0 flex-1 truncate text-xs text-white/90" title={asset.name}>
            {asset.name}
          </p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <div>
          <FieldLabel>Start (s)</FieldLabel>
          <input
            type="number"
            step={0.1}
            min={0}
            value={startDraft}
            disabled={disabled}
            onChange={(e) => setStartDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            className="glass-field w-full px-2.5 py-1.5 font-mono text-xs disabled:opacity-40"
          />
        </div>
        <div>
          <FieldLabel>End (s)</FieldLabel>
          <input
            type="number"
            step={0.1}
            min={0}
            value={endDraft}
            disabled={disabled}
            onChange={(e) => setEndDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            className="glass-field w-full px-2.5 py-1.5 font-mono text-xs disabled:opacity-40"
          />
        </div>
      </div>

      <Button variant="danger" size="sm" className="w-full" onClick={onRemove} disabled={disabled}>Remove clip</Button>
    </div>
  );
}

export default function TimelineInspector({
  sustainMode = "manual",
  target,
  lyricsLocked,
  imagesLocked,
  onLyricTextChange,
  onToggleHook,
  onLyricEffectChange,
  onWordEffectsChange,
  onImageTimingChange,
  onRemoveImageClip,
  onClose,
}: TimelineInspectorProps) {
  return (
    <GlassSurface radius={22} className="w-72 flex-none flex flex-col">
      <div className="flex-none flex items-center justify-between border-b border-white/10 px-4 py-2">
        <span className="text-[11px] font-semibold tracking-wider uppercase text-white/80">
          Inspector
        </span>
        {target && (
          <button
            onClick={onClose}
            className="spring-press grid h-6 w-6 place-items-center rounded-full bg-white/15 text-sm leading-none text-white hover:bg-white/25"
            title="Clear selection"
          >
            ×
          </button>
        )}
      </div>
      <div className="flex-1 overflow-x-hidden overflow-y-auto p-3">
        {target?.kind === "lyric" && (
          <LyricFields
            sustainMode={sustainMode} nextStart={target.nextStart}
            key={target.line.id}
            line={target.line}
            disabled={lyricsLocked}
            onWordsChange={words => onWordEffectsChange(target.line.id, words)}
            onTextChange={(text) => onLyricTextChange(target.line.id, text)}
            onToggleHook={() => onToggleHook(target.line.id)}
            onEffectChange={(effectId) => onLyricEffectChange(target.line.id, effectId)}
          />
        )}
        {target?.kind === "image" && (
          <ImageFields
            key={target.clip.id}
            clip={target.clip}
            asset={target.asset}
            disabled={imagesLocked}
            onTimingChange={(s, e) => onImageTimingChange(target.clip.id, s, e)}
            onRemove={() => onRemoveImageClip(target.clip.id)}
          />
        )}
        {!target && (
          <div className="flex h-28 flex-col items-center justify-center rounded border border-dashed border-white/10 p-3 text-center text-white/60">
            <span className="text-[11px]">Select a clip to inspect</span>
            <span className="mt-1 text-[10px] text-white/60">
              Single-click a lyric or image clip
            </span>
          </div>
        )}
      </div>
    </GlassSurface>
  );
}
