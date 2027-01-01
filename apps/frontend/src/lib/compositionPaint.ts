import {clamp01,randomStream,scheduleBursts,type Composition} from './composition';
import {prepareParticles} from './compositionParticles';
import {prepareLiving} from './compositionLiving';
import {prepareTitle} from './compositionTitle';

const W=1920,H=1080;
function moveEase(x:number){
  // Invert the x component of cubic-bezier(.65,0,.35,1).
  let lo=0,hi=1;
  for(let i=0;i<18;i++){const u=(lo+hi)/2,v=1-u;if(3*v*v*u*.65+3*v*u*u*.35+u*u*u<x)lo=u;else hi=u;}
  const u=(lo+hi)/2;return x<=0?0:x>=1?1:u*u*(3-2*u);
}
/** Position of an underdamped spring released at rest: a pure function of time.
 * The last tenth blends out the sub-pixel remainder so the artwork truly rests. */
export function springMove(seconds:number,window:number,spring:{frequency:number;damping:number}){
  if(seconds<=0)return 0;
  if(seconds>=window)return 1;
  const {frequency:w,damping:z}=spring,d=w*Math.sqrt(1-z*z);
  const offset=Math.exp(-z*w*seconds)*(Math.cos(d*seconds)+z*w/d*Math.sin(d*seconds));
  return 1-offset*Math.min(1,(1-seconds/window)/.1);
}
/** Older frozen projects have no handoff and start everything after the intro. */
function moments(layout:Composition['config']['layout'],intro:number){
  const h=layout.handoff;
  return h?{appear:intro*h.appear,sharp:intro*h.sharp,glide:intro*h.glide}:{appear:intro,sharp:intro+.27,glide:intro};
}
export function lyricReveal(scene:Composition,t:number,intro:number){
  const l=scene.config.layout,start=Math.max(intro,moments(l,intro).glide+l.lyricDelay);
  return scene.config.artworkSide?clamp01((t-start)/l.lyricFade):1;
}
function canvas(w:number,h:number){const c=document.createElement('canvas');c.width=w;c.height=h;return c;}
export async function loadCompositionAssets(url:string,needFonts:boolean){
  const image=new Image();image.src=url;
  const faces=needFonts?['600 34px "Composition Title"']:[];
  await Promise.all([image.decode(),...faces.map(async font=>{try{if((await document.fonts.load(font)).length)return;}catch{}throw Error('Composition font did not load: '+font);})]);
  return image;
}
export function prepareComposition(scene:Composition,image:HTMLImageElement,width:number,height:number,duration:number,intro:number,focus=.5){
  const config=scene.config,layout=config.layout,size=layout.size;
  const artwork=canvas(width,height),particles=canvas(width,height);
  const g=artwork.getContext('2d')!,pg=particles.getContext('2d')!;
  g.setTransform(width/W,0,0,height/H,0,0);pg.setTransform(width/W,0,0,height/H,0,0);
  let words=scene;
  const makeTitle=()=>words.config.titleUnderArtwork&&config.artworkSide?prepareTitle(words,size+40,height/H):null;
  let title=makeTitle();
  const living=config.artworkSide&&config.style==='living'?prepareLiving(scene,image,size,size*height/H):null;
  const when=moments(layout,intro),scratch=layout.handoff?canvas(width,height):null,sg=scratch?.getContext('2d');
  const settled=when.glide+layout.move,bursts=scheduleBursts(scene.sections,duration,settled,config,scene.interludes);
  const paintParticles=prepareParticles(scene,bursts);
  const random=randomStream(scene.songId+'/streak'),s=config.streak,passes:number[]=[];
  for(let t=settled;t<duration;){t+=s.intervalMin+(s.intervalMax-s.intervalMin)*random();passes.push(t);}
  const sourceSize=Math.min(image.naturalWidth,image.naturalHeight);
  const finalX=W*(1-layout.right)-size,safe=H*layout.safe;
  const finalY=Math.max(safe,Math.min(H-safe-size-(title?112:0),H*focus-size/2-layout.lift));
  let previousParticle=false;
  function paint(t:number,now:()=>number){
    let at=now();
    const delta=t-when.glide;
    // Ease from a large, soft image to the sharp card as the wave lets it go.
    const forming=clamp01((t-when.appear)/Math.max(.001,when.sharp-when.appear)),soft=layout.handoff?(1-forming)**2:0;
    const pos=layout.spring?springMove(delta,layout.move,layout.spring):moveEase(clamp01(delta/layout.move));
    const visible=config.artworkSide&&t>=when.appear;
    // The handoff swells the card around its centre; the path itself is unchanged.
    const rest=size+(H*.73-size)*(1-pos),d=rest*(1+((layout.handoff?.scale??1)-1)*soft),grow=(d-rest)/2;
    const x=finalX*pos+(W-rest)/2*(1-pos)-grow,y=finalY*pos+(H-rest)/2*(1-pos)-grow;
    g.clearRect(0,0,W,H);
    let streakMs=0,foilMs=0,titleMs=0,shadowMs=0;
    let brighten=0,pulse=1;
    if(config.chorusEmphasis.enabled)for(const chorus of scene.sections){
      const age=t-chorus.start,opt=config.chorusEmphasis;
      if(age>=0&&age<opt.seconds)pulse=Math.max(pulse,1+(opt.scale-1)*Math.sin(Math.PI*age/opt.seconds)**2);
      brighten=Math.max(brighten,opt.brighten*Math.min(clamp01(age/.6),clamp01((chorus.end+.6-t)/.6)));
    }
    if(visible){
      g.save();g.globalAlpha=layout.handoff?forming*forming*(3-2*forming):forming;
      g.translate(x+d/2,y+d/2);
      // A slight turn that unwinds on the way, so the card settles rather than slides.
      if(layout.handoff&&delta>0)g.rotate(-.035*(1-pos));
      g.scale(pulse*d/size,pulse*d/size);g.translate(-size/2,-size/2);
      // The picture leans back as if pulled through water, and its colour trails.
      const lag=layout.spring&&delta>0&&delta<layout.move?(pos-springMove(delta-.13,layout.move,layout.spring))*(finalX-(W-rest)/2)/(d/size):0;
      if(lag){g.translate(size/2,size/2);g.transform(1,0,-Math.max(-.05,Math.min(.05,lag/2600)),1,0,0);g.translate(-size/2,-size/2);}
      const zoom=config.pushIn.enabled?1+(config.pushIn.endScale-1)*clamp01(t/duration):1;
      let mark=now();
      if(living){
        living.paint(g,delta,zoom,lag*.7);
      }else{
      g.save();g.shadowBlur=38*width/W;g.shadowColor=scene.art.dominant+'49';g.shadowOffsetY=12*height/H;
      g.fillStyle=scene.art.dominant;g.beginPath();g.roundRect(0,0,size,size,layout.radius);g.fill();g.restore();shadowMs=now()-mark;
      g.beginPath();g.roundRect(0,0,size,size,layout.radius);g.clip();
      const crop=sourceSize/zoom;
      g.drawImage(image,(image.naturalWidth-crop)/2,(image.naturalHeight-crop)/2,crop,crop,0,0,size,size);
      let phase=-1;
      for(const start of passes){if(start>t)break;if(t<start+s.duration){phase=(t-start)/s.duration;break;}}
      if(config.foil.enabled){
        mark=now();g.save();g.globalCompositeOperation='screen';g.globalAlpha*=config.foil.opacity;
        const shift=phase<0?0:Math.sin(Math.PI*phase)*size*.15;
        const grad=g.createLinearGradient(-shift,0,size-shift,size);grad.addColorStop(0,'#5a7fa8');grad.addColorStop(.46,'#c7778b');grad.addColorStop(1,'#89baa1');
        g.fillStyle=grad;g.fillRect(0,0,size,size);g.restore();foilMs=now()-mark;
      }
      if(s.enabled&&phase>=0){
        mark=now();g.save();g.globalCompositeOperation='screen';g.globalAlpha*=s.opacity*Math.sin(Math.PI*phase);
        const center=(-.4+1.8*phase)*size,half=s.width*size/2,angle=s.angle*Math.PI/180;
        const grad=g.createLinearGradient(center-half*Math.cos(angle),size/2-half*Math.sin(angle),center+half*Math.cos(angle),size/2+half*Math.sin(angle));
        const colors=scene.art.accents;grad.addColorStop(0,colors[0]+'00');grad.addColorStop(.36,colors[0]);grad.addColorStop(.55,colors[1]??colors[0]);grad.addColorStop(.72,colors[2]??colors[0]);grad.addColorStop(1,(colors[2]??colors[0])+'00');
        g.fillStyle=grad;g.fillRect(0,0,size,size);g.restore();streakMs=now()-mark;
      }
      g.lineWidth=1;g.strokeStyle='rgba(255,255,255,.12)';g.beginPath();g.roundRect(.5,.5,size-1,size-1,layout.radius-.5);g.stroke();
      }
      g.restore();
      const blur=(layout.handoff?.blur??0)*soft*width/W;
      if(blur>.25&&scratch&&sg){
        sg.globalCompositeOperation='copy';sg.filter=`blur(${blur}px)`;sg.drawImage(artwork,0,0);
        g.save();g.setTransform(1,0,0,1,0,0);g.globalCompositeOperation='copy';g.drawImage(scratch,0,0);g.restore();
      }
      // As it lands, one light passes across the picture only.
      const land=layout.handoff?(delta-layout.move*.5)/1.3:-1;
      if(land>0&&land<1){
        g.save();g.globalCompositeOperation='source-atop';g.globalAlpha=.42*Math.sin(Math.PI*land);
        const cx=x+d*(-.3+1.6*land),grad=g.createLinearGradient(cx-d*.35,y,cx+d*.35,y+d);
        grad.addColorStop(0,'rgba(255,255,255,0)');grad.addColorStop(.5,'rgba(255,255,255,1)');grad.addColorStop(1,'rgba(255,255,255,0)');
        if(living&&scratch&&sg){
          // This picture melts far beyond its frame, so a plain rectangle of light would show
          // its own edges. Fade the light out in a circle before it reaches them.
          sg.save();sg.setTransform(width/W,0,0,height/H,0,0);sg.filter='none';sg.globalCompositeOperation='copy';
          sg.fillStyle=grad;sg.fillRect(x-d*.1,y-d*.1,d*1.2,d*1.2);
          const mx=x+d/2,my=y+d/2,round=sg.createRadialGradient(mx,my,d*.2,mx,my,d*.58);
          for(const [at,shade] of [[0,1],[.25,.9],[.5,.55],[.75,.17],[1,0]])round.addColorStop(at,`rgba(0,0,0,${shade})`);
          sg.globalCompositeOperation='destination-in';sg.fillStyle=round;sg.fillRect(0,0,W,H);sg.restore();
          g.setTransform(1,0,0,1,0,0);g.drawImage(scratch,0,0);
        }else{g.fillStyle=grad;g.fillRect(x-d*.1,y-d*.1,d*1.2,d*1.2);}
        g.restore();
      }
      const shown=clamp01((t-settled+.55-layout.titleDelay)/layout.titleFade);
      if(title&&shown>0){
        // Both names rest near the bottom edge, clear of the picture; larger
        // sizes grow upwards from there.
        mark=now();g.globalAlpha=shown;title.paint(g,finalX+size/2,H-36-title.height,t);g.globalAlpha=1;titleMs=now()-mark;
      }
    }
    const artMs=now()-at;at=now();
    if(previousParticle)pg.clearRect(0,0,W,H);
    const count=t>=intro?paintParticles(pg,t):0;previousParticle=count>0;
    return {artMs,shadowMs,streakMs,foilMs,titleMs,particlesMs:now()-at,count,brighten,visible,overIntro:t<intro};
  }
  return {artwork,particles,paint,
    /** Change only the song and artist name or their size; everything else keeps running. */
    retitle(next:Composition){words=next;title=makeTitle();},additive:scene.art.luminance<.5,dispose(){living?.dispose();}};
}
