// Orthographic sprite batch. A single texture atlas holds the immutable
// stack slices, particle sprites, labels and a white texel for solid quads.
const ATLAS=2048, CAPACITY=8192;
const vertex=`#version 300 es
in vec2 position, uv;
in vec4 tint;
out vec2 tex;
out vec4 color;
uniform vec2 viewport;
void main(){
  gl_Position=vec4(position/viewport*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);
  tex=uv;
  color=tint;
}`;
const fragment=`#version 300 es
precision highp float;
in vec2 tex;
in vec4 color;
uniform sampler2D atlas,grass,walls;
uniform vec2 arena;
uniform vec4 settings;
uniform bool terrain;
out vec4 pixel;
void main(){
  if(terrain){
    vec3 ground=texture(grass,tex/370.).rgb;
    if(any(lessThan(tex,vec2(0.)))||any(greaterThan(tex,arena)))
      ground=mix(ground,vec3(.035,.11,.16),.63);
    vec4 wall=texture(walls,(tex+30.)/(arena+60.));
    ground=ground*(1.-wall.a)+wall.rgb;
    if(settings.w>0.)ground=mix(ground,vec3(.07,.145,.30),.65);
    if(settings.z>0.){
      vec2 d=tex-settings.xy;
      float edge=length(d)-settings.z;
      if(edge>0.)ground=mix(ground,vec3(.94,.27,.27),.11);
      if(abs(edge)<1.25 && fract(atan(d.y,d.x)*settings.z/14.)<.57)
         ground=vec3(.94,.27,.27);
    }
    pixel=vec4(ground,1.);
  }else{
    vec4 v=texture(atlas,tex/2048.);
    pixel=vec4(v.rgb*color.rgb,v.a*max(0.,color.a));
  }
}`;

function shader(gl,type,code){
  const sh=gl.createShader(type);
  gl.shaderSource(sh,code);
  gl.compileShader(sh);
  if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(sh));
  return sh;
}

