'use client';
import {useEffect,useRef} from 'react';
import {DEFAULT_COMPOSITION,type Composition} from '../lib/composition';
import {loadCompositionAssets,prepareComposition,lyricReveal} from '../lib/compositionPaint';
import {claimHeavyPaint,readSmoothedPlayhead,subscribePreviewFrame} from '../lib/sharedPreviewScheduler';
import {isViewportCovered} from '../lib/videoSurface';
import {glowColor} from '../lib/compositionTitle';

type Props={scene:Composition;url:string;audio:React.RefObject<HTMLAudioElement|null>;trim:number;time:number;duration:number;intro:number;focus:number;exclusive?:boolean};
const sameLook=(a:Composition,b:Composition)=>a===b||(a.songId===b.songId&&a.art===b.art&&a.sections===b.sections&&a.interludes===b.interludes&&
  JSON.stringify({...a.config,layout:{...a.config.layout,titleScale:1,artistScale:1}})===JSON.stringify({...b.config,layout:{...b.config.layout,titleScale:1,artistScale:1}}));
export default function CompositionLayer({scene:latest,url,audio,trim,time,duration,intro,focus,exclusive=false}:Props){
  // Typing a name or dragging its size must not rebuild the picture.
  const look=useRef(latest);if(!sameLook(look.current,latest))look.current=latest;
  const scene=look.current,words=useRef(latest);words.current=latest;
  const retitle=useRef<(()=>void)|null>(null);
  const host=useRef<HTMLDivElement>(null),playhead=useRef(time);playhead.current=time;
  useEffect(()=>{
    const el=host.current!,frame=el.parentElement!;
    frame.style.setProperty('--artwork-tint',`rgb(${glowColor(scene.art.dominant).join(',')})`);
    let disposed=false,stop:(()=>void)|undefined,resize:ResizeObserver|undefined;
    const style=(canvas:HTMLCanvasElement)=>Object.assign(canvas.style,{position:'absolute',inset:'0',width:'100%',height:'100%'});
    loadCompositionAssets(url,scene.config.artworkSide&&scene.config.titleUnderArtwork).then(img=>{
      if(disposed)return;
      let renderer:ReturnType<typeof prepareComposition>|undefined,lastTime=NaN;
      const settled=intro+scene.config.layout.move+1;
      const bright=document.createElement('div');
      Object.assign(bright.style,{position:'absolute',inset:'0',background:'white'});
      const paint=(now=0)=>{
        const t=Math.max(0,audio.current?readSmoothedPlayhead(audio.current)-trim:playhead.current);
        if(!renderer||lastTime===t||(!exclusive&&isViewportCovered()))return;
        // A jump (seek, resize) paints at once; otherwise wait for this layer's turn.
        if(scene.config.style==='living'&&t>settled&&Math.abs(t-lastTime)<.25&&!claimHeavyPaint('artwork',now))return;
        const state=renderer.paint(t,()=>0);
        bright.style.opacity=String(state.brighten);
        // The card forms in front of the wave (z 60), then rests below the lyrics.
        renderer.artwork.style.zIndex=state.overIntro?'61':'16';
        frame.style.setProperty('--composition-reveal',String(lyricReveal(scene,t,intro)));lastTime=t;
      };
      const size=()=>{
        const width=frame.clientWidth,height=frame.clientHeight;if(!width||!height)return;
        const dpr=Math.min(2,window.devicePixelRatio||1);
        renderer?.dispose();renderer=undefined;
        const prepare=(value:Composition)=>prepareComposition(value,img,Math.round(width*dpr),Math.round(height*dpr),duration,intro,focus);
        try{renderer=prepare(scene);renderer.retitle(words.current);}
        catch(error){
          if(scene.config.style!=='living')throw error;
          console.warn('Living artwork unavailable; showing the card.',error);
          renderer=prepare({...scene,config:{...scene.config,style:'card',layout:DEFAULT_COMPOSITION.layout}});
        }
        style(renderer.artwork);style(renderer.particles);
        renderer.particles.style.mixBlendMode=renderer.additive?'screen':'normal';
        // display:contents keeps the particle blend in the same stacking context as the background.
        bright.style.zIndex='11';renderer.particles.style.zIndex='12';
        el.replaceChildren(bright,renderer.particles,renderer.artwork);
        frame.style.setProperty('--composition-scale',String(width/1920));
        lastTime=NaN;paint();
      };
      resize=new ResizeObserver(size);resize.observe(frame);size();const unsubscribe=subscribePreviewFrame('ambient',paint);
      retitle.current=()=>{renderer?.retitle(words.current);lastTime=NaN;paint();};
      stop=()=>{retitle.current=null;unsubscribe();renderer?.dispose();renderer=undefined;};
    }).catch(error=>{if(!disposed){el.textContent='Artwork unavailable';console.error(error);}});
    return ()=>{disposed=true;stop?.();resize?.disconnect();el.replaceChildren();frame.style.removeProperty('--composition-reveal');frame.style.removeProperty('--composition-scale');frame.style.removeProperty('--artwork-tint');};
  },[scene,url,audio,trim,duration,intro,focus,exclusive]);
  const {titleScale,artistScale}=latest.config.layout;
  useEffect(()=>{retitle.current?.();},[latest.title,latest.artist,titleScale,artistScale]);
  return <div ref={host} style={{display:'contents',pointerEvents:'none'}} aria-hidden/>;
}
