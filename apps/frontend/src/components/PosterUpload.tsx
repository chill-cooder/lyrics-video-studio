// components/PosterUpload.tsx

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { generateBlurredBackground } from "../lib/blurImage";
import {
  extractPosterPalette,
  type PosterSwatch,
} from "../lib/extractPosterColors";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";

const ACCEPTED_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/jfif",
  "image/webp",
  "image/avif",
  "image/gif",
  "image/bmp",
  "image/x-ms-bmp",
  "image/svg+xml",
  "image/x-icon",
  "image/vnd.microsoft.icon",
];
const ACCEPTED_EXTENSIONS = [
  "jpg", "jpeg", "png", "jfif", "webp", "avif", "gif", "bmp", "svg", "ico",
];
const ACCEPTED_FILES = [
  ...ACCEPTED_TYPES,
  ...ACCEPTED_EXTENSIONS.map((extension) => `.${extension}`),
].join(",");
const FORMAT_LABEL = "JPG, JPEG, PNG, JFIF, WebP, AVIF, GIF, BMP, SVG, or ICO";

interface PosterUploadProps {
  onColorsExtracted: (colors: string[]) => void;
  onBackgroundGenerated: (url: string | null) => void;
  /** The RAW uploaded poster (object URL). The Apple-style ambient renderer
   *  samples the artwork itself; the graded wash is separate. */
  onPosterSource?: (url: string | null) => void;
}

export default function PosterUpload({
  onColorsExtracted,
  onBackgroundGenerated,
  onPosterSource,
}: PosterUploadProps) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [swatches, setSwatches] = useState<PosterSwatch[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const objectUrlRef = useRef<string | null>(null);
  const dragDepthRef = useRef(0);
  const requestIdRef = useRef(0);

  const handleFile = useCallback(
    async (file: File) => {
      const extension = file.name.toLowerCase().split(".").pop();
      const isAccepted =
        ACCEPTED_TYPES.includes(file.type.toLowerCase()) ||
        (extension ? ACCEPTED_EXTENSIONS.includes(extension) : false);
      if (!isAccepted) {
        setError(`Please choose a ${FORMAT_LABEL} image.`);
        return;
      }

      const requestId = ++requestIdRef.current;
      setError(null);
      setExtracting(true);
      onBackgroundGenerated(null);

      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }

      const url = URL.createObjectURL(file);
      objectUrlRef.current = url;
      setPreviewUrl(url);
      onPosterSource?.(url);

      try {
        const { swatches: extractedSwatches, backgroundColors } =
          await extractPosterPalette(url);

        if (requestId !== requestIdRef.current) return;

        setSwatches(extractedSwatches);
        onColorsExtracted(backgroundColors);

        try {
          const bgUrl = await generateBlurredBackground(url);
          if (requestId === requestIdRef.current) {
            onBackgroundGenerated(bgUrl);
          } else {
            URL.revokeObjectURL(bgUrl);
          }
        } catch (backgroundError) {
          console.error("Background generation failed:", backgroundError);
          if (requestId === requestIdRef.current) {
            onBackgroundGenerated(null);
          }
        }
      } catch (extractionError) {
        console.error("Color extraction failed:", extractionError);
        if (requestId === requestIdRef.current) {
          setError("Could not read that image. It may be damaged or unsupported by your browser. Try a JPG, PNG, or WebP image.");
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setExtracting(false);
        }
      }
    },
    [onColorsExtracted, onBackgroundGenerated]
  );

  const openPicker = useCallback(() => {
    inputRef.current?.click();
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragging(false);

      const file = e.dataTransfer.files?.[0];
      if (file) {
        handleFile(file);
      }
    },
    [handleFile]
  );

  const onDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  }, []);

  const onDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current -= 1;

    if (dragDepthRef.current <= 0) {
      dragDepthRef.current = 0;
      setDragging(false);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        onPosterSource?.(null);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <Card>
        <CardHeader>
          <CardTitle>Cover artwork</CardTitle>
          <CardDescription>Its picture and colors set the look of the whole video.</CardDescription>
        </CardHeader>
        <CardContent>

      <motion.div
        role="button"
        tabIndex={0}
        aria-label="Upload poster image"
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
        className={`flex min-h-[130px] cursor-pointer flex-col items-center justify-center gap-2 drop-zone rounded-2xl border-2 border-dashed p-4 text-center ${
          dragging
            ? "border-marigold bg-marigold/10"
            : "border-line bg-black/15 hover:border-marigold hover:bg-white/[0.06]"
        }`}
      >
        {previewUrl ? (
          <motion.img
            src={previewUrl}
            alt="Poster preview"
            className="h-24 w-24 rounded-lg object-cover shadow-md"
            initial={{ opacity: 0, scale: 0.8, rotate: -4 }}
            animate={{ opacity: 1, scale: 1, rotate: 0 }}
            transition={{ type: "spring", stiffness: 280, damping: 20 }}
          />
        ) : (
          <svg
            className="h-8 w-8 text-faint"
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
        )}

        <p className="text-sm text-soft">
          {previewUrl
            ? "Click or drop to replace"
            : "Drop a cover here, or choose a file"}
        </p>

        <p className="text-xs text-faint">{FORMAT_LABEL}</p>

        <input
          ref={inputRef}
          type="file"
          accept={ACCEPTED_FILES}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              handleFile(file);
            }
            e.target.value = "";
          }}
        />
      </motion.div>

      {extracting && (
        <motion.p initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="mt-3 flex items-center gap-2 text-sm text-soft">
          <span className="h-2 w-2 animate-pulse rounded-full bg-marigold" />
          Extracting colors…
        </motion.p>
      )}

      {error && <motion.p initial={{ opacity: 0, x: -4 }} animate={{ opacity: 1, x: 0 }} className="mt-3 text-sm text-rose-300">{error}</motion.p>}

      {swatches.length > 0 && (
        <motion.div initial="hidden" animate="show" className="mt-4 flex flex-wrap items-start gap-3">
          {swatches.map(({ label, hex, titleTextColor }) => (
            <motion.div key={label} variants={{ hidden: { opacity: 0, y: 6 }, show: { opacity: 1, y: 0 } }} transition={{ type: "spring", stiffness: 300, damping: 20 }} className="flex flex-col items-center gap-1">
              <div
                className="flex h-8 w-8 items-center justify-center rounded-md shadow-sm ring-1 ring-black/10"
                style={{ backgroundColor: hex }}
                title={`Title text color: ${titleTextColor}`}
              >
                <span
                  className="text-[8px] font-bold uppercase"
                  style={{ color: titleTextColor }}
                >
                  Aa
                </span>
              </div>

              <span className="text-[9px] font-medium text-faint">
                {label}
              </span>

              <span className="text-[10px] uppercase text-soft">
                {hex}
              </span>
            </motion.div>
          ))}
        </motion.div>
      )}
        </CardContent>
      </Card>
    </div>
  );
}