const colors=new Map();
function rgba(hex){
  if(colors.has(hex)) return colors.get(hex);
  const rgb=parseInt(hex.slice(1,7),16);
  const result=[(rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255,
    hex.length===9 ? parseInt(hex.slice(7),16)/255 : 1];
  colors.set(hex,result);
  return result;
}
const white=[1,1,1,1];

export class SpriteBatch {
  constructor(gl){
    this.gl=gl;
    this.canvas=gl.canvas;
    this.setup();
    this.canvas.addEventListener('webglcontextlost',e=>e.preventDefault());
    this.canvas.addEventListener('webglcontextrestored',()=>this.setup());
  }
  setup(){
    const gl=this.gl;
    const program=gl.createProgram();
    gl.attachShader(program,shader(gl,gl.VERTEX_SHADER,vertex));
    gl.attachShader(program,shader(gl,gl.FRAGMENT_SHADER,fragment));
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const locations=new Map();
    this.uniform=name=>{
      if(!locations.has(name)) locations.set(name,gl.getUniformLocation(program,name));
      return locations.get(name);
    };
    this.data=new Float32Array(CAPACITY*32);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER,this.data.byteLength,gl.DYNAMIC_DRAW);
    for(const [name,count,offset] of [['position',2,0],['uv',2,8],['tint',4,16]]){
      const loc=gl.getAttribLocation(program,name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc,count,gl.FLOAT,false,32,offset);
    }
    const indices=new Uint16Array(CAPACITY*6);
    for(let i=0;i<CAPACITY;i++){
      const v=i*4;
      indices.set([v,v+1,v+2,v,v+2,v+3],i*6);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
    for(const [i,name] of ['atlas','grass','walls'].entries()){
      gl.activeTexture(gl.TEXTURE0+i);
      gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
      gl.uniform1i(this.uniform(name),i);
      for(const param of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])
        gl.texParameteri(gl.TEXTURE_2D,param,i===1?gl.REPEAT:gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    }
    this.grass=this.walls=null;
    this.count=0;
    this.resetAtlas();
    this.stack=[];
    this.globalAlpha=1;
    this.globalCompositeOperation='source-over';
    this.a=this.d=1;
    this.b=this.c=this.e=this.f=0;
    this.labels=new Map();
  }
  resetAtlas(){
    const gl=this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,ATLAS,ATLAS,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([255,255,255,255]));
    this.regions=new WeakMap();
    this.left=this.top=2;
    this.row=0;
  }
  ground(field,state,left,top,width,height,shrinkActive){
    const gl=this.gl, engine=state.engine;
    const {arena}=engine;
    gl.viewport(0,0,this.canvas.width,this.canvas.height);
    gl.uniform2f(this.uniform('viewport'),this.canvas.width,this.canvas.height);
    for(const [key,img,slot] of [['grass',field.tile,1],['walls',field.walls,2]]){
      if(this[key]===img)continue;
      this[key]=img;
      gl.activeTexture(gl.TEXTURE0+slot);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,img);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform2f(this.uniform('arena'),arena.width,arena.height);
    gl.uniform4f(this.uniform('settings'),engine.shrinkCenter.x,engine.shrinkCenter.y,
      shrinkActive?engine.shrinkRadius:0,state.theme==='neon'?1:0);
    gl.uniform1i(this.uniform('terrain'),1);
    this.quad(left,top,width,height,left,top,width,height,white);
    this.flush();
    gl.uniform1i(this.uniform('terrain'),0);
  }
  flush(){
    if(!this.count)return;
    const gl=this.gl;
    gl.bufferSubData(gl.ARRAY_BUFFER,0,this.data,0,this.count*32);
    gl.drawElements(gl.TRIANGLES,this.count*6,gl.UNSIGNED_SHORT,0);
    this.count=0;
  }
  save(){
    this.stack.push([this.a,this.b,this.c,this.d,this.e,this.f,this.globalAlpha,this.globalCompositeOperation]);
  }
  restore(){
    [this.a,this.b,this.c,this.d,this.e,this.f,this.globalAlpha,this.globalCompositeOperation]=this.stack.pop();
  }
  translate(x,y){ this.e+=this.a*x+this.c*y; this.f+=this.b*x+this.d*y; }
  scale(x,y){this.a*=x;this.b*=x;this.c*=y;this.d*=y;}
  rotate(r){
    const x=Math.cos(r),y=Math.sin(r);
    this.transform(x,y,-y,x,0,0);
  }
  transform(a,b,c,d,e,f){
    this.translate(e,f);
    const x=this.a,y=this.b;
    this.a=x*a+this.c*b; this.b=y*a+this.d*b;
    this.c=x*c+this.c*d; this.d=y*c+this.d*d;
  }
  quad(x,y,w,h,u,v,sw,sh,rgba){
    if(this.count===CAPACITY)this.flush();
    const data=this.data;
    let j=this.count++*32;
    const alpha=rgba[3]*this.globalAlpha;
    const opacity=this.globalCompositeOperation==='lighter'?0:alpha;
    const X=this.e+x*this.a+y*this.c,Y=this.f+x*this.b+y*this.d;
    for(let i=0;i<4;i++){
      const dx=i===1||i===2,dy=i>=2;
      data[j++]=X+(dx?w*this.a:0)+(dy?h*this.c:0);
      data[j++]=Y+(dx?w*this.b:0)+(dy?h*this.d:0);
      data[j++]=u+(dx?sw:0);data[j++]=v+(dy?sh:0);
      data[j++]=rgba[0]*alpha;data[j++]=rgba[1]*alpha;
      data[j++]=rgba[2]*alpha;data[j++]=opacity;
    }
  }
  fillRect(x,y,w,h){this.quad(x,y,w,h,.5,.5,0,0,rgba(this.fillStyle));}
  region(img){
    let region=this.regions.get(img);
    if(!region){
      if(this.left+img.width>=ATLAS){this.left=2;this.top+=this.row+2;this.row=0;}
      if(this.top+img.height>=ATLAS){this.flush();this.resetAtlas();}
      const gl=this.gl;
      gl.texSubImage2D(gl.TEXTURE_2D,0,this.left,this.top,gl.RGBA,gl.UNSIGNED_BYTE,img);
      region={u:this.left,v:this.top};
      this.regions.set(img,region);
      this.left+=img.width+2; this.row=Math.max(this.row,img.height);
    }
    return region;
  }
  drawImage(img,x,y,w,h,dx,dy,dw,dh){
    const region=this.region(img);
    if(dx===undefined)this.quad(x,y,w,h,region.u,region.v,img.width,img.height,white);
    else this.quad(dx,dy,dw,dh,region.u+x,region.v+y,w,h,white);
  }
  label(text,x,y,size,color,dpr=1){
    const key=text+size+color+dpr;
    let img=this.labels.get(key);
    if(!img){
      img=document.createElement('canvas');
      const ctx=img.getContext('2d');
      const pad=Math.round(10*dpr),bar=Math.round(5*dpr);
      ctx.font=this.font;
      img.width=Math.ceil(ctx.measureText(text).width)+pad*2;
      img.height=Math.ceil(size)+pad;
      ctx.fillStyle='#101b21dd';ctx.fillRect(0,0,img.width,img.height);
      ctx.fillStyle=color;ctx.fillRect(0,0,bar,img.height);
      ctx.font=this.font;ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.fillStyle='#fffce2';ctx.fillText(text,img.width/2+Math.round(2*dpr),img.height/2+Math.round(dpr));
      if(this.labels.size>128)this.labels.clear();
      this.labels.set(key,img);
    }
    this.drawImage(img,x-Math.round(img.width/2),y-Math.round(img.height/2),img.width,img.height);
  }
  beginPath(){this.curve=null;}
  moveTo(x,y){this.x=x;this.y=y;}
  lineTo(x,y){this.endX=x;this.endY=y;}
  arc(x,y,r){this.ellipse(x,y,r,r);}
  ellipse(x,y,w,h){this.curve={x,y,w,h};}
  stroke(){
    if(!this.curve)return this.line(this.x,this.y,this.endX,this.endY);
    const {x,y,w,h}=this.curve;
    let px=x+w,py=y;
    for(let i=1;i<=64;i++){
      const nx=x+w*Math.cos(i*Math.PI/32),ny=y+h*Math.sin(i*Math.PI/32);
      this.line(px,py,nx,ny); px=nx; py=ny;
    }
  }
  line(x,y,X,Y){
    const dx=X-x,dy=Y-y,len=Math.hypot(dx,dy);
    if(!len)return;
    this.save();
    this.transform(dx/len,dy/len,-dy/len,dx/len,x,y);
    this.quad(0,-this.lineWidth/2,len,this.lineWidth,.5,.5,0,0,rgba(this.strokeStyle));
    this.restore();
  }
}
