"use client";

import { useCallback, useRef, useState } from "react";
import type { LyricLine } from "../lib/lyrics";
import type { AudioTrim, ImageClip } from "../lib/imageAssets";

/* ------------------------------------------------------------------ */
/*  Project history — snapshot-based undo/redo (app state, not the     */
/*  browser's). Covers every mutating action that funnels through the  */
/*  page-level commit wrappers: lyric retiming + text edits (editor    */
/*  AND LyricSync panel, same array), image clip place/move/trim/      */
/*  delete, audio trim changes, image asset imports.                   */
/*                                                                     */
/*  Deliberately NOT tracked: audio file replacement (snapshots don't  */
/*  include audioUrl/beatAnalysis — importing clears history instead). */
/*  Razor/Link are inert placeholders with no model to track.          */
/*                                                                     */
/*  Future domains (hook-line marking, effect clips) slot in as extra  */
/*  ProjectSnapshot fields + routing their setters through commit.     */
/* ------------------------------------------------------------------ */

export interface ProjectSnapshot {
  lyricLines: LyricLine[];
  imageClips: ImageClip[];
  audioTrim: AudioTrim | null;
  // NOTE: imageAssets (file imports) are deliberately NOT tracked —
  // imports are not undoable, and restoring a stale asset list on
  // undo would wipe newly imported files. Asset state is never touched
  // by apply().
}

/** Maximum undo depth — bounds memory (lyric arrays stay small). */
export const HISTORY_DEPTH = 50;

function cloneSnapshot(s: ProjectSnapshot): ProjectSnapshot {
  // All four domains are plain JSON-safe data.
  return structuredClone(s);
}

function snapshotsEqual(a: ProjectSnapshot, b: ProjectSnapshot): boolean {
  return (
    JSON.stringify(a.lyricLines) === JSON.stringify(b.lyricLines) &&
    JSON.stringify(a.imageClips) === JSON.stringify(b.imageClips) &&
    JSON.stringify(a.audioTrim) === JSON.stringify(b.audioTrim)
  );
}

export interface UseProjectHistory {
  /** Record pre-mutation state, then apply. Clears the redo stack. */
  commit: (next: ProjectSnapshot) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Drops all history (e.g. on audio file replacement). */
  clear: () => void;
}

export function useProjectHistory(
  getCurrent: () => ProjectSnapshot,
  apply: (snapshot: ProjectSnapshot) => void
): UseProjectHistory {
  // Stacks live in refs (mutated imperatively); `version` forces the
  // re-render that refreshes canUndo/canRedo after each operation.
  const pastRef = useRef<ProjectSnapshot[]>([]);
  const futureRef = useRef<ProjectSnapshot[]>([]);
  const [version, setVersion] = useState(0);
  void version;

  const getCurrentRef = useRef(getCurrent);
  const applyRef = useRef(apply);
  getCurrentRef.current = getCurrent;
  applyRef.current = apply;

  const commit = useCallback((next: ProjectSnapshot) => {
    const current = cloneSnapshot(getCurrentRef.current());
    // Skip no-op commits (e.g. drags released without moving anything)
    // so the stack isn't polluted with identical entries.
    if (snapshotsEqual(current, next)) return;
    pastRef.current.push(current);
    if (pastRef.current.length > HISTORY_DEPTH) {
      pastRef.current.splice(0, pastRef.current.length - HISTORY_DEPTH);
    }
    futureRef.current = [];
    applyRef.current(next);
    setVersion((v) => v + 1);
  }, []);

  const undo = useCallback(() => {
    const past = pastRef.current;
    if (past.length === 0) return;
    futureRef.current.push(cloneSnapshot(getCurrentRef.current()));
    const snapshot = past.pop() as ProjectSnapshot;
    applyRef.current(snapshot);
    setVersion((v) => v + 1);
  }, []);

  const redo = useCallback(() => {
    const future = futureRef.current;
    if (future.length === 0) return;
    pastRef.current.push(cloneSnapshot(getCurrentRef.current()));
    const snapshot = future.pop() as ProjectSnapshot;
    applyRef.current(snapshot);
    setVersion((v) => v + 1);
  }, []);

  const clear = useCallback(() => {
    pastRef.current = [];
    futureRef.current = [];
    setVersion((v) => v + 1);
  }, []);

  return {
    commit,
    undo,
    redo,
    canUndo: pastRef.current.length > 0,
    canRedo: futureRef.current.length > 0,
    clear,
  };
}
