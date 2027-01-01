"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { upload } from "@vercel/blob/client";
import { Button } from "./ui/button";
import { isGlassControl } from "./ui/glass";
import { Textarea } from "./ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";
import {
  createLyricLines,
  createTimestampedLines,
  formatLyricTime,
  getActiveLineIndex,
  loadLyricsFile,
  normalizeEffectId,
  parseManualTimestamp,
  parsePDF,
  type LyricLine,
} from "../lib/lyrics";
import { isOwner, OWNER_ONLY } from "../lib/ownerAccess";
import OwnerOnlyNotice from "./OwnerOnlyNotice";

interface LyricSyncProps {
  onMetadata?: (data:{title?:string;artist?:string})=>void;
  lines: LyricLine[];
  onChange: (lines: LyricLine[]) => void;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  hasAudio: boolean;
  isPlaying: boolean;
  currentTime: number;
  audioFileName?: string | null;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (isGlassControl(target)) return true;
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "TEXTAREA" ||
    tag === "INPUT" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

function LyricSync({
  lines,
  onChange,
  audioRef,
  hasAudio,
  isPlaying,
  currentTime,
  audioFileName, onMetadata,
}: LyricSyncProps) {
  const [draft, setDraft] = useState("");
  const [transcribeStage, setTranscribeStage] = useState<
    "uploading" | "transcribing" | null
  >(null);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const [pdfStage, setPdfStage] = useState<"reading" | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nextUpRef = useRef<HTMLLIElement | null>(null);
  const activeRef = useRef<HTMLLIElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const followListRow = (row: HTMLLIElement | null) => {
    const list = listRef.current;
    if (!list || !row) return;
    const rowBox = row.getBoundingClientRect(), listBox = list.getBoundingClientRect();
    const top = list.scrollTop + rowBox.top - listBox.top - (list.clientHeight - rowBox.height) / 2;
    list.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  };

  const nextUpIndex = lines.findIndex((line) => line.timestamp === null);
  const activeLineIndex = getActiveLineIndex(lines, currentTime);
  const isComplete = lines.length > 0 && nextUpIndex === -1;
  const markedCount = lines.filter((line) => line.timestamp !== null).length;

  useEffect(() => {
    if (nextUpIndex === -1) return;
    followListRow(nextUpRef.current);
  }, [nextUpIndex]);

  useEffect(() => {
    if (nextUpIndex !== -1) return;
    followListRow(activeRef.current);
  }, [nextUpIndex, activeLineIndex]);

  const confirmReplaceIfMarked = () => {
    if (lines.some((line) => line.timestamp !== null)) {
      return confirm("Reloading will clear existing timestamps. Continue?");
    }
    return true;
  };

  const handleLoad = () => {
    if (!confirmReplaceIfMarked()) return;
    onChange(createLyricLines(draft));
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!confirmReplaceIfMarked()) return;
    setFileError(null);
    // PDFs are binary — they go through the async PDF.js extractor, never
    // file.text(). LRC/SRT/TXT stay on the synchronous path below.
    if (/\.pdf$/i.test(file.name)) {
      if (pdfStage !== null) return;
      setPdfError(null);
      setPdfStage("reading");
      try {
        onChange(await parsePDF(file));
      } catch (err) {
        setPdfError(
          err instanceof Error && err.message.length > 0
            ? err.message
            : "Could not read this PDF. Please try again."
        );
      } finally {
        setPdfStage(null);
      }
      return;
    }
    try {
      const content = await file.text();
      onChange(loadLyricsFile(file.name, content));
      if (/\.lrc$/i.test(file.name)) {
        const title=content.match(/^\s*\[ti:([^\]]+)\]/im)?.[1]?.trim(),artist=content.match(/^\s*\[ar:([^\]]+)\]/im)?.[1]?.trim();
        if(title||artist)onMetadata?.({...title&&{title:title.slice(0,512)},...artist&&{artist:artist.slice(0,512)}});
      }
    } catch (error) {
      setFileError(error instanceof Error ? error.message : "Could not read this lyrics file.");
    }
  };

  // Groq sniffs the audio container from the filename extension. Prefer the
  // real uploaded name; fall back to the blob MIME type when unavailable.
  const transcribeFilename = (mime: string) => {
    if (audioFileName && /\.[a-z0-9]{2,5}$/i.test(audioFileName)) {
      return audioFileName;
    }
    if (mime.includes("wav") || mime.includes("wave")) return "audio.wav";
    if (mime.includes("ogg")) return "audio.ogg";
    if (mime.includes("mp4") || mime.includes("m4a") || mime.includes("mp4a")) {
      return "audio.m4a";
    }
    return "audio.mp3";
  };

  const MAX_TRANSCRIBE_BYTES = 25 * 1024 * 1024;

  const handleAutoGenerate = async () => {
    if (transcribeStage !== null) return;
    setTranscribeError(null);
    if (!confirmReplaceIfMarked()) return;
    const src = audioRef.current?.currentSrc || audioRef.current?.src;
    if (!src) {
      setTranscribeError("No audio loaded.");
      return;
    }
    setTranscribeStage("uploading");
    let blobUrl: string | undefined;
    try {
      if (!await isOwner()) {
        setTranscribeError(OWNER_ONLY);
        return;
      }
      const audioBlob = await (await fetch(src)).blob();
      if (audioBlob.size === 0) {
        setTranscribeError("No audio loaded.");
        return;
      }
      if (audioBlob.size > MAX_TRANSCRIBE_BYTES) {
        setTranscribeError(
          "Audio file too large for transcription (max 25 MB)."
        );
        return;
      }
      // Raw bytes go to Vercel Blob, never to /api/transcribe: Vercel's
      // 4.5 MB serverless request-body cap rejects audio multipart bodies
      // before route code runs. The transcribe call below carries only a URL.
      // Upload errors are reported faithfully (SDK message + full object to
      // console) so a PUT rejection stays diagnosable instead of collapsing
      // into the generic transcription message below.
      try {
        const extension = transcribeFilename(audioBlob.type || "").split(".").pop()!.toLowerCase();
        const contentType = { mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg" }[extension];
        if (!contentType) throw new Error("Unsupported audio format.");
        const uploaded = await upload(
          `transcription/${crypto.randomUUID()}/audio.${extension}`,
          audioBlob,
          {
            access: "private",
            handleUploadUrl: "/api/blob-upload",
            contentType,
          }
        );
        blobUrl = uploaded.url;
      } catch (err) {
        console.error("[transcribe] blob upload failed:", err);
        setTranscribeError(
          err instanceof Error
            ? `Upload failed: ${err.message}`
            : "Upload failed. Please try again."
        );
        return;
      }
      setTranscribeStage("transcribing");
      const res = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audioUrl: blobUrl }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTranscribeError(
          typeof data?.error === "string"
            ? data.error
            : `Transcription failed (status ${res.status}).`
        );
        return;
      }
      const segments = Array.isArray(data?.segments) ? data.segments : [];
      const mapped = createTimestampedLines(
        segments.map((s: { text?: unknown; start?: unknown }) => ({
          text: String(s?.text ?? ""),
          timestamp: Number(s?.start),
        }))
      );
      if (mapped.length === 0) {
        setTranscribeError("No speech detected in this audio.");
        return;
      }
      onChange(mapped);
    } catch {
      setTranscribeError(
        "Could not reach the transcription service. Please try again."
      );
    } finally {
      if (blobUrl) {
        void fetch("/api/transcribe", {
          method: "DELETE", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ audioUrl: blobUrl }), signal: AbortSignal.timeout(10000),
        }).catch(() => {});
      }
      setTranscribeStage(null);
    }
  };

  const markNext = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const t = audio.currentTime;
    if (!isFinite(t)) return;
    const idx = lines.findIndex((line) => line.timestamp === null);
    if (idx === -1) return;
    onChange(
      lines.map((line, i) => (i === idx ? { ...line, timestamp: t } : line))
    );
  }, [audioRef, lines, onChange]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" && e.key !== " ") return;
      if (e.repeat) return;
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      markNext();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [markNext]);

  const handleReset = (id: string) => {
    onChange(
      lines.map((line) => (line.id === id ? { ...line, timestamp: null } : line))
    );
  };

  const setTimestampById = (id: string, timestamp: number) => {
    onChange(
      lines.map((line) => (line.id === id ? { ...line, timestamp } : line))
    );
  };

  const handleDownload = () => {
    const blob = new Blob([JSON.stringify(lines, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "synced-lyrics.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const canMark = lines.length > 0 && hasAudio && nextUpIndex !== -1;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Lyrics</CardTitle>
        <CardDescription>
          Upload synced lyrics, or paste text and tap Space in time with the song.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={"Paste lyrics here, one line per row"}
          aria-label="Lyric text input"
        />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            onClick={() => fileInputRef.current?.click()}
            disabled={pdfStage !== null}
          >
            {pdfStage === "reading" ? "Reading PDF…" : "Upload lyrics file"}
          </Button>
          <Button variant="secondary" onClick={handleLoad} disabled={draft.trim().length === 0}>
            Use pasted text
          </Button>
          <Button
            variant="secondary"
            onClick={handleAutoGenerate}
            disabled={!hasAudio || transcribeStage !== null}
          >
            {transcribeStage === "uploading"
              ? "Uploading…"
              : transcribeStage === "transcribing"
                ? "Transcribing…"
                : "Transcribe song"}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".lrc,.ttml,.xml,.txt,.srt,.pdf,.json"
            className="hidden"
            onChange={handleFileChange}
            aria-label="Upload lyrics file"
          />
          {lines.length > 0 && (
            <span className="text-xs text-soft">
              {markedCount} / {lines.length} marked
            </span>
          )}
        </div>
        <p className="mt-2 text-xs text-faint">
          Accepts .lrc, .ttml/.xml and .srt with timestamps, .txt/.pdf plain lyrics, or saved .json lyrics with word effects.
        </p>
        {fileError && <p className="mt-2 text-sm text-rose-300" role="alert">{fileError}</p>}
        {transcribeError === OWNER_ONLY ? <OwnerOnlyNotice /> : transcribeError && (
          <p className="mt-2 text-sm text-rose-300" role="alert">
            {transcribeError}
          </p>
        )}
        {pdfError && (
          <p className="mt-2 text-sm text-rose-300" role="alert">
            {pdfError}
          </p>
        )}

        {lines.length > 0 && (
          <div className="mt-4 flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Button
                onClick={markNext}
                disabled={!canMark}
                className="shrink-0 rounded-full px-5"
              >
                Mark (Space)
              </Button>
              {!hasAudio && (
                <span className="text-xs text-soft">
                  Upload audio and press play, then tap Mark in time.
                </span>
              )}
              {hasAudio && !isPlaying && !isComplete && (
                <span className="text-xs text-soft">
                  Press play, then tap Mark in time.
                </span>
              )}
            </div>

            {isComplete && (
              <>
                <p
                  className="rounded-lg bg-emerald-400/10 px-3 py-2 text-sm font-medium text-emerald-300"
                  role="status"
                >
                  All {lines.length} lines are timed.
                </p>
                <div className="flex flex-col gap-1.5">
                  <div>
                    <Button variant="secondary" onClick={handleDownload}>
                      Download synced lyrics
                    </Button>
                  </div>
                </div>
              </>
            )}

            <div ref={listRef} className="max-h-[320px] overflow-y-auto pr-1">
              <ul className="flex flex-col gap-1.5">
                {lines.map((line, i) => {
                  const isNext = i === nextUpIndex;
                  const isActive = i === activeLineIndex;
                  const isMarked = line.timestamp !== null;
                  return (
                    <li
                      key={line.id}
                      ref={isNext ? nextUpRef : isActive ? activeRef : undefined}
                      className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-sm transition-colors ${
                        isNext
                          ? "border-marigold bg-marigold/10"
                          : isActive
                            ? "border-emerald-400 bg-emerald-400/10"
                            : "border-white/10 bg-white/[0.06]"
                      }`}
                    >
                      <span className="w-6 shrink-0 font-mono text-xs text-faint">
                        {i + 1}
                      </span>
                      {line.isHook === true && (
                        <span
                          className="shrink-0 rounded-full bg-amber-300/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200"
                          title="Hook line (marked in the Timeline Inspector)"
                        >
                          HOOK
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate text-fg">
                        {line.text}
                      </span>
                      {line.effectId && (
                        <span
                          className="shrink-0 rounded-full bg-violet-300/15 px-1.5 py-0.5 font-mono text-[10px] text-violet-200"
                          title={`Lyric effect: ${normalizeEffectId(line.effectId) ?? line.effectId}`}
                        >
                          {normalizeEffectId(line.effectId) ?? line.effectId}
                        </span>
                      )}
                      {isMarked ? (
                        <span className="shrink-0 font-mono text-xs text-soft">
                          {formatLyricTime(line.timestamp as number)}
                        </span>
                      ) : (
                        <>
                          <input
                            key={line.id}
                            defaultValue=""
                            placeholder="m:ss"
                            aria-label={`Manual timestamp for line ${i + 1}`}
                            className="glass-field w-20 shrink-0 px-2 py-1 font-mono text-xs placeholder:text-faint"
                            onBlur={(e) => {
                              const secs = parseManualTimestamp(e.target.value);
                              if (secs !== null) {
                                setTimestampById(line.id, secs);
                              } else {
                                e.target.value = "";
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                (e.target as HTMLInputElement).blur();
                              }
                            }}
                          />
                          <span className="shrink-0 text-xs text-faint">
                            {isNext ? "next up" : "unmarked"}
                          </span>
                        </>
                      )}
                      {isMarked && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleReset(line.id)}
                          aria-label={`Reset timestamp for line ${i + 1}`}
                        >
                          Reset
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// The marking list only displays the active LINE. Audio progress does not
// require rebuilding every input, badge and button at the playback UI rate.
export default memo(LyricSync, (before, after) =>
  before.lines === after.lines && before.onChange === after.onChange &&
  before.audioRef === after.audioRef && before.hasAudio === after.hasAudio &&
  before.isPlaying === after.isPlaying && before.audioFileName === after.audioFileName &&
  getActiveLineIndex(before.lines, before.currentTime) === getActiveLineIndex(after.lines, after.currentTime)
);
