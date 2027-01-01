import {burstEnvelope,clamp01,randomStream,type Burst,type Composition,type Preset} from './composition';

// Every particle is a pure function of song time, so seeking and export agree.
// Sizes are sprite diameters and speeds are pixels per second at 1920x1080.
type Kind=Exclude<Preset,'none'>;
type Style={count:number;size:[number,number];speed:[number,number];life?:[number,number];falls?:boolean;wind:number;opacity:number;warm?:string};
const styles:Record<Kind,Style>={
  gold_dust:{count:104,size:[24,150],speed:[-20,-5],life:[5,10],wind:12,opacity:.95,warm:'#ffcf7a'},
  embers:{count:84,size:[42,170],speed:[-190,-70],life:[2.4,5.2],wind:26,opacity:1},
  sparks:{count:90,size:[44,120],speed:[-1250,-620],life:[.9,1.9],wind:20,opacity:1},
  fireflies:{count:34,size:[110,300],speed:[-9,4],life:[7,12],wind:5,opacity:1,warm:'#e4ff8a'},
  smoke:{count:11,size:[560,960],speed:[-46,-20],life:[8,13],wind:26,opacity:.5},
  leaves:{count:34,size:[62,230],speed:[95,170],falls:true,wind:62,opacity:.95},
  petals:{count:48,size:[46,190],speed:[70,125],falls:true,wind:48,opacity:.95},
  feathers:{count:16,size:[130,340],speed:[48,82],falls:true,wind:22,opacity:.85},
  confetti:{count:80,size:[34,120],speed:[150,280],falls:true,wind:18,opacity:.95},
  snow:{count:130,size:[18,150],speed:[60,150],falls:true,wind:34,opacity:.95},
  rain:{count:110,size:[110,360],speed:[1250,1900],falls:true,wind:-210,opacity:.85},
  stars:{count:84,size:[34,190],speed:[-2,0],life:[5,11],wind:1,opacity:1},
  bokeh:{count:30,size:[60,300],speed:[-12,-3],life:[7,13],wind:9,opacity:.5},
  grain_specks:{count:56,size:[18,90],speed:[-9,7],life:[5,10],wind:14,opacity:.8},
};
const EDGE=200,CELL=128,TAU=Math.PI*2;
const rgb=(hex:string)=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
const css=(c:number[],a=1)=>`rgba(${c.map(v=>Math.round(Math.max(0,Math.min(255,v)))).join(',')},${a})`;
const mix=(a:number[],b:number[],t:number)=>a.map((v,i)=>v+(b[i]-v)*t);
const WHITE=[255,255,255],BLACK=[0,0,0];
const lerp=(r:[number,number],t:number)=>r[0]+(r[1]-r[0])*t;

