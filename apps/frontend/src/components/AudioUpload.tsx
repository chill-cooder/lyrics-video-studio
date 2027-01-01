"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Button } from "./ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";
import AudioAnalysisProgress from "./AudioAnalysisProgress";
import {
  AUDIO_ANALYSIS_IN_PROGRESS_MESSAGE,
  isAcceptedAudioFile,
  isAudioAnalysisInProgress,
  analyzeAudioFile,
} from "../lib/audioImport";

interface AudioUploadProps {
  onBeatAnalysis: (analysis: any) => void;
  onAudioSource?: (url: string | null, fileName: string | null, songId?: string) => void;
  /** Current project audio name (may come from the Timeline media pool). */
  externalFileName?: string | null;
}

export default function AudioUpload({
  onBeatAnalysis,
  onAudioSource,
  externalFileName,
}: AudioUploadProps) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const objectUrlRef = useRef<string | null>(null);
  const loadingRef = useRef(false);
  const retryFileRef = useRef<File | null>(null);

  const handleFile = useCallback(
    async (file: File) => {
      // A ref closes the gap before React renders the disabled input.
      if (loadingRef.current) return;
      if (isAudioAnalysisInProgress()) {
        setError(AUDIO_ANALYSIS_IN_PROGRESS_MESSAGE);
        return;
      }
      // Client-side type validation (extension-first: file.type is
      // unreliable for M4A/WAV/OGG across browsers)
      if (!isAcceptedAudioFile(file)) {
        setError(
          "Please choose an MP3, WAV, M4A, or OGG file.",
        );
        return;
      }

      setError(null);
      loadingRef.current = true;
      setLoading(true);
      retryFileRef.current = file;

      // Beat analysis goes through the shared importer so the Timeline
      // media pool drop-zone runs the exact same flow (no duplication).
      try {
        const { analysis, audioHash } = await analyzeAudioFile(file);
        if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
        const url = URL.createObjectURL(file);
        objectUrlRef.current = url;
        setPreviewUrl(url);
        setFileName(file.name);
        onAudioSource?.(url, file.name, audioHash);
        onBeatAnalysis(analysis);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to analyze audio."
        );
      } finally {
        loadingRef.current = false;
        setLoading(false);
      }
    },
    [onBeatAnalysis, onAudioSource],
  );

  const openPicker = useCallback(() => {
    if (loadingRef.current) return;
    inputRef.current?.click();
  }, []);

  // Prefer the locally-uploaded name, fall back to audio loaded elsewhere
  // (e.g. the Timeline media pool) so the card never shows a stale name.
  const displayName = fileName ?? externalFileName ?? null;

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);

      const file = e.dataTransfer.files?.[0];
      if (file) {
        handleFile(file);
      }
    },
    [handleFile],
  );

  const onDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragging(true);
  }, []);

  const onDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
  }, []);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        onAudioSource?.(null, null);
      }
    };
  }, []);

  return (
    <div>
      <Card>
        <CardHeader>
          <CardTitle>Song</CardTitle>
          <CardDescription>The beat is found on this device, once, then saved for next time.</CardDescription>
        </CardHeader>
        <CardContent>

      <motion.div
        role="button"
        tabIndex={loading ? -1 : 0}
        aria-label="Upload audio file"
        aria-disabled={loading}
        aria-busy={loading}
        onClick={openPicker}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openPicker();
          }
        }}
        onDrop={onDrop}
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        className={`flex min-h-[120px] ${loading ? "cursor-wait" : "cursor-pointer"} flex-col items-center justify-center gap-2 drop-zone rounded-2xl border-2 border-dashed p-5 text-center ${
          dragging
            ? "border-marigold bg-marigold/10"
            : "border-line bg-black/15 hover:border-marigold hover:bg-white/[0.06]"
        }`}
      >
        {previewUrl ? (
          <>
            <div className="flex flex-col items-center gap-2">
              <p className="text-sm text-soft">{displayName || "Audio file"}</p>
              <p className="text-xs text-faint">MP3, WAV, M4A, OGG</p>
            </div>
            <svg
              className="h-8 w-8 text-marigold"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 16.5V9.75m0 0l3 3m-3-3l-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3.75 3.75 0 013.954 3.462A6 6 0 016.75 19.5z"
              />
            </svg>
            <p className="text-sm text-soft">
              {loading ? "Please wait for analysis to finish" : "Click or drop to replace"}
            </p>
          </>
        ) : (
          <>
            <svg
              className="h-8 w-8 text-faint mb-3"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 16.5V9.75m0 0l3 3m-3-3l-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3.75 3.75 0 013.954 3.462A6 6 0 016.75 19.5z"
              />
            </svg>
            <p className="text-sm text-soft">
              Drop a song here, or choose a file
            </p>
            <p className="text-xs text-faint">MP3, WAV, M4A, OGG</p>
          </>
        )}

        {loading && (
          <motion.span
            className="ml-2 flex items-center justify-center gap-2 text-xs font-medium text-marigold"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
          >
            <span className="sr-only">Analyzing audio…</span>
            <motion.svg
              className="h-4 w-4 text-marigold"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              animate={{ rotate: 360 }}
              transition={{ duration: 1.2, repeat: Infinity, ease: "linear" }}
            >
              <circle
                cx="12"
                cy="12"
                r="10"
                strokeWidth="2"
                opacity="0.25"
              />
              <path
                d="M8 14s1.66-2 2.29-3l2.02-2.02m13.94-8.02a7.98 7.98 0 0 1-1.4 1.31l1.74 1.74M2 12a10 10 0 1 1 20.04 0 10.011 10.011 0 0 1-2.02-2.12m13.94 8.02L9.08 9.08a7.973 7.973 0 0 1-1.41-1.41m15.72-1.41a4.496 4.496 0 0 1-.01-6.44l-1.1-1.1m-6.44 0a4.497 4.497 0 0 1-6.44-.01l-1.1 1.1M2 2a10 10 0 1 1 20.04 0 10.011 10.011 0 0 1-2.02-2.12m15.72-1.41L16 16"
              />
            </motion.svg>
            Analyzing beat pattern…
          </motion.span>
        )}

        {error && (
            <motion.p
              initial={{ opacity: 0, x: -4 }}
              animate={{ opacity: 1, x: 0 }}
              className="mt-3 text-sm text-rose-300"
            >
              {error}
            </motion.p>
          )}
      </motion.div>

      <AudioAnalysisProgress />
      {error && !loading && retryFileRef.current && <Button variant="secondary" size="sm" className="mt-2" onClick={() => handleFile(retryFileRef.current!)}>Try again</Button>}

      <input
        ref={inputRef}
        type="file"
        disabled={loading}
        accept="audio/mpeg,audio/wav,audio/x-wav,audio/wave,audio/mp4,audio/x-m4a,audio/mp4a-latm,audio/ogg,audio/x-ogg,.mp3,.wav,.m4a,.ogg"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            handleFile(file);
          }
          e.target.value = "";
        }}
      />
        </CardContent>
      </Card>
    </div>
  );
}
