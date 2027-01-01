"use client";
import { useEffect, useRef, useState } from "react";
import type { LyricWord } from "../lib/lyrics";
import { holdLastWord } from "../lib/wordTiming";
import { Button } from "./ui/button";
import { Slider } from "./ui/slider";
import { isAutoSustainWord, WORD_MOTION } from "./LyricWord";

export default function WordEffectEditor({ words, selected, disabled, onSelect, onChange, sustainMode = "manual", nextLineStart }: {
  words: LyricWord[]; selected: number[]; disabled: boolean;
  sustainMode?: "manual" | "auto"; nextLineStart?: number | null;
  onSelect: (indices: number[]) => void; onChange: (words: LyricWord[]) => void;
}) {
  const chosen = selected.map(index => words[index]).filter(Boolean);
  const held = holdLastWord(words, nextLineStart), timed = selected.map(index => held[index]).filter(Boolean);
  const common = (values: unknown[]) => values.every(value => value === values[0]);
  const heights = chosen.map(word => word.effects?.liftHeightEm == null
    ? WORD_MOTION.defaultLiftPct : Math.round(word.effects.liftHeightEm * 100));
  const [height, setHeight] = useState(WORD_MOTION.defaultLiftPct);
  const dirty = useRef(false), pending = useRef(WORD_MOTION.defaultLiftPct);
  const selectionKey = selected.join(",");
  useEffect(() => { setHeight(heights[0] ?? WORD_MOTION.defaultLiftPct); dirty.current = false; }, [selectionKey, words]);
  const apply = (patch: NonNullable<LyricWord["effects"]> | null) => {
    if (disabled || !chosen.length) return;
    onChange(words.map((word, index) => {
      if (!selected.includes(index)) return word;
      if (patch === null) {
        const { effects, ...reset } = word;
        return reset;
      }
      return { ...word, effects: { ...word.effects, ...patch } };
    }));
  };
  const finishHeight = () => {
    if (!dirty.current) return;
    dirty.current = false; apply({ liftHeightEm: pending.current / 100 });
  };
  return <fieldset disabled={disabled} className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.05] p-3 text-xs disabled:opacity-40">
    <legend className="px-1 font-semibold">Word Effects</legend>
    <div className="flex flex-wrap gap-1" aria-label="Timed words">
      {words.map((word, index) => <button key={index} type="button" aria-label={`Select word ${index + 1}: ${word.text.trim()}`}
        aria-pressed={selected.includes(index)} className={`spring-press rounded-full border px-2.5 py-1 ${selected.includes(index) ? "border-marigold bg-marigold/20" : "border-white/15"}`}
        onClick={event => {
          let next = [index];
          if (event.shiftKey && selected.length) { const anchor = selected[0]; next = words.flatMap((_, i) => i >= Math.min(anchor, index) && i <= Math.max(anchor, index) ? [i] : []); }
          else if (event.ctrlKey || event.metaKey) next = selected.includes(index) ? selected.filter(i => i !== index) : [...selected, index].sort((a,b)=>a-b);
          onSelect(next);
        }}>{word.text.trim()}</button>)}
    </div>
    <p className="text-white/50">{chosen.length ? `${chosen.length} word${chosen.length === 1 ? "" : "s"} selected` : "Select text above or choose a word. Shift selects a range; Ctrl adds words."}</p>
    {([['lift', 'Lift'], ['verticalFill', 'Sustained emphasis'], ['sparkle', 'Sparkle']] as const).map(([key, label]) => {
      const values = chosen.map((word, i) => key === 'lift'
        ? word.effects?.lift ?? WORD_MOTION.defaultLift
        : (key === 'sparkle' ? word.effects?.sparkle : undefined) ?? word.effects?.verticalFill ?? word.sustained ?? isAutoSustainWord(timed[i]!, sustainMode)), mixed = !common(values);
      return <button key={key} type="button" role="checkbox" aria-checked={mixed ? "mixed" : values[0] ?? false}
        aria-label={label} disabled={!chosen.length} className="spring-press flex w-full justify-between rounded-full border border-white/15 px-3 py-1.5 hover:bg-white/10 disabled:opacity-40"
        onClick={() => apply({ [key]: mixed || !values[0] })}>{label}<span>{mixed ? "Mixed" : values[0] ? "On" : "Off"}</span></button>;
    })}
    <div>Lift Height <span>{!common(heights) && !dirty.current ? "Mixed" : `${height}%`}</span>
      <Slider aria-label="Lift Height" min={1} max={15} step={1} value={height} disabled={disabled || !chosen.length}
        onValueChange={value => { pending.current = value; dirty.current = true; setHeight(value); }} onValueCommit={finishHeight} />
    </div>
    <Button variant="secondary" size="sm" disabled={!chosen.length} onClick={() => apply(null)}>Reset Word Effects</Button>
  </fieldset>;
}
