"use client";

import { useEffect, useRef, useState } from "react";
import { AscendLyricDisplay } from "../../components/AscendLyricDisplay";
import PreviewPerfOverlay from "../../components/PreviewPerfOverlay";
import AmbientBackground from "../../components/AmbientBackground";
import { DEFAULT_LYRIC_SETTINGS } from "../../lib/lyricSettings";
import { DEFAULT_AMBIENT_SETTINGS } from "../../lib/ambientSettings";

const lines = Array.from({ length: 100 }, (_, index) => ({
  id: `perf-${index}`, timestamp: index * 0.85,
  text: index % 4 === 0 ? "A longer lyric that wraps across the available space" : `Follow the music, line ${index + 1}`,
}));

export default function LinePerfPage() {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const anchor = useRef(0);
  useEffect(() => {
    if (!playing) return;
    anchor.current = performance.now() - time * 1000;
    const id = setInterval(() => setTime((performance.now() - anchor.current) / 1000), 33);
    return () => clearInterval(id);
  }, [playing]);
  return <main style={{ position: "relative", height: "100vh", overflow: "hidden", color: "white", background: "#251839" }}>
    <AmbientBackground colors={["#30184f", "#743754", "#17455d"]} settings={DEFAULT_AMBIENT_SETTINGS} sourceUrl="/dev-posters/poster1.jpg" fillParent />
    <div style={{ position: "absolute", right: 20, top: 20, zIndex: 230 }}>
      <button onClick={() => setPlaying(value => !value)}>{playing ? "Pause" : "Play"}</button>
      <span style={{ marginLeft: 12 }}>{time.toFixed(2)} s</span>
    </div>
    <div style={{ position: "relative", width: 540, height: 580, margin: "auto", top: "calc(50% - 290px)" }}>
      <AscendLyricDisplay lines={lines} currentTime={time} settings={DEFAULT_LYRIC_SETTINGS} />
    </div>
    <PreviewPerfOverlay />
  </main>;
}