/** A round light: small hot core, coloured body, long faint falloff. */
function light(g:CanvasRenderingContext2D,core:number[],body:number[],coreSize:number,r=60){
  const fall=g.createRadialGradient(0,0,0,0,0,r);
  for(const [at,a] of [[0,1],[.12,.58],[.28,.25],[.55,.07],[1,0]] as const)fall.addColorStop(at,css(body,a));
  g.fillStyle=fall;g.fillRect(-r,-r,2*r,2*r);
  const hot=g.createRadialGradient(0,0,0,0,0,r*coreSize);hot.addColorStop(0,css(core));hot.addColorStop(.45,css(mix(core,body,.35),.9));hot.addColorStop(1,css(body,0));
  g.fillStyle=hot;g.fillRect(-r,-r,2*r,2*r);
}
/** One sprite per shape variant, colour and focus. Blur happens here, never while playing. */
function sprite(kind:Kind,color:number[],variant:number,blur:number,random:()=>number){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=CELL;
  const g=canvas.getContext('2d')!;g.translate(CELL/2,CELL/2);g.lineCap='round';
  if(blur)g.filter=`blur(${blur}px)`;
  const pale=mix(color,WHITE,.45),deep=mix(color,BLACK,.5);
  if(kind==='gold_dust')light(g,mix(color,WHITE,.75),color,.13,blur?46:56);
  else if(kind==='fireflies')light(g,mix(color,WHITE,.8),color,.1);
  else if(kind==='stars'){
    light(g,WHITE,mix(color,WHITE,.35),.09);
    if(variant===0)for(const [w,h] of [[58,1.1],[1.1,58]]){ // only some stars catch a lens flare
      const s=g.createRadialGradient(0,0,0,0,0,58);s.addColorStop(0,css(pale,.75));s.addColorStop(1,css(pale,0));g.fillStyle=s;g.beginPath();g.ellipse(0,0,w,h,0,0,TAU);g.fill();
    }
  }else if(kind==='embers'||kind==='sparks'){
    // Variant is heat: white-hot, orange, then a dull red cinder.
    const heat=[[[255,246,214],[255,168,62]],[[255,196,104],[255,98,24]],[[255,112,52],[176,30,10]]][variant];
    const body=mix(heat[1],color,.18);
    g.save();g.scale(.62,1);light(g,heat[0],body,kind==='sparks'?.1:.17,60);g.restore();
    g.fillStyle=css(heat[0],.95);g.beginPath();
    if(kind==='sparks')g.ellipse(0,0,2.1,46,0,0,TAU);
    else for(let i=0;i<9;i++){const a=i/9*TAU,r=6+random()*4.5;g.lineTo(Math.cos(a)*r*.75,Math.sin(a)*r*1.15);}
    g.fill();
  }else if(kind==='smoke'){
    g.filter='blur(9px)';
    for(let i=0;i<26;i++){
      const a=random()*TAU,far=Math.sqrt(random())*32,r=9+random()*17,x=Math.cos(a)*far,y=Math.sin(a)*far*.8;
      const puff=g.createRadialGradient(x,y,0,x,y,r),tone=mix(mix(color,[176,170,168],.72),WHITE,random()*.3);
      puff.addColorStop(0,css(tone,.2));puff.addColorStop(1,css(tone,0));g.fillStyle=puff;g.fillRect(-60,-60,120,120);
    }
  }else if(kind==='petals'){
    const lit=g.createLinearGradient(-34,14,34,-16);lit.addColorStop(0,css(mix(deep,color,.45)));lit.addColorStop(.45,css(color));lit.addColorStop(1,css(mix(color,WHITE,.6)));
    g.fillStyle=lit;g.beginPath();g.moveTo(-38,8);
    if(variant===0){g.bezierCurveTo(-28,-26,12,-36,36,-16);g.quadraticCurveTo(29,-7,39,3);g.bezierCurveTo(22,28,-18,30,-38,8);}
    else if(variant===1){g.bezierCurveTo(-18,-34,26,-30,38,-4);g.bezierCurveTo(30,20,-14,22,-38,8);}
    else{g.bezierCurveTo(-24,-12,10,-22,38,-12);g.bezierCurveTo(26,6,-10,20,-38,8);}
    g.fill();g.globalCompositeOperation='source-atop';g.strokeStyle=css(mix(color,WHITE,.75),.28);g.lineWidth=1;
    for(let i=-2;i<=2;i++){g.beginPath();g.moveTo(-36,8);g.quadraticCurveTo(0,i*9,36,i*9-6);g.stroke();}
  }else if(kind==='leaves'){
    const lit=g.createLinearGradient(-30,-30,30,30);lit.addColorStop(0,css(mix(color,WHITE,.28)));lit.addColorStop(.5,css(color));lit.addColorStop(1,css(deep));
    g.fillStyle=lit;g.beginPath();
    if(variant===0){ // five-lobed maple
      const tips=[[-90,50],[-38,48],[16,34],[164,34],[218,48]];
      tips.forEach(([deg,len],i)=>{const a=deg*Math.PI/180,n=tips[(i+1)%5],b=((deg+(n[0]<deg?n[0]+360:n[0]))/2)*Math.PI/180,s=.16;
        if(!i)g.moveTo(Math.cos(a)*len,Math.sin(a)*len);else g.lineTo(Math.cos(a-s)*len*.7,Math.sin(a-s)*len*.7),g.lineTo(Math.cos(a)*len,Math.sin(a)*len);
        g.lineTo(Math.cos(a+s)*len*.7,Math.sin(a+s)*len*.7);const inner=i===2?10:18;g.lineTo(Math.cos(b)*inner,Math.sin(b)*inner);});
    }else{const w=variant===1?19:13;g.moveTo(0,-48);g.bezierCurveTo(w*1.5,-28,w*1.3,16,0,40);g.bezierCurveTo(-w*1.5,16,-w*1.2,-26,0,-48);}
    g.closePath();g.fill();g.strokeStyle=css(mix(color,WHITE,.4),.55);g.lineWidth=1.3;g.beginPath();g.moveTo(0,54);g.quadraticCurveTo(3,20,0,-44);
    if(variant===0)for(const deg of [-38,16,164,218]){const a=deg*Math.PI/180;g.moveTo(0,12);g.lineTo(Math.cos(a)*34,Math.sin(a)*34);}
    else for(let y=-26;y<30;y+=11){g.moveTo(0,y+6);g.lineTo(11,y-4);g.moveTo(0,y+6);g.lineTo(-11,y-4);}
    g.stroke();
  }else if(kind==='feathers'){
    const tone=mix(color,WHITE,.72);g.rotate(.12*(variant-1));
    for(let y=-50;y<34;y+=1.4){
      const u=(y+50)/84,w=Math.sin(Math.PI*Math.pow(u,.72))*(13+variant*2)+1,gap=random()<.05;if(gap)continue;
      for(const side of [-1,1]){g.strokeStyle=css(mix(tone,color,random()*.35),.2+.34*random());g.lineWidth=1.2;g.beginPath();g.moveTo(Math.sin(y*.03)*3,y);g.quadraticCurveTo(side*w*.6,y-2,side*w*(.85+.25*random()),y-9);g.stroke();}
    }
    g.strokeStyle=css(WHITE,.8);g.lineWidth=1.3;g.beginPath();for(let y=-48;y<=56;y+=8)g.lineTo(Math.sin(y*.03)*3,y);g.stroke();
  }else if(kind==='confetti'){
    const foil=g.createLinearGradient(-26,-20,26,20);foil.addColorStop(0,css(deep));foil.addColorStop(.42,css(color));foil.addColorStop(.55,css(mix(color,WHITE,.8)));foil.addColorStop(.7,css(color));foil.addColorStop(1,css(mix(color,BLACK,.3)));
    g.fillStyle=foil;if(variant===2){g.beginPath();g.ellipse(0,0,24,24,0,0,TAU);g.fill();}else g.fillRect(-(variant?14:24),-(variant?34:17),variant?28:48,variant?68:34);
  }else if(kind==='snow'){
    // Clumped crystals, not a perfect disc.
    const tone=mix(color,WHITE,.8);
    for(let i=0;i<11;i++){const a=random()*TAU,far=i?random()*17:0,r=13+random()*13,x=Math.cos(a)*far,y=Math.sin(a)*far,s=g.createRadialGradient(x,y,0,x,y,r);
      s.addColorStop(0,css(tone,.5));s.addColorStop(.5,css(tone,.24));s.addColorStop(1,css(tone,0));g.fillStyle=s;g.fillRect(-60,-60,120,120);}
  }else if(kind==='rain'){
    const tone=mix(color,WHITE,.55),fall=g.createLinearGradient(0,-60,0,60);fall.addColorStop(0,css(tone,0));fall.addColorStop(.75,css(tone,.55));fall.addColorStop(.96,css(WHITE,.95));fall.addColorStop(1,css(WHITE,0));
    g.fillStyle=fall;g.beginPath();g.moveTo(0,-60);g.lineTo(1.5+variant*.4,50);g.ellipse(0,52,1.5+variant*.4,7,0,0,Math.PI);g.closePath();g.fill();
  }else if(kind==='bokeh'){
    // A lens disc is flat with a brighter rim; older lenses show their blades.
    const path=()=>{g.beginPath();if(variant===2)for(let i=0;i<7;i++)g.lineTo(Math.cos(i/7*TAU)*46,Math.sin(i/7*TAU)*46);else g.arc(0,0,46,0,TAU);g.closePath();};
    const disc=g.createRadialGradient(8,-8,0,0,0,47);disc.addColorStop(0,css(color,.3));disc.addColorStop(.72,css(color,.42));disc.addColorStop(1,css(pale,.62));
    g.fillStyle=disc;path();g.fill();g.strokeStyle=css(pale,.55);g.lineWidth=1.6;path();g.stroke();
  }else{ // grain_specks: dust flakes and the odd fibre caught in the light
    const tone=mix(color,WHITE,.4);g.fillStyle=g.strokeStyle=css(tone,.9);
    if(variant===2){g.lineWidth=1.8;g.beginPath();g.moveTo(-36,10);g.bezierCurveTo(-14,-24,8,26,38,-8);g.stroke();}
    else{g.beginPath();for(let i=0;i<8;i++){const a=i/8*TAU,r=9+random()*13;g.lineTo(Math.cos(a)*r*(variant?1.3:1),Math.sin(a)*r);}g.closePath();g.fill();}
  }
  return canvas;
}

