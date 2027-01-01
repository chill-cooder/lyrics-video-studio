import type {Composition} from './composition';

export const DEPTH_SIZE=256;
export type LivingState={offset:[number,number];zoom:number;flow:[number,number];wander:[number,number];breath:number;effect:number;sparks:number[]};
const TAU=Math.PI*2,FOCUS=.35,SLOTS=8;
/** Artwork widths of soft bleed drawn beyond the picture on the sides and top, and below it. */
export const BLEED={side:.15,bottom:.22};

function hash(seed:number,a:number,b:number){
  let n=Math.imul(seed^Math.imul(a+1,374761393),668265263)^Math.imul(b+1,1274126177);
  n=Math.imul(n^(n>>>13),1540483477);return ((n^(n>>>15))>>>0)/4294967296;
}
const ease=(x:number)=>{const v=Math.max(0,Math.min(1,x));return v*v*(3-2*v);};

/** Everything that moves, as a pure function of seconds since the intro ended.
 * The picture starts and finishes each loop undisplaced, so it leaves the intro without a jump. */
export function livingState(scene:Composition,seconds:number):LivingState{
  const o=scene.config.living!,phase=Math.max(0,seconds)/o.loop,angle=TAU*phase,amount=o.depth*o.motion;
  const effect=o.motion>0?ease(seconds/2.5):0,turn=(phase*3)%1,sparks:number[]=[];
  const points=scene.art.sparks??[];
  if(o.sparkle>0&&effect>0&&points.length>=6){
    let seed=2166136261;for(let i=0;i<scene.songId.length;i++)seed=Math.imul(seed^scene.songId.charCodeAt(i),16777619);
    for(let slot=0;slot<Math.min(SLOTS,Math.ceil(points.length/3));slot++){
      const period=1.5+1.3*hash(seed,slot,-1),at=Math.max(0,seconds)/period+hash(seed,slot,-2),turnNumber=Math.floor(at);
      const [x,y,size]=points[Math.floor(hash(seed,slot,turnNumber)*points.length)];
      const glow=Math.sin(Math.PI*(at-turnNumber))**3*(.45+.55*hash(seed,slot+20,turnNumber));
      sparks.push(x,y,.016+.03*size*hash(seed,slot+40,turnNumber),glow*o.sparkle*effect);
    }
  }
  return {offset:[amount*.28*Math.sin(angle),-amount*(1-Math.cos(angle))],zoom:amount*.45*(1-Math.cos(angle)),
    flow:[turn,(turn+.5)%1],wander:[Math.cos(angle),Math.sin(angle)],breath:Math.sin(angle*2),effect,sparks};
}

/** Small isolated highlights: every direction around the point is darker, so strokes of lettering do not qualify. */
export function findSparks(data:ArrayLike<number>,w:number,h:number):number[][]{
  const light=new Float32Array(w*h),reach=Math.max(3,Math.round(w/96)),found:number[][]=[];
  for(let i=0;i<w*h;i++)light[i]=(.2126*data[4*i]+.7152*data[4*i+1]+.0722*data[4*i+2])/255;
  const ring=Array.from({length:12},(_,i)=>[Math.round(Math.cos(i*TAU/12)*reach),Math.round(Math.sin(i*TAU/12)*reach)]);
  for(let y=reach;y<h-reach;y++)for(let x=reach;x<w-reach;x++){
    const v=light[y*w+x];if(v<.5)continue;
    let peak=true;
    for(let dy=-1;dy<=1&&peak;dy++)for(let dx=-1;dx<=1;dx++)if((dx||dy)&&light[(y+dy)*w+x+dx]>v){peak=false;break;}
    if(!peak)continue;
    let nearest=1;for(const [dx,dy] of ring)nearest=Math.min(nearest,v-light[(y+dy)*w+x+dx]);
    if(nearest>.16)found.push([+((x+.5)/w).toFixed(4),+((y+.5)/h).toFixed(4),+Math.min(1,nearest*1.6).toFixed(3)]);
  }
  // Grain and dense patterns produce points everywhere; sparkles belong on a few real highlights.
  const kept:number[][]=[];if(found.length>w*h/600)return kept;
  for(const p of found.sort((a,b)=>b[2]-a[2]||a[1]-b[1]||a[0]-b[0])){
    if(kept.length>=48)break;
    if(kept.every(k=>Math.hypot(k[0]-p[0],k[1]-p[1])>.018))kept.push(p);
  }
  return kept;
}

