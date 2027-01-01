"use client";

import { memo, useLayoutEffect, useRef } from "react";
import type { MotionValue } from "framer-motion";
import type { LyricWord as TimedWord } from "../lib/lyrics";
import { isAutoSustainWord, LyricWord, type LineState, type LyricWordData } from "./LyricWord";
import { bindLineMask } from "../lib/bindLineMask";
import { wordWipeDurationMs } from "../lib/wordTiming";

// The single editor-to-renderer bridge. Called once per lyrics load/edit,
// before any row enters the mounted window; never during a line change.
export function prepareWordData(words: TimedWord[]): LyricWordData[] {
  return words.map(word => ({
    text: word.text, start: word.start, end: word.end,
    effects: {
      lift: word.effects?.lift,
      verticalFill: word.effects?.verticalFill ?? word.sustained,
      sparkle: word.effects?.sparkle,
      liftHeight: word.effects?.liftHeightEm == null ? undefined : word.effects.liftHeightEm * 100,
    },
  }));
}

/** Prepared rows keep their word nodes across activation. LyricWord owns spacing. */
export default memo(function WordSyncedText({ words, spaces, time, lineId, lineState, nextLineStart, reduced, sustainMode = "manual", wipeMode = "exact" }: {
  words: LyricWordData[]; time: MotionValue<number>; lineId: string; lineState: LineState;
  spaces: boolean[]; nextLineStart: number | null; reduced: boolean;
  sustainMode?: "manual" | "auto";
  wipeMode?: "fast" | "exact";
}) {
  const row = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!row.current || !words.length) return;
    const elements = row.current.querySelectorAll<HTMLElement>(":scope > .lw");
    const targets = words.map((word, index) => {
      const emphasize = word.effects?.verticalFill ?? isAutoSustainWord(word, sustainMode);
      const startTime = word.start * 1000;
      const endTime = wipeMode === "exact" ? word.end * 1000
        : startTime + wordWipeDurationMs(word, emphasize, wipeMode);
      // Older saves may pad a short syllable past the following onset.
      const next = words[index + 1];
      return { word: word.text.trim(), mainElement: elements[index], startTime,
        endTime: next ? Math.min(endTime, next.start * 1000) : endTime };
    });
    return bindLineMask(row.current, targets, time);
  }, [words, time, sustainMode, wipeMode]);

  return <span ref={row}>{words.map((word, index) => <LyricWord key={`${lineId}:${index}`}
    word={word} time={time} lineState={lineState} sustainMode={sustainMode}
    spaceAfter={spaces[index]}
    nextLineStart={nextLineStart} reduced={reduced}
    isLastWord={index === words.length - 1} />)}</span>;
});
