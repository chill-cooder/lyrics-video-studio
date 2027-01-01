"use client";

import { Profiler, useEffect, useRef, useState } from "react";
import { AscendLyricDisplay } from "../../../components/AscendLyricDisplay";
import { DEFAULT_LYRIC_SETTINGS } from "../../../lib/lyricSettings";
import AmbientBackground from "../../../components/AmbientBackground";
import { DEFAULT_AMBIENT_SETTINGS } from "../../../lib/ambientSettings";
import { parseLRC } from "../../../lib/lyrics";
import LyricHighlightControls from "../../../components/LyricHighlightControls";

const lines = Array.from({ length: 180 }, (_, index) => ({
  id: `motion-${index}`, timestamp: index * 1.8,
  text: index % 4 === 0 ? "A longer lyric that wraps naturally across the available space" : `Follow the music, line ${index + 1}`,
}));
// ?words gives every ordinary line evenly timed words, for word-mode scroll checks.
const timedLines = lines.map(line => {
  const words = line.text.split(' '), step = 1.5 / words.length;
  return { ...line, words: words.map((text, i) => ({ text: i < words.length - 1 ? text + ' ' : text, start: line.timestamp + i * step, end: line.timestamp + (i + 1) * step })) };
});
const colors = ['#30184f', '#743754', '#17455d'];
const wordLines = parseLRC('[01:04.900]<01:04.900>Before<01:05.004>\n[01:05.004]Fast <01:05.006>next <01:05.206>word<01:05.900>\n[01:06.000]A <01:06.200>new <01:06.700>line<01:07.000>\n[01:08.000]Soft <01:08.400>held <01:10.000>note<01:10.300>\n[01:12.000]Explicit <01:12.300>ordinary<01:13.500>')
  .map((line, index) => ({ ...line, id: `word-proof-${index}` }));
// Explicit true/false annotations override duration in either direction.
wordLines[3].words![1].effects = { lift: true, verticalFill: true };
wordLines[4].words![0].effects = { lift: true };
wordLines[4].words![1].sustained = false;
const emptyBand = { hits: [], pulse_envelope: { fps: 60, values: [] }, ambient_envelope: { fps: 60, values: [] } };
const beats = { duration_seconds: 160, bpm: 120, bands: {
  kick: { ...emptyBand, hits: Array.from({ length: 320 }, (_, i) => ({ time: i / 2, strength: 0.7 })) },
  mid: emptyBand, snare: emptyBand, hats: emptyBand,
} };

export default function LyricsMotionLab() {
  const [enabled, setEnabled] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const [time, setTime] = useState(0);
  const [timed, setTimed] = useState(false);
  const [bpm, setBpm] = useState<number | null>(null); // ?bpm=144 previews tempo pacing.
  const [size, setSize] = useState(32);
  const [ambient, setAmbient] = useState(false);
  const [debugSpring, setDebugSpring] = useState(false);
  const [wordProof, setWordProof] = useState(false);
  const [highlightMode, setHighlightMode] = useState<"line" | "word">("line");
  const stats = useRef({ commits: 0, renderMs: 0 });
  useEffect(() => {
    if (!["localhost", "127.0.0.1"].includes(location.hostname) || !new URLSearchParams(location.search).has("lyricDebug")) return;
    setEnabled(true);
    const query = new URLSearchParams(window.location.search);
    setWordProof(query.has('wordProof'));
    if (query.has('wordProof')) setHighlightMode('word');
    if (query.has('words')) { setTimed(true); setHighlightMode('word'); }
    setAmbient(query.has('ambient'));
    setBpm(Number(query.get('bpm')) || null);
    const wav = new ArrayBuffer(44 + 8000 * 160 * 2);
    const view = new DataView(wav);
    const text = (offset: number, value: string) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
    text(0, "RIFF"); view.setUint32(4, wav.byteLength - 8, true); text(8, "WAVEfmt ");
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, 8000, true); view.setUint32(28, 16000, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, wav.byteLength - 44, true);
    const url = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
    const attach = setInterval(() => { if (audio.current) { audio.current.src = url; clearInterval(attach); } }, 10);
    const timer = setInterval(() => setTime(audio.current?.currentTime ?? 0), 33);
    Object.assign(window, { __motionLab: {
      play: () => audio.current!.play(), pause: () => audio.current!.pause(),
      seek: (value: number) => { audio.current!.currentTime = value; setTime(value); },
      resize: (value: number) => setSize(value),
      stats: () => ({ ...stats.current }), reset: () => { stats.current = { commits: 0, renderMs: 0 }; },
    } });
    return () => { clearInterval(timer); clearInterval(attach); URL.revokeObjectURL(url); };
  }, []);
  if (!enabled) return null;
  return <main style={{ position: 'relative', background: "#251839", color: "white", minHeight: "100vh", padding: 24 }}>
    {ambient && <AmbientBackground colors={colors} settings={DEFAULT_AMBIENT_SETTINGS} sourceUrl="/dev-posters/poster1.jpg" audioRef={audio} beatAnalysis={beats} fillParent />}
    <h1>Lyrics motion verification</h1>
    <audio ref={audio} controls />
    <label><input type="checkbox" checked={debugSpring} onChange={event => setDebugSpring(event.target.checked)} /> Log lyric spring measurements</label>
    {wordProof && <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
      <LyricHighlightControls lines={wordLines} mode={highlightMode} onChange={setHighlightMode} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        {[64.99, 65.004, 65.005, 65.006, 65.106, 66.1, 68, 68.2, 68.4, 68.8, 69.2, 69.6, 70, 70.15, 70.6, 72.15, 72.9].map(value => <button key={value} type="button" onClick={() => {
          if (!audio.current) return;
          audio.current.pause(); audio.current.currentTime = value; setTime(value);
        }}>Seek {value.toFixed(3)}</button>)}
        <button type="button" onClick={() => void audio.current?.play()}>Play proof</button>
        <button type="button" onClick={() => audio.current?.pause()}>Pause proof</button>
        <label>Proof speed <select aria-label="Proof speed" defaultValue="1" onChange={event => { if (audio.current) audio.current.playbackRate = Number(event.target.value); }}>
          {[.5, 1, 2].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
        </select></label>
      </div>
      <output aria-label="Proof playhead">{time.toFixed(3)}</output>
    </div>}
    <div style={{ width: "min(540px, 90vw)", height: 580, margin: "24px auto", pointerEvents: 'none' }}>
      <Profiler id="lyrics" onRender={(_id, _phase, duration) => { stats.current.commits++; stats.current.renderMs += duration; }}>
        <AscendLyricDisplay lines={wordProof ? wordLines : timed ? timedLines : lines} currentTime={time} audioRef={audio} bpm={bpm} settings={{ ...DEFAULT_LYRIC_SETTINGS, highlightMode, fontSize: size, debugLyricSpring: debugSpring }} />
      </Profiler>
    </div>
  </main>;
}