export function encodeDepth(values:Uint8Array){
  let text='';for(let i=0;i<values.length;i+=8192)text+=String.fromCharCode(...values.subarray(i,i+8192));
  return btoa(text);
}
/** Without a depth model: the middle and the lower part of a picture are usually nearer. */
export function fallbackDepth(){
  const n=DEPTH_SIZE,out=new Uint8Array(n*n);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const u=x/(n-1)-.5,v=y/(n-1)-.55;
    out[y*n+x]=Math.round(255*Math.min(1,.12+.55*Math.exp(-(u*u*7+v*v*5))+.28*ease(y/(n-1))));
  }
  return out;
}
export function readDepth(depth?:string){
  if(!depth)return fallbackDepth();
  const values=Uint8Array.from(atob(depth),c=>c.charCodeAt(0));
  if(values.length!==DEPTH_SIZE**2)throw Error('Artwork depth has the wrong size.');
  return values;
}

/** 1 where the picture is soft (smoke, sky, water) and may flow; 0 around detail such as faces and lettering. */
function softAreas(data:ArrayLike<number>,n:number){
  const light=new Float32Array(n*n),busy=new Float32Array(n*n),out=new Uint8Array(n*n);
  for(let i=0;i<n*n;i++)light[i]=(.2126*data[4*i]+.7152*data[4*i+1]+.0722*data[4*i+2])/255;
  for(let y=1;y<n-1;y++)for(let x=1;x<n-1;x++){
    const i=y*n+x;busy[i]=Math.min(.3,Math.abs(light[i+1]-light[i-1])+Math.abs(light[i+n]-light[i-n]));
  }
  let line=busy;
  for(const step of [1,n]){
    const next=new Float32Array(n*n),r=Math.round(n*.035);
    for(let a=0;a<n;a++)for(let b=0;b<n;b++){
      const i=step===1?a*n+b:b*n+a;let sum=0,count=0;
      for(let k=Math.max(0,b-r);k<=Math.min(n-1,b+r);k++){sum+=line[i+(k-b)*step];count++;}
      next[i]=sum/count;
    }
    line=next;
  }
  for(let i=0;i<n*n;i++)out[i]=Math.round(255*(1-ease((line[i]-.018)/.04)));
  return out;
}

