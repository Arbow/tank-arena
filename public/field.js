import {drawEffects} from './effects.js';
// Coordinates remain in engine units. Height is measured along screen -Y.
const pitch = .72;
const art = {};
const parts = new Map();
const view = document.querySelector('#view');
const radar = document.querySelector('#radar').getContext('2d');
const arenaCanvas = document.querySelector('#arena-canvas');
const clamp = (v, low, high) => Math.max(low, Math.min(v,high));

function surface(w,h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas.getContext('2d');
}

// The top and bottom rows of tank.png have different centres of rotation.
function slice(color, turret, shade) {
  const c = surface(turret ? 160 : 144, turret ? 64 : 96);
  c.imageSmoothingQuality="high";
  const {width:w, height:h} = c.canvas;
  if (turret) c.drawImage(art.tank,111,797,1034,410,0,0,w,h);
  else c.drawImage(art.tank,26,62,1180,626,0,0,w,h);
  c.fillStyle = color;
  c.fillRect(0,0,1,1);
  const im = c.getImageData(0,0,w,h);
  const d = im.data;
  const rgb = d.slice(0,3);
  d[3] = 0;
  for (let i=4;i<d.length;i+=4) {
    const [r,g,b] = [d[i],d[i+1],d[i+2]];
    if (b > r+32 && b > g+25) {
      const light = b/232;
      for (let k=0;k<3;k++) d[i+k] = rgb[k]*light + r*.45;
    }
    for (let k=0;k<3;k++) d[i+k] *= shade;
    d[i+3] = d[i+3]>120 ? 255 : 0;
  }
  c.putImageData(im,0,0);
  return c.canvas;
}

function tankParts(t) {
  if (!parts.has(t.color)) {
    const hull = [0,.48,.83,1.18].map(s=>slice(t.color,false,s));
    const gun = [0,.57,.85,1.18].map(s=>slice(t.color,true,s));
    parts.set(t.color,{hull,gun});
  }
  return parts.get(t.color);
}

function drawTank(c,t,heading=t.angle) {
  const {hull,gun}=tankParts(t);
  const hullAngle=heading;
  // Stack the shared slices directly on the visible canvas. Transferring a
  // freshly rotated offscreen texture for each moving tank stalls ArkWeb.
  c.save();
  c.translate(t.x,t.y);
  c.scale(.5,.5/pitch);
  function layer(img,z,x=0,y=0,size=1,bodyOnly=false) {
    c.save();
    c.translate(x*2,y*2-z);
    c.scale(size,pitch*size);
    c.rotate(img.width===144 ? hullAngle : t.angle);
    if (img.width===144) c.drawImage(img,-36,-24,72,48);
    else {
      c.drawImage(img,0,0,80,64,-22,-16,40,32);
      // Keep the muzzle at the engine's 22-unit spawn radius.
      if (!bodyOnly) c.drawImage(img,80,0,80,64,18,-16,44/size-18,32);
    }
    c.restore();
  }
  // Project both silhouettes onto grass, then build tread, deck and turret.
  c.globalAlpha=.48;
  layer(hull[0],0,3,5,1.05);
  layer(gun[0],0,5,7,.91);
  c.globalAlpha=1;
  layer(hull[0],0,0,0,.94);
  layer(hull[1],3,0,0,.96);
  layer(hull[1],6);
  layer(hull[2],9);
  // Project the road wheels onto the visible vertical flank of the hull.
  const cs=Math.cos(hullAngle),sn=Math.sin(hullAngle);
  if(Math.abs(cs)>.06) {
    const side=Math.sign(cs)*23;
    c.save();
    c.translate(-sn*side,cs*side*pitch-10);
    c.transform(cs,sn*pitch,0,1,0,0);
    c.imageSmoothingEnabled=true;
    c.drawImage(art.wheels,-32,0,64,11);
    c.restore();
  }
  layer(hull[3],11);
  c.globalAlpha=.58;
  layer(gun[0],11,1,1,.91,true);
  c.globalAlpha=1;
  layer(gun[0],12,0,0,.91,true);
  layer(gun[1],14,0,0,.91,true);
  layer(gun[2],16.5,0,0,.91);
  layer(gun[3],18,0,0,.91);
  c.restore();
}

