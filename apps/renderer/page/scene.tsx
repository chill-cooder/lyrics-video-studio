// Export-only host. Live preview components are compiled unchanged, except for
// narrowly checked offline adapters in build.mjs.
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { prepareExportArtworkIntro } from './source/lib/artworkIntroExport';
import {loadCompositionAssets,prepareComposition,lyricReveal} from './source/lib/compositionPaint';
import CleanFullscreenOverlay from './source/components/CleanFullscreenOverlay';
import { BACKGROUND_GRAIN_GLSL, BACKGROUND_GRAIN_SIZE, backgroundGrainPixels } from './source/lib/backgroundSmoothing';

declare const window: any;
const job = window.__job;
// Same immutable tile, strength and blend equation as the live background.
window.__backgroundGrain = { size: BACKGROUND_GRAIN_SIZE, pixels: backgroundGrainPixels(), glsl: BACKGROUND_GRAIN_GLSL };

function ExportScene() {
  const [time, setTime] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  const ambient = useRef(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
    if (job.introDuration) window.__artworkIntro = await prepareExportArtworkIntro(job.introDuration, job.width, job.height);
    if(job.composition?.config.enabled){
      const scene=job.composition, image=await loadCompositionAssets('./poster',scene.config.artworkSide && scene.config.titleUnderArtwork);
      window.__composition=prepareComposition(scene,image,job.width,job.height,job.duration,job.introDuration??0,Math.max(.3,Math.min(.6,(job.lyricSettings.activeLinePosition??50)/100)));
    }
    if (cancelled) return;
    window.__scene = {
      ready:true,
      capabilities: { wordHighlighting: 1, sustainedEffects: 1, artworkIntro: 1, livingArtwork: 1 },
      step(t:number) {
        window.__artworkIntro?.step(t);
        if(window.__composition){
          window.__compositionFrame=window.__composition.paint(t,window.__clock.realNow);
          document.documentElement.style.setProperty('--composition-reveal',String(lyricReveal(job.composition,t,job.introDuration??0)));
        }
        window.__songtime = job.trimStart + t;
        flushSync(() => setTime(t));
        flushSync(() => window.__clock.step(t * 1000));
      },
    };
    })().catch(error => { window.__sceneError = error.message; });
    return () => { cancelled = true; };
  }, []);
  return <>
    <audio ref={audio} />
    <CleanFullscreenOverlay posterColors={job.posterColors} backgroundUrl={null}
      posterUrl="./poster" composition={job.composition} offlineComposition ambientSettings={job.ambientSettings}
      visualizerSettings={job.visualizerSettings} beatAnalysis={job.analysis}
      audioRef={audio} ambientRef={ambient} syncedLyrics={job.lines}
      lyricSettings={job.lyricSettings} isPlaying={false} currentTime={time}
      duration={job.duration} onTogglePlay={()=>{}} onClose={()=>{}}
      hasAudio previewQuality="1080p" trimStartSec={job.trimStart}
      hiddenLayers={job.hiddenLayers} introAvailable={false} />
  </>;
}
createRoot(document.getElementById('root')!).render(<ExportScene/>);