const MESH=144;
// The picture is a fine mesh. Each point moves by its depth and nearer surfaces cover farther
// ones, so outlines stay smooth and the stretch falls on the background beside them.
const vertex=`#version 300 es
precision highp float;uniform sampler2D depthMap;uniform vec4 frame;uniform vec2 offset;uniform float push,zoom;out vec2 p,s;
void main(){
  int cell=gl_VertexID/6,k=gl_VertexID%6;vec2 corner=vec2(k==1||k==2||k==4?1:0,k==2||k==4||k==5?1:0);
  s=frame.xy-.05+(vec2(cell%${MESH},cell/${MESH})+corner)/float(${MESH})*(frame.zw+.1);
  float near=textureLod(depthMap,s,0.).r;
  vec2 at=s+(offset+(s-.5)*zoom)*(near-${FOCUS});p=.5+(at-.5)*push;
  vec2 view=(p-frame.xy)/frame.zw;gl_Position=vec4(view.x*2.-1.,1.-view.y*2.,.9-near*1.8,1.);
}`;
const sampling=`
uniform sampler2D art;
float ign(vec2 v){return fract(52.9829189*fract(dot(v,vec2(.06711056,.00583715))));}
vec3 soft(vec2 at,float radius,int taps){
  float lod=max(0.,log2(radius*float(textureSize(art,0).x)*2./sqrt(float(taps))));vec3 sum=vec3(0.);
  for(int i=0;i<taps;i++){float r=sqrt((float(i)+.5)/float(taps)),a=float(i)*2.3999632;sum+=textureLod(art,at+vec2(cos(a),sin(a))*r*radius,lod).rgb;}
  return sum/float(taps);
}
// Distance past the picture's border; the wide radius leaves no corner to see.
float outside(vec2 p,float round){vec2 q=abs(p-.5)-(.5-round);return length(max(q,0.))+min(max(q.x,q.y),0.)-round;}`;
const fragment=`#version 300 es
precision highp float;in vec2 p,s;out vec4 outColor;
uniform sampler2D depthMap,softMap,noiseMap;
uniform float breath,effect,motion,haze,glow;
uniform vec2 flow,wander;uniform vec4 sparks[${SLOTS}];uniform int sparkCount;${sampling}
// Past its edge the picture continues as a compressed, increasingly blurred smear.
vec2 fold(vec2 v){return mix(mix(v,-v*.3,step(v,vec2(0.))),1.-(v-1.)*.3,step(vec2(1.),v));}
void main(){
  // Dissolve from well inside the picture, along a drifting uneven line, so its own
  // border is already faint and blurred where it would otherwise draw a box.
  vec2 drift=wander*.03*min(motion,1.);
  float uneven=texture(noiseMap,p*.3+drift).b*.7+texture(noiseMap,p*.75-drift).a*.3-.5;
  float edge=outside(p,.4)+uneven*.1,reach=mix(.1,.13,smoothstep(.75,1.05,p.y));
  float alpha=1.-pow(smoothstep(-.24,reach,edge),1.3);
  if(alpha<=0.){outColor=vec4(0.);return;}
  // The moving picture's own edge blurs too, or its seam would show when it lifts.
  vec2 at=fold(s);float near=texture(depthMap,at).r,far=1.-smoothstep(.4,.72,near);
  float loose=texture(softMap,at).r*far*effect,blur=.085*pow(smoothstep(-.035,.11,max(edge,outside(s,.25))),1.4);
  vec3 c;
  if(blur>.0015)c=soft(at,blur,10);
  else{
    c=texture(art,at).rgb;
    if(loose>.01){
      vec2 v=(texture(noiseMap,at*.2+.1).rg-vec2(.5,.72))*.085*loose*min(motion,1.5);
      c=mix(texture(art,at-v*(flow.x-.5)).rgb,texture(art,at-v*(flow.y-.5)).rgb,abs(flow.x*2.-1.));
    }
  }
  vec3 wide=textureLod(art,at,log2(float(textureSize(art,0).x))-4.).rgb;
  if(haze>0.){
    vec2 w=at*.17+wander*.035;vec2 bend=texture(noiseMap,w*1.3+wander.yx*.02).rg;
    float mist=texture(noiseMap,w+bend*.08).b*.75+texture(noiseMap,w*3.1+bend*.1).b*.25;
    float amount=haze*effect*smoothstep(.42,.72,mist)*mix(.25,1.,far);
    c=1.-(1.-c)*(1.-clamp(wide*1.25+.015,0.,1.)*amount);
  }
  if(glow>0.){
    float bright=smoothstep(.42,.85,dot(wide,vec3(.2126,.7152,.0722)));
    c*=1.+glow*effect*bright*(.35+.65*breath*(texture(noiseMap,at*.12).a*2.-1.));
    c=1.-(1.-clamp(c,0.,1.))*(1.-wide*bright*glow*effect*(.5+.5*breath));
  }
  for(int i=0;i<sparkCount;i++){
    vec4 k=sparks[i];vec2 d=(s-k.xy)/k.z;if(k.w<.004||dot(d,d)>1.)continue;
    vec2 a=abs(d),b=abs(vec2(d.x+d.y,d.x-d.y)*.7071);
    float rays=exp(-a.x*55.)*exp(-a.y*4.5)+exp(-a.y*55.)*exp(-a.x*4.5)+.55*(exp(-b.x*70.)*exp(-b.y*7.)+exp(-b.y*70.)*exp(-b.x*7.));
    float star=(rays+.9*exp(-dot(d,d)*160.))*k.w*(1.-smoothstep(.6,1.,length(d)));
    c=1.-(1.-clamp(c,0.,1.))*(1.-clamp(mix(vec3(1.),textureLod(art,k.xy,3.).rgb*1.6,.22)*star,0.,1.));
  }
  // Half a code of static noise hides 8-bit steps in the long fades.
  float grain=(ign(gl_FragCoord.xy)-.5)/255.;
  alpha=clamp(alpha+grain,0.,1.);outColor=vec4(clamp(c+grain,0.,1.)*alpha,alpha);
}`;
// Artwork widths the cover's own tones spread beyond it: past the frame on three
// sides, and slowly out under the lyrics on the fourth, so no outline remains.
const FIELD=.95;
const fieldVertex=`#version 300 es
precision highp float;out vec2 p;
void main(){vec2 v=vec2((gl_VertexID<<1)&2,gl_VertexID&2);p=vec2(v.x,1.-v.y)*${1+2*FIELD}-${FIELD};gl_Position=vec4(v*2.-1.,0.,1.);}`;
// The edge colours carried far out, so the ambient background takes on the picture's own tones around it.
const fieldFragment=`#version 300 es
precision highp float;in vec2 p;out vec4 outColor;${sampling}
void main(){
  float far=clamp((outside(p,.42)-.02)/${(FIELD-.04).toFixed(2)},0.,1.),alpha=.9*pow(1.-far*far*(3.-2.*far),1.7);
  vec3 c=soft(clamp(p,.08,.92),.2+.25*far,96);
  alpha=clamp(alpha+(ign(gl_FragCoord.xy)-.5)/255.,0.,1.);outColor=vec4(c*alpha,alpha);
}`;