function makeWallSprites() {
  const bake = (sx,sy,sw,sh,w,h,night) => {
    const c = surface(w,h);
    c.imageSmoothingQuality='high';
    c.drawImage(art.wall,sx,sy,sw,sh,0,0,w,h);
    if(night) {
      c.fillStyle='#12254ca6';
      c.fillRect(0,0,w,h);
    }
    return c.canvas;
  };
  return {
    day: {
      top: bake(0,0,2172,265,420,32,false),
      face: bake(0,265,2172,459,420,36,false),
      end: bake(0,265,180,459,32,36,false),
    },
    night: {
      top: bake(0,0,2172,265,420,32,true),
      face: bake(0,265,2172,459,420,36,true),
      end: bake(0,265,180,459,32,36,true),
    },
  };
}

function buildWallData(arena) {
  return arena.walls.map(({x1,y1,x2,y2}) => {
    const vertical=x1===x2;
    const x=Math.min(x1,x2), y=Math.min(y1,y2);
    const spanLen=Math.abs(x2-x1)+Math.abs(y2-y1);
    const length=spanLen+10;
    const count=Math.ceil(length/137);
    return {
      vertical,x,y,spanLen,length,count,tileSpan:length/count,
      minX:x-14, maxX:(vertical?x:x+spanLen)+18,
      minY:y-20, maxY:(vertical?y+spanLen:y)+18,
    };
  });
}

function drawWalls(c, wallData, left, top, right, bottom, night) {
  const visible = [];
  for (const w of wallData) {
    if (w.maxX < left || w.minX > right || w.maxY < top || w.minY > bottom) continue;
    visible.push(w);
  }
  if (!visible.length) return;
  const sprites = night ? art.wallSprites.night : art.wallSprites.day;
  const layers = [
    [-4.5, -3.5, 17, '#08233044'],
    [-3.5, -2.5, 13, '#10232988'],
    [-5.5, -5.5, 11, night ? '#17253d' : '#202420'],
  ];
  for (const [ox, oy, thick, shade] of layers) {
    c.fillStyle = shade;
    for (const w of visible) {
      if (w.vertical) c.fillRect(w.x + ox, w.y + oy, thick, w.spanLen + thick);
      else c.fillRect(w.x + ox, w.y + oy, w.spanLen + thick, thick);
    }
  }
  // Draw front masonry faces and vertical end caps first so top caps meet cleanly over them.
  for (const w of visible) {
    if (w.vertical) {
      c.drawImage(sprites.end, w.x - 5, w.y + w.spanLen - 6, 10, 11);
    } else {
      for (let i = 0; i < w.count; i++) {
        c.drawImage(sprites.face, w.x + i * w.tileSpan - 5, w.y - 6, w.tileSpan + .2, 11);
      }
    }
  }
  for (const w of visible) {
    if (w.vertical) {
      c.save();
      c.translate(w.x, w.y - 11);
      c.rotate(Math.PI / 2);
      for (let i = 0; i < w.count; i++) {
        c.drawImage(sprites.top, i * w.tileSpan - 5, -5, w.tileSpan + .2, 10);
      }
      c.restore();
    } else {
      for (let i = 0; i < w.count; i++) {
        c.drawImage(sprites.top, w.x + i * w.tileSpan - 5, w.y - 16, w.tileSpan + .2, 10);
      }
    }
  }
}

function camera(field,engine,focus,w,h,frameDt=1/60) {
  const {arena,tanks}=engine;
  const fresh = field.arena!==arena;
  const live=tanks.filter(t=>t.alive);
  const target=live.find(t=>t.id===focus) || live.find(t=>t.id===field.target);
  if(fresh || !target) {
    if(fresh) {
      field.wallData=buildWallData(arena);
      field.radarBg=buildRadarBg(arena);
      field.arena=arena;
      field.marks=[];
      field.markHead=0;
      field.last=new Map();
      field.headings=new Map();
    }
    // Prefer a group of opponents at spawn over empty corners of the map.
    const score=t=>live.reduce((s,u)=>s+Math.exp(-Math.hypot(t.x-u.x,t.y-u.y)/145),0);
    field.target=live.sort((a,b)=>score(b)-score(a))[0]?.id;
  }
  const dpr=field.dpr||1;
  const cw=w/dpr,ch=h/dpr;
  const follow=live.find(t=>t.id===focus) || live.find(t=>t.id===field.target);
  const fit=Math.min((cw-42)/arena.width,Math.max(120,ch-215)/(arena.height*pitch));
  const zoom=field.overview?fit:Math.max(fit,Math.min(4.5,Math.max(2.6,cw/375)));
  const sx=zoom*dpr,sy=sx*pitch;
  const centre=(v,dim,half)=>half>=dim/2?dim/2:clamp(v,half,dim-half);
  // Frame the nearest duel unless the viewer picked a specific tank.
  const distance=t=>Math.hypot((follow.x-t.x)/cw,(follow.y-t.y)*pitch/ch);
  const rival=follow && !focus && live.filter(t=>t!==follow).sort((a,b)=>distance(a)-distance(b))[0];
  const weight=rival ? .5*clamp((.85-distance(rival)*zoom)*4,0,1) : 0;
  const fx=follow ? follow.x+weight*((rival?.x??follow.x)-follow.x) : field.x;
  const fy=follow ? follow.y+weight*((rival?.y??follow.y)-follow.y) : field.y;
  const tx=field.overview?arena.width/2:centre(fx,arena.width,w/sx/2-46);
  const ty=field.overview?arena.height/2:centre(fy,arena.height,h/sy/2-68);
  const snap=fresh || field.scale!==sx;
  const smooth=1-Math.exp(-4.5*frameDt);
  field.x=snap?tx:field.x+(tx-field.x)*smooth;
  field.y=snap?ty:field.y+(ty-field.y)*smooth;
  field.scale=sx;
  field.sy=sy;
  const title=field.overview?'近景跟拍':'全场视角';
  if(view.textContent!==title) view.textContent=title;
}

