import { rippleState } from './artworkIntroRipple';
export type RippleFrame = {width:number;height:number;progress:number;artWidth:number;artHeight:number;scale:number;blur:number;opacity:number;appear:number};
export type RippleRenderer = {setArtwork(image:HTMLImageElement):void;render(background:HTMLCanvasElement,field:HTMLCanvasElement,frame:RippleFrame):void;dispose():void};
const vertex=`#version 300 es
precision highp float;
out vec2 uv;
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);uv=vec2(p.x,1.-p.y);gl_Position=vec4(p*2.-1.,0.,1.);}`;
export const ARTWORK_INTRO_GLSL=`
uniform sampler2D fieldTex,artTex;
uniform vec2 size,artSize,artOffset;
uniform float progress,blurAmount,artOpacity,front,envelope,drop,appear;
float ease5(float a,float b,float v){float x=clamp((v-a)/(b-a),0.,1.);return x*x*x*(x*(x*6.-15.)+10.);}
// A drop's wave packet: fine ripples right behind the front, longer and weaker
// ones after it, and still water again at the centre.
float ringSlope(float r,float reach){
 float x=reach-r;if(x<=0.)return 0.;
 float calm=smoothstep(0.,.05,x)*exp(-4.6*x)/sqrt(1.+5.*r);
 return cos(74.*x/(1.+1.5*x))*calm;
}
// One main drop and two small ones that follow it.
vec2 waterSlope(vec2 p){
 vec2 sum=vec2(0.);
 for(int i=0;i<3;i++){
  vec3 d=i==0?vec3(0.,0.,1.):i==1?vec3(.23,-.13,.34):vec3(-.19,.17,.24);
  float late=i==0?0.:i==1?.26:.44;vec2 q=p-d.xy;float r=length(q);
  sum+=q/max(.0001,r)*ringSlope(r,front-late)*d.z;
 }
 return sum*envelope;
}
vec4 artwork(vec2 pixel,float wet){
 vec2 local=pixel-size*.5-artOffset;
 vec2 a=local/artSize+.5;
 float radius=min(artSize.x,artSize.y)*.024;
 vec2 q=abs(local)-(artSize*.5-radius);
 float sd=length(max(q,0.))+min(max(q.x,q.y),0.)-radius;
 float mask=1.-smoothstep(-.8,.8,sd);
 // Where the wave has passed, the card's border melts into the same soft outline
 // the living picture has, so one becomes the other without a jump.
 vec2 p=abs(a-.5)-(.5-.4);float outside=length(max(p,0.))+min(max(p.x,p.y),0.)-.4;
 float melted=1.-pow(smoothstep(-.24,.1,outside),1.3);
 mask=mix(mask,melted*step(abs(a.x-.5),.5)*step(abs(a.y-.5),.5),wet);
 if(mask<.0001)return vec4(0.);
 vec2 imagePixels=vec2(textureSize(artTex,0));
 // The same centred square crop as the living picture.
 a=(a-.5)*min(vec2(1.),vec2(imagePixels.y/imagePixels.x,imagePixels.x/imagePixels.y))+.5;
 float blurPx=blurAmount;
 float lod=max(0.,log2(max(1.,blurPx*imagePixels.x/artSize.x*.65)));
 vec2 b=vec2(blurPx)/artSize*.65;
 vec3 c=textureLod(artTex,clamp(a,0.,1.),lod).rgb*.28;
 c+=(textureLod(artTex,clamp(a+vec2(b.x,0.),0.,1.),lod).rgb+textureLod(artTex,clamp(a-vec2(b.x,0.),0.,1.),lod).rgb)*.18;
 c+=(textureLod(artTex,clamp(a+vec2(0.,b.y),0.,1.),lod).rgb+textureLod(artTex,clamp(a-vec2(0.,b.y),0.,1.),lod).rgb)*.18;
 return vec4(c,mask);
}
vec3 artworkIntro(vec2 uv){
 float shortEdge=min(size.x,size.y);
 vec2 delta=(uv-.5)*size/shortEdge;
 float radius=length(delta);
 vec2 slope=waterSlope(delta);
 float edge=min(min(uv.x*size.x,(1.-uv.x)*size.x),min(uv.y*size.y,(1.-uv.y)*size.y))/shortEdge;
 vec2 bend=slope*.03*ease5(0.,.13,edge);
 // The falling drop is a small lens: it shows the picture upside down until it lands.
 float ball=mix(.085,.016,drop*drop),inBall=drop>0.&&drop<1.?1.-smoothstep(ball*.93,ball,radius):0.;
 bend=mix(bend,-delta*1.75*smoothstep(0.,ball,radius),inBall*.9);
 vec2 refracted=clamp(uv+bend*shortEdge/size,vec2(0.),vec2(1.));
 // Colour wakes up behind the wave front.
 float wet=smoothstep(.02,.4,front-radius);
 vec3 c=mix(texture(fieldTex,refracted).rgb,introBackground(refracted),wet);
 vec4 art=artwork(refracted*size,smoothstep(-.03,.15,front-radius));
 c=mix(c,art.rgb,art.a*artOpacity);
 // Light from the upper left: crests catch it, troughs lose it, and steep faces glint.
 vec2 sun=normalize(vec2(-.5,-.8));float facing=-dot(slope,sun);
 c*=1.+.34*facing;
 c+=vec3(1.,.97,.92)*(.05*max(0.,facing)+.5*pow(max(0.,facing*1.35),3.));
 if(inBall>0.){
  float rim=radius/ball;vec2 spot=delta/ball-vec2(-.34,-.4);
  c=mix(c,c*(1.12-.62*pow(rim,5.))+vec3(.9)*exp(-dot(spot,spot)*26.)+vec3(.2)*smoothstep(.55,.95,rim)*max(0.,dot(delta/max(.0001,radius),-sun)),inBall);
 }
 c+=vec3(1.,.97,.92)*.5*exp(-radius*radius*900.)*smoothstep(0.,.03,front)*(1.-smoothstep(.03,.16,front));
 c*=appear;
 return clamp(c,0.,1.);
}`;
const fragment=`#version 300 es
precision highp float;
in vec2 uv;out vec4 outputColor;
uniform sampler2D backgroundTex;
vec3 introBackground(vec2 p){return texture(backgroundTex,p).rgb;}
${ARTWORK_INTRO_GLSL}
void main(){outputColor=vec4(artworkIntro(uv),1.);}`;
export function createRippleRenderer(canvas:HTMLCanvasElement):RippleRenderer {
 const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,preserveDrawingBuffer:true});
 if(!gl)throw new Error('Water refraction requires WebGL 2.');
 const compile=(type:number,source:string)=>{const shader=gl.createShader(type)!;gl.shaderSource(shader,source);gl.compileShader(shader);if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader)||'Ripple shader failed');return shader;};
 const shaders=[compile(gl.VERTEX_SHADER,vertex),compile(gl.FRAGMENT_SHADER,fragment)],program=gl.createProgram()!;
 shaders.forEach(shader=>gl.attachShader(program,shader));gl.linkProgram(program);
 if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program)||'Ripple shader link failed');
 const names=['backgroundTex','fieldTex','artTex','size','artSize','artOffset','progress','blurAmount','artOpacity','front','envelope','drop','appear'];
 const locations=Object.fromEntries(names.map(n=>[n,gl.getUniformLocation(program,n)]));
 const textures=[0,1,2].map(()=>{const tex=gl.createTexture()!;gl.bindTexture(gl.TEXTURE_2D,tex);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);return tex;});
 const vao=gl.createVertexArray();gl.bindVertexArray(vao);
 let disposed=false;
 const upload=(slot:number,source:TexImageSource)=>{gl.activeTexture(gl.TEXTURE0+slot);gl.bindTexture(gl.TEXTURE_2D,textures[slot]);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);};
 return {
 setArtwork(image){upload(2,image);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);gl.generateMipmap(gl.TEXTURE_2D);},
 render(background,field,f){
  if(disposed)return;
  const ratio=Math.min(devicePixelRatio,1.5),w=Math.round(f.width*ratio),h=Math.round(f.height*ratio);
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  gl.viewport(0,0,w,h);gl.useProgram(program);gl.bindVertexArray(vao);
  upload(0,background);upload(1,field);gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,textures[2]);
  ['backgroundTex','fieldTex','artTex'].forEach((n,i)=>gl.uniform1i(locations[n],i));
  gl.uniform2f(locations.size,f.width,f.height);gl.uniform2f(locations.artSize,f.artWidth*f.scale,f.artHeight*f.scale);
  gl.uniform2f(locations.artOffset,0,0);
  const state=rippleState(f.progress);
  for(const [name,value] of Object.entries({progress:f.progress,blurAmount:f.blur,artOpacity:f.opacity,appear:f.appear,front:state.front,envelope:state.envelope,drop:state.drop}))gl.uniform1f(locations[name],value);
  gl.drawArrays(gl.TRIANGLES,0,3);
 },
 dispose(){disposed=true;textures.forEach(t=>gl.deleteTexture(t));shaders.forEach(s=>gl.deleteShader(s));gl.deleteVertexArray(vao);gl.deleteProgram(program);}
 };
}