/** Smooth tiling noise: independent channels for direction, mist and flicker. */
function noiseTile(n:number){
  const out=new Uint8Array(n*n*4);
  for(let c=0;c<4;c++){
    const sum=new Float32Array(n*n);let low=Infinity,high=-Infinity;
    for(const [cells,weight] of [[8,.6],[16,.28],[32,.12]])for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const u=x*cells/n,v=y*cells/n,i=Math.floor(u),j=Math.floor(v),a=ease(u-i),b=ease(v-j),at=(p:number,q:number)=>hash(977+c*131+cells,p%cells,q%cells);
      sum[y*n+x]+=weight*((at(i,j)*(1-a)+at(i+1,j)*a)*(1-b)+(at(i,j+1)*(1-a)+at(i+1,j+1)*a)*b);
    }
    for(const v of sum){low=Math.min(low,v);high=Math.max(high,v);}
    sum.forEach((v,i)=>{out[4*i+c]=Math.round(255*(v-low)/(high-low));});
  }
  return out;
}

export type LivingRenderer={paint(g:CanvasRenderingContext2D,seconds:number,push:number,trail?:number):void;dispose():void};
/** Draws the melting picture into a context whose unit square (0,0)-(size,size) is the artwork. */
export function prepareLiving(scene:Composition,image:HTMLImageElement,size:number,pixels:number):LivingRenderer{
  const o=scene.config.living;if(!o)throw Error('Living artwork settings are missing.');
  const frame=[-BLEED.side,-BLEED.side,1+2*BLEED.side,1+BLEED.side+BLEED.bottom];
  const canvas=document.createElement('canvas'),width=Math.max(2,Math.round(pixels*frame[2])),height=Math.max(2,Math.round(pixels*frame[3]));
  const gl=canvas.getContext('webgl2',{alpha:true,premultipliedAlpha:true,antialias:false,depth:true,preserveDrawingBuffer:false});
  if(!gl)throw Error('Living artwork requires WebGL 2.');
  const release=()=>gl.getExtension('WEBGL_lose_context')?.loseContext();
  try{
    const compile=(type:number,source:string)=>{const s=gl.createShader(type)!;gl.shaderSource(s,source);gl.compileShader(s);
      if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s)||'Living artwork shader failed');return s;};
    const link=(v:string,f:string)=>{const made=gl.createProgram()!;gl.attachShader(made,compile(gl.VERTEX_SHADER,v));gl.attachShader(made,compile(gl.FRAGMENT_SHADER,f));gl.linkProgram(made);
      if(!gl.getProgramParameter(made,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(made)||'Living artwork shader link failed');gl.useProgram(made);return made;};
    const texture=(unit:number,filter:number,wrap:number)=>{
      gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
      for(const side of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,side,wrap);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,filter);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    };
    const square=(n:number)=>{
      const c=document.createElement('canvas'),g=c.getContext('2d',{willReadFrequently:n<=DEPTH_SIZE})!,side=Math.min(image.naturalWidth,image.naturalHeight);
      c.width=c.height=n;g.imageSmoothingQuality='high';g.fillStyle=scene.art.dominant;g.fillRect(0,0,n,n);
      g.drawImage(image,(image.naturalWidth-side)/2,(image.naturalHeight-side)/2,side,side,0,0,n,n);return {c,g};
    };
    gl.bindVertexArray(gl.createVertexArray());gl.disable(gl.BLEND);
    const detail=Math.min(2048,2**Math.ceil(Math.log2(Math.max(512,pixels))));
    texture(0,gl.LINEAR_MIPMAP_LINEAR,gl.MIRRORED_REPEAT);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,square(detail).c);gl.generateMipmap(gl.TEXTURE_2D);
    // The field never changes: draw it once at half resolution and keep the result.
    const field=document.createElement('canvas');field.width=field.height=canvas.width=canvas.height=Math.max(2,Math.round(pixels*(1+2*FIELD)/2));
    const fieldProgram=link(fieldVertex,fieldFragment);gl.uniform1i(gl.getUniformLocation(fieldProgram,'art'),0);
    gl.viewport(0,0,canvas.width,canvas.height);gl.drawArrays(gl.TRIANGLES,0,3);field.getContext('2d')!.drawImage(canvas,0,0);

    canvas.width=width;canvas.height=height;gl.viewport(0,0,width,height);gl.enable(gl.DEPTH_TEST);gl.clearColor(0,0,0,0);
    const program=link(vertex,fragment),at=(name:string)=>gl.getUniformLocation(program,name);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
    const bytes=(n:number,data:Uint8Array)=>gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,n,n,0,gl.RED,gl.UNSIGNED_BYTE,data),soft=160,tile=128;
    texture(1,gl.LINEAR,gl.CLAMP_TO_EDGE);bytes(DEPTH_SIZE,readDepth(scene.art.depth));
    texture(2,gl.LINEAR,gl.CLAMP_TO_EDGE);bytes(soft,softAreas(square(soft).g.getImageData(0,0,soft,soft).data,soft));
    texture(3,gl.LINEAR,gl.REPEAT);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,tile,tile,0,gl.RGBA,gl.UNSIGNED_BYTE,noiseTile(tile));
    ['art','depthMap','softMap','noiseMap'].forEach((name,unit)=>gl.uniform1i(at(name),unit));
    gl.uniform4fv(at('frame'),frame);
    gl.uniform1f(at('motion'),o.motion);gl.uniform1f(at('haze'),o.motion>0?o.haze:0);gl.uniform1f(at('glow'),o.motion>0?o.glow:0);
    const u=Object.fromEntries(['push','zoom','breath','effect','offset','flow','wander','sparks','sparkCount'].map(k=>[k,at(k)]));
    if(gl.getError())throw Error('Living artwork textures could not be prepared.');
    return {dispose:release,paint(g,seconds,push,trail=0){
      if(gl.isContextLost())throw Error('The living artwork graphics context was lost.');
      const s=livingState(scene,seconds);
      gl.uniform1f(u.push,push);gl.uniform1f(u.zoom,s.zoom);gl.uniform1f(u.breath,s.breath);gl.uniform1f(u.effect,s.effect);
      gl.uniform2fv(u.offset,s.offset);gl.uniform2fv(u.flow,s.flow);gl.uniform2fv(u.wander,s.wander);
      gl.uniform1i(u.sparkCount,s.sparks.length/4);if(s.sparks.length)gl.uniform4fv(u.sparks,s.sparks);
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.drawArrays(gl.TRIANGLES,0,MESH*MESH*6);
      // While the picture glides, its surrounding colour follows a moment later.
      g.drawImage(field,-FIELD*size-trail,-FIELD*size,(1+2*FIELD)*size,(1+2*FIELD)*size);
      g.drawImage(canvas,frame[0]*size,frame[1]*size,frame[2]*size,frame[3]*size);
    }};
  }catch(error){release();throw error;}
}