function buildRadarBg(arena) {
  const c = surface(320, 204);
  c.setTransform(320 / arena.width, 0, 0, 204 / arena.height, 0, 0);
  c.fillStyle = '#243731';
  c.fillRect(0, 0, arena.width, arena.height);
  c.strokeStyle = '#849572';
  c.lineWidth = 6;
  c.beginPath();
  for (const w of arena.walls) {
    c.moveTo(w.x1, w.y1);
    c.lineTo(w.x2, w.y2);
  }
  c.stroke();
  return c.canvas;
}

function map(field, engine) {
  const {arena,tanks}=engine;
  const c=radar;
  c.setTransform(1,0,0,1,0,0);
  c.drawImage(field.radarBg,0,0);
  c.setTransform(320/arena.width,0,0,204/arena.height,0,0);
  const {width,height}=arenaCanvas;
  const w=width/field.scale,h=height/field.sy;
  c.fillStyle='#ffffbb22';
  c.fillRect(field.x-w/2,field.y-h/2,w,h);
  c.strokeStyle='#ffedbe';
  c.lineWidth=6;
  c.strokeRect(field.x-w/2,field.y-h/2,w,h);
  for(const t of tanks) if(t.alive) {
    c.fillStyle='#fffbde';
    c.fillRect(t.x-17,t.y-17,34,34);
    c.fillStyle=t.color;
    c.fillRect(t.x-12,t.y-12,24,24);
  }
}

// Run on the spectator clock, independent of simulation speed and round changes.
function updateWind(field, dt) {
  field.windTime += dt;
  const age = field.windTime - field.gustStart;
  if (age >= field.gustLength) {
    field.gust = 0;
    field.gustStart = field.windTime + 6 + Math.random() * 4;
    field.gustLength = 4 + Math.random() * 2;
    return;
  }
  // Take 1.4 seconds to gather and a little longer to settle.
  const edge = clamp(Math.min(age / 1.4, (field.gustLength - age) / 1.8), 0, 1);
  field.gust = edge * edge * (3 - 2 * edge);
}