/** Wind shared by everything on screen: gusts come from its integral, so paths stay smooth. */
const gust=(t:number)=>t-1.1*Math.cos(.41*t)-.42*Math.cos(.93*t+1.3);
const smooth=(a:number,b:number,x:number)=>{const v=clamp01((x-a)/(b-a));return v*v*(3-2*v);};

export function prepareParticles(scene:Composition,bursts:Burst[]){
  const e=scene.config.elements,preset=e.preset==='auto'?scene.art.suggestion:e.preset;
  if(!e.enabled||preset==='none')return ()=>0;
  const kind:Kind=preset,style=styles[kind],rand=randomStream(scene.songId+'/particles/'+kind);
  const limit=Math.min(150,e.maxCount),count=Math.min(limit,Math.ceil(style.count*Math.max(1,e.finalChorusBoost)));
  const accents=(kind==='confetti'&&scene.art.accents.length<3?[...scene.art.accents,'#f4c95d','#f5f1ea']:scene.art.accents).map(rgb);
  const colors=accents.map(c=>style.warm?mix(c,rgb(style.warm),.6):kind==='feathers'||kind==='snow'||kind==='rain'?mix(c,WHITE,.45):c);
  // [colour][variant][focus]; heat colours are shared, so embers need a single row.
  const focus=kind==='smoke'?[0]:[0,2.2,6],rows=kind==='embers'||kind==='sparks'?colors.slice(0,1):colors;
  const sprites=rows.map(c=>[0,1,2].map(v=>focus.map(blur=>sprite(kind,c,v,blur,rand))));
  const hot=kind==='embers'||kind==='sparks',tumbles=kind==='leaves'||kind==='petals'||kind==='confetti';
  const slots=Array.from({length:count},(_,i)=>{
    // Depth: mostly distant and small, a few close. Only the middle distance is in focus.
    const z=rand()**1.7,off=Math.abs(z-.42),speed=lerp(style.speed,rand())*(style.falls?.62+.85*z:.8+.4*z);
    return {x:rand(),y:rand(),z,speed,phase:rand()*TAU,wobble:.6+rand()*.9,turn:(rand()-.5)*2,
      d:lerp(style.size,z**1.5*.8+rand()*.2),life:style.falls?(1080+2*EDGE)/speed:lerp(style.life!,rand()),delay:rand()*2.1,rank:i/style.count,
      alpha:style.opacity*(z>.8?.5:.62+.38*rand()),row:Math.floor(rand()*rows.length),variant:Math.floor(rand()*3),blur:focus.length<2?0:off<.3?0:off<.42?1:2};
  }).sort((a,b)=>a.z-b.z);
  type Slot=typeof slots[number];
  const wrap=(v:number)=>((v+EDGE)%(1920+2*EDGE)+(1920+2*EDGE))%(1920+2*EDGE)-EDGE;
  /** Offset from the birth point after `life` seconds. */
  function travel(p:Slot,born:number,life:number):[number,number]{
    const blown=style.wind*(.5+p.z)*(gust(born+life)-gust(born)),w=p.wobble,s=Math.sin,q=p.phase;
    if(kind==='embers')return [blown+(10+26*life)*s(w*2.1*life+q)+7*s(w*6.3*life+2*q),p.speed*life*(1-.07*life)+9*s(w*4.4*life+q)];
    if(kind==='sparks')return [p.turn*430*life*(1-.16*life)+blown,p.speed*life+620*life*life];
    if(kind==='fireflies')return [blown+74*s(w*.62*life+q)+30*s(w*1.7*life+2*q),46*s(w*.83*life+2.4*q)+18*s(w*2.1*life+q)];
    if(kind==='feathers')return [blown+118*s(w*1.05*life+q),p.speed*life+26*Math.cos(2*w*1.05*life+2*q)];
    if(kind==='leaves'||kind==='petals')return [blown+(34+34*p.z)*s(w*1.35*life+q)+12*s(w*3.1*life),p.speed*life+10*Math.cos(2*w*1.35*life+2*q)];
    if(kind==='rain')return [style.wind*life*p.speed/1500,p.speed*life];
    return [blown+(kind==='snow'?15+20*p.z:kind==='confetti'?20:13)*s(w*(kind==='snow'?1.1:.7)*life+q)+5*s(w*2.3*life+2*q),p.speed*life+(style.falls?0:9*s(w*.5*life+q))];
  }
  return (g:CanvasRenderingContext2D,t:number)=>{
    let drawn=0;
    // Neighbouring choruses overlap: one taper finishes while the next ramps in.
    for(const burst of bursts){
      const envelope=burstEnvelope(t,burst,scene.config);
      if(!envelope)continue;
      const start=burst.start-(burst.chorus?e.lead:0),age=t-start;
      for(const p of slots){
        if(drawn>=limit)break;
        const generation=Math.floor((Math.min(t,burst.end-1e-8)-start-p.delay)/p.life);
        if(generation<0)continue;
        const born=start+p.delay+generation*p.life,life=t-born,u=life/p.life;
        if(u>=1||p.rank>=burst.gain*clamp01((born-start+.45)/e.rampIn))continue;
        const [dx,dy]=travel(p,born,life),again=(p.x+generation*.618)%1,row=(p.y+generation*.382)%1;
        let x=wrap(again*(1920+2*EDGE)-EDGE+dx),y=style.falls?dy-EDGE:row*1180-50+dy;
        if(kind==='embers')y=420+row*760+dy;
        else if(kind==='smoke')y=620+row*620+dy;
        else if(kind==='sparks'){ // struck from a few points, a new one each time
          const strike=Math.floor(p.phase*3)+generation*5;x=900+((strike*.618)%1)*980+dx;y=1110+dy;
        }
        let alpha=p.alpha,rotation=0,sx=1,sy=1,size=p.d,variant=p.variant;
        const breathe=style.falls?1:Math.min(1,u/.14,(1-u)/.24);
        if(hot){
          const next=travel(p,born,life+.02),vx=next[0]-dx,vy=next[1]-dy,fast=Math.hypot(vx,vy)/.02;
          rotation=Math.atan2(vy,vx)+Math.PI/2;variant=u<(kind==='sparks'?.4:.22)?0:u<.68?1:2;
          sy=kind==='sparks'?.5+fast/620:1+fast/420;size*=1-.55*u;
          alpha*=Math.min(1,u/.06)*(1-u)**.6*(.72+.28*Math.sin(p.phase+life*(9+7*p.wobble))*Math.sin(life*5.3+p.phase));
        }else if(kind==='gold_dust'){
          // A flake flashes when its face turns to the light and is faint otherwise.
          alpha*=breathe*(.34+.66*Math.max(0,Math.sin(life*p.wobble*1.9+p.phase))**4);
        }else if(kind==='stars'){alpha*=breathe*(.5+.32*Math.sin(life*2.3*p.wobble+p.phase)+.18*Math.sin(life*5.9+p.phase*3));}
        else if(kind==='fireflies'){alpha*=breathe*(.05+.95*Math.max(0,Math.sin(life*1.25*p.wobble+p.phase))**2.4);}
        else if(kind==='smoke'){size*=.75+.6*u;rotation=p.phase+life*.07*p.turn;alpha*=smooth(0,.3,u)*(1-smooth(.5,1,u));}
        else if(kind==='rain')rotation=Math.atan2(-style.wind/1500,1);
        else if(kind==='feathers'){rotation=1.35+.62*Math.cos(p.wobble*1.05*life+p.phase);sx=.72+.28*Math.sin(life*.9+p.phase);}
        else if(tumbles){
          const flip=Math.cos(life*(kind==='confetti'?5.2:1.5)*p.wobble+p.phase);
          rotation=p.phase+life*p.turn*(kind==='confetti'?2.4:.8)+.35*Math.sin(p.wobble*1.35*life+p.phase);
          sy=Math.sign(flip||1)*Math.max(.1,Math.abs(flip));alpha*=.6+.4*Math.abs(flip); // edge-on faces catch less light
        }else{rotation=kind==='grain_specks'||kind==='snow'?p.phase+life*.35*p.turn:0;alpha*=breathe*(kind==='bokeh'?.75+.25*Math.sin(life*.8+p.phase):1);}
        // Thin out behind the lyrics, without a visible line.
        alpha*=envelope*(1-.68*smooth(40,200,x)*(1-smooth(820,1060,x)));
        if(alpha<.004||y<-EDGE*1.6||y>1080+EDGE*1.6)continue;
        g.globalAlpha=Math.min(1,alpha);
        const image=sprites[p.row][variant][p.blur];
        if(rotation||sx!==1||sy!==1){g.save();g.translate(x,y);if(rotation)g.rotate(rotation);g.scale(sx,sy);g.drawImage(image,-size/2,-size/2,size,size);g.restore();}
        else g.drawImage(image,x-size/2,y-size/2,size,size);
        drawn++;
      }
      if(kind==='stars'&&age>2&&t<burst.end){
        const pass=Math.floor((age-2)/8.3),flight=(age-2)%8.3,at=flight/.75;
        if(at<1){
          const x=1000+(pass*.37%1)*420+at*560,y=70+(pass*.61%1)*200+at*230,tail=150*Math.sin(Math.PI*at);
          const line=g.createLinearGradient(x-tail*.92,y-tail*.38,x,y);line.addColorStop(0,'rgba(255,255,255,0)');line.addColorStop(1,'#fff');
          g.globalAlpha=Math.sin(Math.PI*at)*envelope*.85;g.strokeStyle=line;g.lineWidth=2;g.beginPath();g.moveTo(x-tail*.92,y-tail*.38);g.lineTo(x,y);g.stroke();drawn++;
        }
      }
    }
    g.globalAlpha=1;return drawn;
  };
}
