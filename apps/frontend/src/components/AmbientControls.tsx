"use client";

import { memo, useEffect, useState } from "react";
import { motion } from "framer-motion";
import type { AmbientSettings, PosterTone } from "../lib/ambientSettings";
import { DEFAULT_AMBIENT_SETTINGS, getAmbientHueShift } from "../lib/ambientSettings";
import { Button } from "./ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";
import { Slider } from "./ui/slider";
import { Switch } from "./ui/switch";
import { Segmented } from "./ui/segmented";
import { Select } from "./ui/select";
import { downloadBlob } from '../lib/ambientProofExport';
type LocalAmbientProof = { saveStill: () => Promise<string>; saveAnalysis: () => void; analysis: () => unknown };
const localProof = () => (window as unknown as {__ambientProof?: LocalAmbientProof}).__ambientProof;

interface AmbientControlsProps {
  settings: AmbientSettings;
  onChange: (settings: AmbientSettings) => void;
}

interface RangeControlProps {
  label: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  step: number;
  displayValue: string;
  disabled?: boolean;
  onChange: (value: number) => void;
  onReset: () => void;
}

function ResetIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 12a9 9 0 1 0 3-6.7" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 4v6h6" />
    </svg>
  );
}

function RangeControl({
  label,
  value,
  defaultValue,
  min,
  max,
  step,
  displayValue,
  disabled,
  onChange,
  onReset,
}: RangeControlProps) {
  const isDefault = value === defaultValue;

  return (
    <div className={`flex items-end gap-2 ${disabled ? "opacity-45" : ""}`}>
      <Button
        variant="ghost"
        size="icon"
        onClick={onReset}
        disabled={disabled || isDefault}
        aria-label={`Reset ${label}`}
        title={`Reset ${label}`}
        className="mb-0.5 shrink-0 text-faint hover:text-marigold"
      >
        <ResetIcon />
      </Button>
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center justify-between gap-3 text-xs font-medium text-soft">
          <span>{label}</span>
          <span className="font-mono text-[11px] text-faint">{displayValue}</span>
        </div>
        <Slider
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onValueChange={onChange}
          aria-label={label}
        />
      </div>
    </div>
  );
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const position = (value: number) => `${Math.round(value * 100)}%`;

function AmbientControls({ settings, onChange }: AmbientControlsProps) {
  const [proofStatus,setProofStatus] = useState('');
  const [debugAvailable, setDebugAvailable] = useState(process.env.NODE_ENV !== "production");
  useEffect(() => {
    setDebugAvailable(process.env.NODE_ENV !== "production" || ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname));
  }, []);
  const update = <K extends keyof AmbientSettings>(key: K, value: AmbientSettings[K]) => {
    onChange({ ...settings, [key]: value });
  };
  const appearance = settings.appleFlowAppearance ?? DEFAULT_AMBIENT_SETTINGS.appleFlowAppearance ?? 4;
  const coverStatistics = settings.appleColorPipeline === 'cover-statistics' && settings.appleFlowMode !== 'drift';
  const preparedFlow = settings.appleFlowMode !== "drift" && (appearance >= 1 || coverStatistics);
  const hueShift = getAmbientHueShift(settings);
  const defaultHueShift = preparedFlow ? 0 : DEFAULT_AMBIENT_SETTINGS.appleHueShift;
  const hueSetting = preparedFlow ? "appleFlowHueShift" : "appleHueShift";

  return (
    <div>
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-3">
            <div>
              <CardTitle>Living background</CardTitle>
              <CardDescription className="mt-1">
                Shape this poster&apos;s background before you build the video.
              </CardDescription>
            </div>
            <motion.div
              key={settings.vignetteEnabled ? "on" : "off"}
              initial={{ scale: 0.8, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className={`rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider ${
                settings.vignetteEnabled
                  ? "bg-marigold/10 text-marigold"
                  : "bg-raised text-soft"
              }`}
            >
              {settings.vignetteEnabled ? "Shaping" : "Flat edge"}
            </motion.div>
          </div>
        </CardHeader>

        <CardContent className="space-y-5">
          {debugAvailable && <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={async()=>{try {setProofStatus(await localProof()?.saveStill() ?? 'Background is not ready');} catch(e){setProofStatus(String(e));}}}>Save background still (PNG)</Button>
            <Button variant="secondary" size="sm" onClick={()=>{try {const analysis=localProof()?.analysis();if(!analysis)throw Error('Load the song analysis first');downloadBlob(new Blob([JSON.stringify(analysis)],{type:'application/json'}),'ambient-song-analysis.json');setProofStatus('Song analysis exported');} catch(e){setProofStatus(String(e));}}}>Save song analysis for ambient proof</Button>
            <p role="status" className="w-full text-xs text-soft">{proofStatus}</p>
          </div>}
          {debugAvailable && (
            <label className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.05] p-3.5 text-sm font-medium text-fg">
              Performance overlay (fullscreen)
              <Switch checked={settings.debugPerf ?? false} onCheckedChange={on => update("debugPerf", on)} aria-label="Performance overlay" />
            </label>
          )}
          <div className="rounded-2xl border border-white/10 bg-white/[0.05] p-3.5">
            <div className="mb-3">
              <p className="text-sm font-semibold text-fg">Renderer</p>
              <p className="text-xs text-soft">
                Apple-style flows through artwork colors; Legacy is the classic
                palette field.
              </p>
            </div>
            <Segmented aria-label="Ambient renderer" value={settings.renderer} onValueChange={value => update("renderer", value)}
              options={[{ value: "apple", label: "Apple-style" }, { value: "legacy", label: "Legacy" }]} />
          </div>

          {settings.renderer === "apple" && (
            <div className="rounded-2xl border border-white/10 bg-white/[0.05] p-3.5">
              <div className="mb-3">
                <p className="text-sm font-semibold text-fg">Apple-style look</p>
                <p className="text-xs text-soft">Soft color regions drift and blend continuously.</p>
              </div>
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3 text-sm text-fg">
                  Color source
                  <Select aria-label="Color source" value={settings.appleColorPipeline ?? 'current'} disabled={settings.appleFlowMode === 'drift'}
                    onValueChange={value => update('appleColorPipeline', value === 'cover-statistics' ? 'cover-statistics' : 'current')}
                    options={[{ value: "current", label: "Current" }, { value: "cover-statistics", label: "Cover statistics" }]} />
                </div>
                <label className="flex items-center justify-between gap-3 text-sm text-fg">Use previous artwork drift (A/B) <Switch checked={settings.appleFlowMode === "drift"} onCheckedChange={on => update("appleFlowMode", on ? "drift" : "flow")} aria-label="Use previous artwork drift" /></label>
                <RangeControl label="Flow speed" value={settings.appleFlowSpeed ?? DEFAULT_AMBIENT_SETTINGS.appleFlowSpeed ?? .53} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleFlowSpeed ?? .53} min={0} max={3} step={0.01} displayValue={`${(settings.appleFlowSpeed ?? DEFAULT_AMBIENT_SETTINGS.appleFlowSpeed ?? .53).toFixed(2)}×`} onChange={value => update("appleFlowSpeed", value)} onReset={() => update("appleFlowSpeed", DEFAULT_AMBIENT_SETTINGS.appleFlowSpeed ?? .53)} disabled={settings.appleFlowMode === "drift"} />
                <RangeControl label="Mass count" value={settings.appleMassCount ?? 5} defaultValue={5} min={3} max={8} step={1} displayValue={`${settings.appleMassCount ?? 5}`} onChange={value => update("appleMassCount", value)} onReset={() => update("appleMassCount", 5)} disabled={settings.appleFlowMode === "drift"} />
                <RangeControl label="Edge entry amount" value={settings.appleEdgeEntryAmount ?? 1} defaultValue={1} min={0} max={1.5} step={0.05} displayValue={percent(settings.appleEdgeEntryAmount ?? 1)} onChange={value => update("appleEdgeEntryAmount", value)} onReset={() => update("appleEdgeEntryAmount", 1)} disabled={settings.appleFlowMode === "drift"} />
                <RangeControl label="Breathing amount" value={settings.appleBreathingAmount ?? 0.1} defaultValue={0.1} min={0} max={0.2} step={0.01} displayValue={percent(settings.appleBreathingAmount ?? 0.1)} onChange={value => update("appleBreathingAmount", value)} onReset={() => update("appleBreathingAmount", 0.1)} disabled={settings.appleFlowMode === "drift"} />
                <label className="flex items-center justify-between gap-3 text-sm text-fg">Calmer artwork colors
                  <Switch checked={appearance>=4} disabled={coverStatistics} onCheckedChange={on=>update('appleFlowAppearance',on?4:0)} aria-label="Calmer artwork colors" />
                </label>
                <RangeControl label="Smoothness" value={settings.appleSmoothness ?? 1} defaultValue={1} min={0} max={1} step={.05} displayValue={percent(settings.appleSmoothness ?? 1)} disabled={coverStatistics || settings.appleFlowMode === 'drift' || appearance<3} onChange={value=>update('appleSmoothness',value)} onReset={()=>update('appleSmoothness',1)} />
                <RangeControl label="Vibrance" value={settings.appleVibrance ?? 1} defaultValue={1} min={0} max={1.5} step={.05} displayValue={`${Math.round((settings.appleVibrance ?? 1)*100)}%`} disabled={settings.appleFlowMode === 'drift' || !coverStatistics && appearance<4} onChange={value=>update('appleVibrance',value)} onReset={()=>update('appleVibrance',1)} />
                <RangeControl label="Saturation" value={settings.appleSaturation} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleSaturation} min={0.25} max={3.5} step={0.05} displayValue={`${settings.appleSaturation.toFixed(2)}×`} disabled={coverStatistics} onChange={(value) => update("appleSaturation", value)} onReset={() => update("appleSaturation", DEFAULT_AMBIENT_SETTINGS.appleSaturation)} />
                <RangeControl label="Darkness" value={settings.appleDarkness} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleDarkness} min={0} max={0.8} step={0.01} displayValue={percent(settings.appleDarkness)} disabled={coverStatistics} onChange={(value) => update("appleDarkness", value)} onReset={() => update("appleDarkness", DEFAULT_AMBIENT_SETTINGS.appleDarkness)} />
                <RangeControl label="Twist strength" value={settings.appleTwistAngle} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleTwistAngle} min={-4} max={-1.5} step={0.05} displayValue={`${settings.appleTwistAngle.toFixed(2)} rad`} onChange={(value) => update("appleTwistAngle", value)} onReset={() => update("appleTwistAngle", DEFAULT_AMBIENT_SETTINGS.appleTwistAngle)} />
                <RangeControl label="Twist radius" value={settings.appleTwistRadius} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleTwistRadius} min={0.25} max={0.8} step={0.01} displayValue={percent(settings.appleTwistRadius)} onChange={(value) => update("appleTwistRadius", value)} onReset={() => update("appleTwistRadius", DEFAULT_AMBIENT_SETTINGS.appleTwistRadius)} />
                <RangeControl label="Background resolution" value={settings.appleResolution} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleResolution} min={160} max={768} step={8} displayValue={`${settings.appleResolution}px`} onChange={(value) => update("appleResolution", value)} onReset={() => update("appleResolution", DEFAULT_AMBIENT_SETTINGS.appleResolution)} />
                <RangeControl label="Ambient quality" value={settings.ambientQuality ?? 3} defaultValue={DEFAULT_AMBIENT_SETTINGS.ambientQuality ?? 3} min={0} max={3} step={1} displayValue={["Minimum", "Low", "Balanced", "High"][settings.ambientQuality ?? 3]!} onChange={(value) => update("ambientQuality", value)} onReset={() => update("ambientQuality", DEFAULT_AMBIENT_SETTINGS.ambientQuality ?? 3)} />
                <RangeControl label="Blur passes" value={settings.appleBlurIterations} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleBlurIterations} min={2} max={8} step={1} displayValue={`${Math.round(settings.appleBlurIterations)}`} onChange={(value) => update("appleBlurIterations", Math.round(value))} onReset={() => update("appleBlurIterations", DEFAULT_AMBIENT_SETTINGS.appleBlurIterations)} />
                <RangeControl label="Hue shift" value={hueShift} defaultValue={defaultHueShift} min={-0.6} max={0.6} step={0.02} displayValue={`${Math.round((hueShift * 180) / Math.PI)}°`} disabled={coverStatistics} onChange={(value) => update(hueSetting, value)} onReset={() => update(hueSetting, defaultHueShift)} />
                <RangeControl label="Blob size" value={settings.appleBlobScale} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleBlobScale} min={0.6} max={1.6} step={0.05} displayValue={`${settings.appleBlobScale.toFixed(2)}×`} onChange={(value) => update("appleBlobScale", value)} onReset={() => update("appleBlobScale", DEFAULT_AMBIENT_SETTINGS.appleBlobScale)} />
                <RangeControl label="Motion speed" value={settings.appleMotionSpeed} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleMotionSpeed} min={0.3} max={2.5} step={0.05} displayValue={`${settings.appleMotionSpeed.toFixed(2)}×`} onChange={(value) => update("appleMotionSpeed", value)} onReset={() => update("appleMotionSpeed", DEFAULT_AMBIENT_SETTINGS.appleMotionSpeed)} />
                <RangeControl label="Dither strength" value={settings.appleDitherStrength ?? 0.6} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleDitherStrength ?? 0.6} min={0} max={1.5} step={0.05} displayValue={`${(settings.appleDitherStrength ?? 0.6).toFixed(2)} LSB`} onChange={(value) => update("appleDitherStrength", value)} onReset={() => update("appleDitherStrength", DEFAULT_AMBIENT_SETTINGS.appleDitherStrength ?? 0.6)} />
                <label className="flex items-center justify-between gap-3 text-sm text-fg">Dither off <Switch checked={settings.appleDitherOff ?? false} onCheckedChange={on => update("appleDitherOff", on)} aria-label="Dither off" /></label>
              </div>
            </div>
          )}

          {settings.renderer === "apple" && (
            <div className="rounded-2xl border border-white/10 bg-white/[0.05] p-3.5">
              <div className="mb-3">
                <p className="text-sm font-semibold text-fg">Beat reaction</p>
                <p className="text-xs text-soft">
                  Kick hits deepen and expand every color region together.
                </p>
              </div>
              <div className="space-y-3">
                <RangeControl label="Reaction amount" value={settings.appleReaction} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleReaction} min={0} max={1.5} step={0.05} displayValue={`${settings.appleReaction.toFixed(2)}×`} onChange={(value) => update("appleReaction", value)} onReset={() => update("appleReaction", DEFAULT_AMBIENT_SETTINGS.appleReaction)} />
                <RangeControl label="Kick pulse" value={settings.appleKickPulseAmount} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleKickPulseAmount} min={0} max={2} step={0.05} displayValue={`${settings.appleKickPulseAmount.toFixed(2)}×`} onChange={(value) => update("appleKickPulseAmount", value)} onReset={() => update("appleKickPulseAmount", DEFAULT_AMBIENT_SETTINGS.appleKickPulseAmount)} />
                <RangeControl label="Reaction smoothing" value={settings.appleSmoothing} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleSmoothing} min={0.2} max={2} step={0.05} displayValue={`${settings.appleSmoothing.toFixed(2)}×`} onChange={(value) => update("appleSmoothing", value)} onReset={() => update("appleSmoothing", DEFAULT_AMBIENT_SETTINGS.appleSmoothing)} />
                <RangeControl label="Reaction darkness" value={settings.appleReactionDarkness ?? 0.07} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleReactionDarkness ?? 0.07} min={0} max={0.30} step={0.005} displayValue={percent(settings.appleReactionDarkness ?? 0.07)} onChange={(value) => update("appleReactionDarkness", value)} onReset={() => update("appleReactionDarkness", DEFAULT_AMBIENT_SETTINGS.appleReactionDarkness ?? 0.07)} />
                <RangeControl label="Expansion amount" value={settings.appleExpansionAmount ?? 0.085} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleExpansionAmount ?? 0.085} min={0} max={0.20} step={0.005} displayValue={percent(settings.appleExpansionAmount ?? 0.085)} onChange={(value) => update("appleExpansionAmount", value)} onReset={() => update("appleExpansionAmount", DEFAULT_AMBIENT_SETTINGS.appleExpansionAmount ?? 0.085)} />
                <RangeControl label="Attack ms" value={settings.appleAttackMs ?? 50} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleAttackMs ?? 50} min={20} max={100} step={5} displayValue={`${Math.round(settings.appleAttackMs ?? 50)} ms`} onChange={(value) => update("appleAttackMs", value)} onReset={() => update("appleAttackMs", DEFAULT_AMBIENT_SETTINGS.appleAttackMs ?? 50)} />
                <RangeControl label="Release ms" value={settings.appleReleaseMs ?? 400} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleReleaseMs ?? 400} min={250} max={700} step={10} displayValue={`${Math.round(settings.appleReleaseMs ?? 400)} ms`} onChange={(value) => update("appleReleaseMs", value)} onReset={() => update("appleReleaseMs", DEFAULT_AMBIENT_SETTINGS.appleReleaseMs ?? 400)} />
                <RangeControl label="Beat lookahead (ms)" value={settings.appleLookaheadMs} defaultValue={DEFAULT_AMBIENT_SETTINGS.appleLookaheadMs} min={-150} max={250} step={1} displayValue={`${Math.round(settings.appleLookaheadMs)} ms`} onChange={(value) => update("appleLookaheadMs", value)} onReset={() => update("appleLookaheadMs", DEFAULT_AMBIENT_SETTINGS.appleLookaheadMs)} />
                {debugAvailable && <>
                  <a href="/beat-proof" target="_blank" rel="noreferrer" className="text-sm underline">Open beat sync calibration</a>
                  <label className="flex items-center justify-between gap-3 text-sm text-fg">Exaggerate beat x5 <Switch checked={settings.debugBeatExaggerate ?? false} onCheckedChange={on => update("debugBeatExaggerate", on)} aria-label="Exaggerate beat x5" /></label>
                  <label className="flex items-center justify-between gap-3 text-sm text-fg">Show reaction difference <Switch checked={settings.debugReactionDifference ?? false} onCheckedChange={on => update("debugReactionDifference", on)} aria-label="Show reaction difference" /></label>
                  <label className="flex items-center justify-between gap-3 text-sm text-fg">Beat reaction diagnostics <Switch checked={settings.debugBeatDiagnostics ?? false} onCheckedChange={on => update("debugBeatDiagnostics", on)} aria-label="Beat reaction diagnostics" /></label>
                </>}
              </div>
            </div>
          )}

          <div inert={settings.renderer === "apple"} className={settings.renderer === "apple" ? "space-y-5 opacity-45" : "space-y-5"}>
          <div className="rounded-2xl border border-white/10 bg-white/[0.05] p-3.5">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-fg">Shadow shape</p>
                <p className="text-xs text-soft">Control the edge mood and focus.</p>
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-soft">
                <Switch
                  checked={settings.vignetteEnabled}
                  onCheckedChange={on => update("vignetteEnabled", on)}
                  aria-label="Vignette enabled"
                />
                Enabled
              </label>
            </div>

            <div className="space-y-3">
              <RangeControl label="Shadow position — horizontal" value={settings.vignetteCenterX} defaultValue={DEFAULT_AMBIENT_SETTINGS.vignetteCenterX} min={0} max={1} step={0.01} displayValue={position(settings.vignetteCenterX)} onChange={(value) => update("vignetteCenterX", value)} onReset={() => update("vignetteCenterX", DEFAULT_AMBIENT_SETTINGS.vignetteCenterX)} disabled={!settings.vignetteEnabled} />
              <RangeControl label="Shadow position — vertical" value={settings.vignetteCenterY} defaultValue={DEFAULT_AMBIENT_SETTINGS.vignetteCenterY} min={0} max={1} step={0.01} displayValue={position(settings.vignetteCenterY)} onChange={(value) => update("vignetteCenterY", value)} onReset={() => update("vignetteCenterY", DEFAULT_AMBIENT_SETTINGS.vignetteCenterY)} disabled={!settings.vignetteEnabled} />
              <RangeControl label="Shadow start radius" value={settings.vignetteStartRadius} defaultValue={DEFAULT_AMBIENT_SETTINGS.vignetteStartRadius} min={0} max={1} step={0.01} displayValue={percent(settings.vignetteStartRadius)} onChange={(value) => update("vignetteStartRadius", value)} onReset={() => update("vignetteStartRadius", DEFAULT_AMBIENT_SETTINGS.vignetteStartRadius)} disabled={!settings.vignetteEnabled} />
              <RangeControl label="Shadow darkness" value={settings.vignetteStrength} defaultValue={DEFAULT_AMBIENT_SETTINGS.vignetteStrength} min={0} max={1} step={0.01} displayValue={percent(settings.vignetteStrength)} onChange={(value) => update("vignetteStrength", value)} onReset={() => update("vignetteStrength", DEFAULT_AMBIENT_SETTINGS.vignetteStrength)} disabled={!settings.vignetteEnabled} />
              <RangeControl label="Shadow width" value={settings.vignetteRadiusX} defaultValue={DEFAULT_AMBIENT_SETTINGS.vignetteRadiusX} min={0.25} max={1} step={0.01} displayValue={position(settings.vignetteRadiusX)} onChange={(value) => update("vignetteRadiusX", value)} onReset={() => update("vignetteRadiusX", DEFAULT_AMBIENT_SETTINGS.vignetteRadiusX)} disabled={!settings.vignetteEnabled} />
              <RangeControl label="Shadow height" value={settings.vignetteRadiusY} defaultValue={DEFAULT_AMBIENT_SETTINGS.vignetteRadiusY} min={0.25} max={1} step={0.01} displayValue={position(settings.vignetteRadiusY)} onChange={(value) => update("vignetteRadiusY", value)} onReset={() => update("vignetteRadiusY", DEFAULT_AMBIENT_SETTINGS.vignetteRadiusY)} disabled={!settings.vignetteEnabled} />
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/[0.05] p-3.5">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-fg">Poster tone</p>
                <p className="text-xs text-soft">Which way the beat bloom goes.</p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => update("posterTone", DEFAULT_AMBIENT_SETTINGS.posterTone)}
                disabled={settings.posterTone === DEFAULT_AMBIENT_SETTINGS.posterTone}
                aria-label="Reset poster tone"
                title="Reset poster tone"
                className="mb-0.5 shrink-0 text-faint hover:text-marigold"
              >
                <ResetIcon />
              </Button>
            </div>
            <Segmented<PosterTone> aria-label="Poster tone" value={settings.posterTone} onValueChange={value => update("posterTone", value)}
              options={[{ value: "auto", label: "Auto" }, { value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} />
            <p className="mt-2 text-[11px] leading-snug text-soft">
              {settings.posterTone === "light"
                ? "Bloom darkens and richens the reactive zone."
                : settings.posterTone === "dark"
                  ? "Bloom lightens and opens the reactive zone."
                  : "Bloom follows the poster: dark posters open, light posters deepen."}
            </p>
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/[0.05] p-3.5">
            <div className="mb-3">
              <p className="text-sm font-semibold text-fg">Color movement</p>
              <p className="text-xs text-soft">Tune softness, spacing, and flow.</p>
            </div>
            <div className="space-y-3">
              <RangeControl label="Color zone softness" value={settings.siteSigma} defaultValue={DEFAULT_AMBIENT_SETTINGS.siteSigma} min={0.05} max={0.5} step={0.01} displayValue={settings.siteSigma.toFixed(2)} onChange={(value) => update("siteSigma", value)} onReset={() => update("siteSigma", DEFAULT_AMBIENT_SETTINGS.siteSigma)} />
              <RangeControl label="Color site spread" value={settings.siteSpread} defaultValue={DEFAULT_AMBIENT_SETTINGS.siteSpread} min={0.2} max={0.94} step={0.01} displayValue={position(settings.siteSpread)} onChange={(value) => update("siteSpread", value)} onReset={() => update("siteSpread", DEFAULT_AMBIENT_SETTINGS.siteSpread)} />
              <RangeControl label="Color movement speed" value={settings.siteDriftSpeed} defaultValue={DEFAULT_AMBIENT_SETTINGS.siteDriftSpeed} min={0} max={3} step={0.05} displayValue={`${settings.siteDriftSpeed.toFixed(2)}×`} onChange={(value) => update("siteDriftSpeed", value)} onReset={() => update("siteDriftSpeed", DEFAULT_AMBIENT_SETTINGS.siteDriftSpeed)} />
            </div>
          </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default memo(AmbientControls);