export const field = {
  overview:false,
  windTime:0,
  gustStart:1.5,
  gustLength:5,
  gust:0,
  async load() {
    await Promise.all(['grass','tank','wall','tread'].map(async name=>{
      const img=new Image();
      img.src='/art/'+name+'.png';
      await img.decode();
      art[name]=img;
    }));
    const tile=surface(1024,1024);
    tile.drawImage(art.grass,0,0,1024,1024);
    tile.fillStyle='#06476135';
    tile.fillRect(0,0,1024,1024);
    // Dappled shade in world space, continuous across the tile seams.
    const light=tile.getImageData(0,0,1024,1024);
    const data=light.data;
    const wave=2*Math.PI/1024;
    for(let y=0;y<1024;y++) for(let x=0;x<1024;x++) {
      const u=x*wave,v=y*wave;
      const i=(y*1024+x)*4;
      const noise=Math.sin(2*u+v+Math.sin(4*v))+.8*Math.cos(3*v-u)+.4*Math.sin(6*u-4*v);
      const sun=clamp(noise*.43,-.65,.52);
      data[i]*=1+sun*.88;
      data[i+1]*=.97+sun*.51;
      data[i+2]+=12+Math.abs(sun)*22;
    }
    tile.putImageData(light,0,0);
    this.tile=tile.canvas;
    const crater=surface(96,96);
    const burn=crater.createRadialGradient(48,48,5,48,48,48);
    burn.addColorStop(0,'#1b1716e0');
    burn.addColorStop(1,'#2e210d00');
    crater.fillStyle=burn;
    crater.fillRect(0,0,96,96);
    this.crater=crater.canvas;
    this.grass=tile.createPattern(tile.canvas,'repeat');
    this.grass.setTransform(new DOMMatrix().scale(370/1024));
    const tread=surface(160,33);
    tread.drawImage(art.tread,0,134,2172,441,0,0,160,33);
    art.wheels=tread.canvas;
    art.wallSprites=makeWallSprites();
    const badge=document.querySelector('#badge').getContext('2d');
    badge.scale(3,3*pitch);
    drawTank(badge,{x:15,y:26,angle:-.35,color:'#ffb82e'});
  },
  draw(c,state,shrinkActive,frameDt=1/60) {
    const {engine,focusedBotId}=state;
    const {width:w,height:h}=c.canvas;
    // Upload every team before playback so bringing a new tank into view
    // doesn't require reading back and tinting the source art mid-frame.
    if(this.arena!==engine.arena) {
      if(c.region) {
        for(const set of [art.wallSprites.day, art.wallSprites.night]) {
          c.region(set.top); c.region(set.face); c.region(set.end);
        }
      }
      for(const tank of engine.tanks){
        const {hull,gun}=tankParts(tank);
        if(c.region) for(const img of [...hull,...gun]) c.region(img);
      }
    }
    // Stay with a nearby blast through the secondary fireballs. Explicit
    // camera choices, a new round or a resize always take precedence.
    const hold = !this.overview && !focusedBotId && this.arena===engine.arena &&
      this.frameWidth===w && this.frameHeight===h && !this.wasOverview &&
      state.shockwaves.some(f => f.maxLife-f.life < .62 &&
        Math.abs(f.x-this.x)*this.scale < w*.38 && Math.abs(f.y-this.y)*this.sy < h*.38);
    if (!hold) camera(this,engine,focusedBotId,w,h,frameDt);
    this.frameWidth=w;
    this.frameHeight=h;
    this.wasOverview=this.overview;
    const {scale:s,sy,x,y,arena}=this;
    c.save();
    c.imageSmoothingEnabled=true;
    c.translate(Math.round(w/2-x*s),Math.round(h/2-y*sy));
    c.scale(s,sy);
    const left=x-w/s/2-2,top=y-h/sy/2-2;
    if(state.running || engine.tick===0) updateWind(this,frameDt);
    if(c.ground) c.ground(this,state,left,top,w/s+4,h/sy+4,shrinkActive);
    else {
      c.fillStyle=this.grass;
      c.fillRect(left,top,w/s+4,h/sy+4);
      c.fillStyle='#091c28a0';
      c.beginPath();
      c.rect(left,top,w/s+4,h/sy+4);
      c.rect(0,0,arena.width,arena.height);
      c.fill('evenodd');
    }
    // Parallel tracks persist briefly in the grass.
    for(const t of engine.tanks) if(t.alive) {
      // Only the chassis follows displacement. The gun uses the exact
      // engine angle, including while stopped or turning in place.
      const prev=this.headings.get(t.id);
      let a=prev?.a ?? t.angle;
      if(prev && engine.time>prev.time) {
        const dx=t.x-prev.x,dy=t.y-prev.y;
        if(Math.hypot(dx,dy)>.1) {
          const diff=Math.atan2(dy,dx)-a;
          // Pick the nearer track direction so reversing doesn't flip the hull.
          const turn=Math.atan2(Math.sin(2*diff),Math.cos(2*diff))/2;
          a+=turn*(1-Math.exp(-7*(engine.time-prev.time)));
        }
      }
      this.headings.set(t.id,{x:t.x,y:t.y,a,time:engine.time});
      const last=this.last.get(t.id);
      if(!last || Math.hypot(t.x-last.x,t.y-last.y)>4) {
        const mark={x:t.x,y:t.y,a,cs:Math.cos(a),sn:Math.sin(a),time:engine.time};
        this.last.set(t.id,mark);
        this.marks.push(mark);
      }
    }
    const cutoff=engine.time-3;
    while(this.markHead<this.marks.length && this.marks[this.markHead].time<cutoff) this.markHead++;
    if(this.markHead>=128 && this.markHead*2>=this.marks.length) {
      this.marks=this.marks.slice(this.markHead);
      this.markHead=0;
    }
    const right=left+w/s+4, bottom=top+h/sy+4;
    const minX=left-16, maxX=right+16, minY=top-16, maxY=bottom+16;
    c.fillStyle='#382d14';
    if(c.rotatedRect) {
      for(let i=this.markHead;i<this.marks.length;i++) {
        const m=this.marks[i];
        if(m.x<minX || m.x>maxX || m.y<minY || m.y>maxY) continue;
        const alpha=.26*(1-(engine.time-m.time)/3);
        c.rotatedRect(m.x,m.y,-3,-11,5,4,m.cs,m.sn,'#382d14',alpha);
        c.rotatedRect(m.x,m.y,-3,7,5,4,m.cs,m.sn,'#382d14',alpha);
      }
    } else {
      for(let i=this.markHead;i<this.marks.length;i++) {
        const m=this.marks[i];
        if(m.x<minX || m.x>maxX || m.y<minY || m.y>maxY) continue;
        c.save();
        c.globalAlpha=.26*(1-(engine.time-m.time)/3);
        c.translate(m.x,m.y);
        c.rotate(m.a);
        c.fillRect(-3,-11,5,4);
        c.fillRect(-3,7,5,4);
        c.restore();
      }
    }
    for(const t of state.wrecks) {
      if(t.x<left-30 || t.x>right+30 || t.y<top-30 || t.y>bottom+30) continue;
      c.drawImage(this.crater,t.x-27,t.y-27,54,54);
    }
    if(!c.ground && state.theme==='neon') {
      c.fillStyle='#12254ca6';
      c.fillRect(left,top,w/s+4,h/sy+4);
    }
    drawWalls(c,this.wallData,left,top,right,bottom,state.theme==='neon');
    if(radar.canvas.hidden!==this.overview) radar.canvas.hidden=this.overview;
    if(!this.overview && (this.mapArena!==arena || engine.time-this.mapTime>=.05)) {
      map(this,engine);
      this.mapTime=engine.time;
      this.mapArena=arena;
    }
  },
  units(c,state,label) {
    const {engine,focusedBotId}=state;
    const live=engine.tanks.filter(t=>t.alive && Math.abs(t.x-this.x)<c.canvas.width/(2*this.scale)+90 && Math.abs(t.y-this.y)<c.canvas.height/(2*this.sy)+65).sort((a,b)=>a.y-b.y);
    for(const t of live) {
      if(t.id===focusedBotId || t.outsideTimer>0) {
        c.strokeStyle=t.outsideTimer>0?'#ff5836':'#ffef95';
        c.lineWidth=1.2;
        c.beginPath();
        c.arc(t.x,t.y,23,0,Math.PI*2);
        c.stroke();
      }
      if(Math.abs(t.x-this.x)>c.canvas.width/(2*this.scale)+40 || Math.abs(t.y-this.y)>c.canvas.height/(2*this.sy)+60) continue;
      drawTank(c,t,this.headings.get(t.id).a);
    }
    c.scale(1,1/pitch);
    drawEffects(c,state,this);
    const dpr=this.dpr||1;
    const size=Math.round(clamp((this.scale/dpr)*4.5,11,16)*dpr);
    c.scale(1/this.scale,1/this.scale);
    c.font='bold '+size+'px monospace';
    c.textBaseline='middle';
    c.textAlign='center';
    for(const t of live) {
      const name=label(t.name,state.labelMode,focusedBotId===t.id);
      if(!name) continue;
      const x=Math.round(t.x*this.scale),y=Math.round(t.y*this.sy-22*this.scale-size);
      if(c.label){c.label(name,x,y,size,t.color,dpr);continue;}
      const pad=Math.round(10*dpr),bar=Math.round(5*dpr);
      const w=Math.ceil(c.measureText(name).width/2)+pad;
      c.fillStyle='#101b21dd';
      c.fillRect(x-w,y-size/2-pad/2,w*2,size+pad);
      c.fillStyle=t.color;
      c.fillRect(x-w,y-size/2-pad/2,bar,size+pad);
      c.fillStyle='#fffce2';
      c.fillText(name,x+Math.round(2*dpr),y+Math.round(dpr));
    }
  }
};
