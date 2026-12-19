import {GAME_CONSTANTS} from '/engine.mjs';
import {Tracks} from './tracks.js';
import {drawEffects} from './effects.js';
// Coordinates remain in engine units. Height is measured along screen -Y.
const pitch = .72;
const art = {};
const parts = new Map();
const view = document.querySelector('#view');
const radar = document.querySelector('#radar').getContext('2d');
const arenaCanvas = document.querySelector('#arena-canvas');
const clamp = (v, low, high) => Math.max(low, Math.min(v,high));
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerpAngle = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

function tankPose(t, interp, currHeading) {
  const alpha = interp?.alpha ?? 1;
  if (alpha >= 1 || !interp?.ready) {
    return { x: t.x, y: t.y, angle: t.angle, heading: currHeading };
  }
  const p = interp.tanks.get(t.id);
  if (!p || !p.alive) {
    return { x: t.x, y: t.y, angle: t.angle, heading: currHeading };
  }
  return {
    x: p.x + (t.x - p.x) * alpha,
    y: p.y + (t.y - p.y) * alpha,
    angle: lerpAngle(p.angle, t.angle, alpha),
    heading: lerpAngle(p.heading, currHeading, alpha),
  };
}

function surface(w,h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas.getContext('2d');
}

// Hull and turret have separate pivots and share the blue team-color mask.
function slice(color, turret, shade) {
  const c = surface(turret ? 160 : 144, turret ? 64 : 96);
  c.imageSmoothingQuality="high";
  const {width:w, height:h} = c.canvas;
  if (turret) {
    // Keep the turret and its mounting brackets. Center one reinforced barrel
    // from the source sheet in the second half of the slice.
    c.drawImage(art.tank,111,797,511,410,0,0,80,64);
    c.drawImage(art.tank,591,899,546,108,80,20,80,24);
  } else c.drawImage(art.hull,8,34,1514,956,0,0,w,h);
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

// Extrude only the silhouette below the deck. Lights, vents and livery
// belong to one surface, even when looking straight at the nose or rear.
function chassisLayer(deck,steel) {
  const c=surface(deck.width,deck.height);
  c.drawImage(deck,0,0);
  c.globalCompositeOperation='source-in';
  c.fillStyle=steel;
  c.fillRect(0,0,deck.width,deck.height);
  return c.canvas;
}

// A single vertical rear plate, projected between the track ends.
function rearPlate() {
  const c=surface(60,18);
  c.fillStyle='#0d101b';
  c.fillRect(0,0,60,15);
  c.fillRect(5,15,50,3);
  c.fillStyle='#575966';
  c.fillRect(2,1,56,11);
  c.fillStyle='#353744';
  c.fillRect(2,3,56,9);
  c.fillRect(7,12,46,3);
  c.fillStyle='#1a1d2c';
  c.fillRect(15,4,30,7);
  c.fillStyle='#454958';
  c.fillRect(17,5,26,4);
  for(const x of [6,50]) {
    c.fillStyle='#11121e';
    c.fillRect(x,5,5,6);
    c.fillStyle='#96949a';
    c.fillRect(x,5,4,3);
  }
  return c.canvas;
}

function tankParts(t) {
  if (!parts.has(t.color)) {
    const deck=slice(t.color,false,1.03);
    if(!art.chassis) {
      art.chassis=['#080a11','#242632','#414451'].map(color=>chassisLayer(deck,color));
    }
    const hull=[...art.chassis,deck];
    const gun = [0,.57,.85,1.18].map(s=>slice(t.color,true,s));
    parts.set(t.color,{hull,gun});
  }
  return parts.get(t.color);
}

const gunScale=.91;
function drawGun(c,img,bodyOnly=false) {
  c.drawImage(img,0,0,80,64,-22,-16,40,32);
  // The tank stack is in half units. Share the engine's muzzle radius.
  if(!bodyOnly) c.drawImage(img,80,0,80,64,16,-16,2*GAME_CONSTANTS.BARREL_LEN/gunScale-16,32);
}

// Bake padded masks once. All teams share the same silhouettes.
function shadowStamp(img,blur,turret=false) {
  const ink=surface(224,176);
  if(turret) {
    ink.translate(112,88);
    ink.scale(2*gunScale,2*gunScale);
    drawGun(ink,img);
  } else ink.drawImage(img,40,40);
  const c=surface(224,176);
  c.filter='blur('+blur+'px)';
  c.drawImage(ink.canvas,0,0);
  c.filter='none';
  c.globalCompositeOperation='source-in';
  c.fillStyle='#07171c';
  c.fillRect(0,0,224,176);
  return c.canvas;
}

function shadowPart(c,img,x,y,angle,opacity) {
  c.save();
  c.globalAlpha=opacity;
  c.translate(x,y);
  c.rotate(angle);
  c.drawImage(img,-28,-22,56,44);
  c.restore();
}

function drawTank(c,t,heading=t.angle,field,tx=t.x,ty=t.y,gunAngle=t.angle) {
  const {hull,gun}=tankParts(t);
  const hullAngle=heading;
  // Stack the shared slices directly on the visible canvas. Transferring a
  // freshly rotated offscreen texture for each moving tank stalls ArkWeb.
  c.save();
  c.translate(tx,ty);
  shadowPart(c,art.gunShadow,4,6,gunAngle,.23);
  shadowPart(c,art.hullShadow,2,3.3,heading,.42);
  shadowPart(c,art.contactShadow,.1,.58,heading,.68);
  c.save();
  c.scale(.5,.5/pitch);
  function layer(img,z,x=0,y=0,size=1,bodyOnly=false) {
    c.save();
    c.translate(x*2,y*2-z);
    c.scale(size,pitch*size);
    c.rotate(img.width===144 ? hullAngle : gunAngle);
    if (img.width===144) c.drawImage(img,-36,-24,72,48);
    else drawGun(c,img,bodyOnly);
    c.restore();
  }
  layer(hull[0],0,0,0,.94);
  layer(hull[1],3,0,0,.96);
  layer(hull[1],6);
  layer(hull[2],9);
  // Project the road wheels onto the visible vertical flank of the hull.
  const cs=Math.cos(hullAngle),sn=Math.sin(hullAngle);
  if(Math.abs(cs)>.06) {
    const side=Math.sign(cs)*23;
    c.save();
    c.translate(-sn*side,cs*side*pitch-12);
    c.transform(cs,sn*pitch,0,1,0,0);
    c.imageSmoothingEnabled=true;
    c.drawImage(art.wheels,-33,0,66,13);
    c.restore();
  }
  if(sn<-.06) {
    c.save();
    c.translate(-34.5*cs,-34.5*sn*pitch-10);
    c.transform(-sn,cs*pitch,0,1,0,0);
    c.drawImage(art.rear,-14,0,28,8);
    c.restore();
  }
  layer(hull[3],11);
  c.restore();
  if(field && !field.overview) drawTips(c,tx,ty,cs,sn,field.tallGrass);
  c.scale(.5,.5/pitch);
  c.globalAlpha=.58;
  layer(gun[0],11,1,1,gunScale,true);
  c.globalAlpha=1;
  layer(gun[0],12,0,0,gunScale,true);
  layer(gun[1],14,0,0,gunScale,true);
  layer(gun[2],16.5,0,0,gunScale);
  layer(gun[3],18,0,0,gunScale);
  c.restore();
}

// Sparse clumps anchored to the same world-space tile as the terrain.
// Sample its local shade once so sunlit and shaded grass meet the tracks.
function makeGrassSprites(tile) {
  const sample=surface(128,128);
  sample.drawImage(tile,0,0,128,128);
  art.groundColors=sample.getImageData(0,0,128,128).data;
  const colors=[
    ['#142f21','#356228','#70922c'],
    ['#213c1e','#56862b','#a1ba34'],
    ['#364c1e','#80a22c','#ceda54'],
    ['#12232c','#1b3b39','#3c6351'],
  ];
  art.clumps=colors.map(palette=>{
    const c=surface(12,16);
    for(const [x,h,lean] of [[2,10,-2],[5,16,2],[8,12,3]]) {
      for(let i=0;i<h;i++) {
        const k=i/h;
        c.globalAlpha=Math.min(1,k*3);
        c.fillStyle=palette[k>.77?2:k>.34?1:0];
        c.fillRect(x+Math.round(lean*k*k),15-i,k>.7?1:2,1);
      }
    }
    return c.canvas;
  });
}

// Sparse, stationary tufts. A root belongs to a terrain cell for the whole
// round, including the frames before a tank arrives and after it leaves.
const grassCell=12;
function plantGrass(arena) {
  const cols=Math.ceil(arena.width/grassCell), rows=Math.ceil(arena.height/grassCell);
  const roots=new Array(cols*rows);
  let seed=3917;
  const random=()=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/4294967296;
  };
  for(let j=0;j<rows;j++) for(let i=0;i<cols;i++) {
    const x=(i+random())*grassCell,y=(j+random())*grassCell;
    if(x>=arena.width || y>=arena.height || random()>.52) continue;
    const k=4*((Math.floor(y*128/370)&127)*128+(Math.floor(x*128/370)&127));
    const g=art.groundColors[k+1];
    if(g-Math.max(art.groundColors[k],art.groundColors[k+2])<22) continue;
    roots[j*cols+i]={x,y,h:3.4+random()*1.7,flip:random()<.5?1:-1,
      phase:.054*x-.026*y,
      shade:g<114?0:g<170?1:2,pressure:0};
  }
  return {cols,rows,roots};
}

function drawMeadow(c,field,left,top,right,bottom,night) {
  const grass=field.tallGrass;
  const {roots,cols,rows}=grass;
  const x0=Math.max(0,Math.floor((left-6)/grassCell)),x1=Math.min(cols,Math.ceil((right+6)/grassCell));
  const y0=Math.max(0,Math.floor(top/grassCell)),y1=Math.min(rows,Math.ceil((bottom+6)/grassCell));
  grass.x0=x0; grass.x1=x1; grass.y0=y0; grass.y1=y1;
  for(let j=y0;j<y1;j++) for(let i=x0;i<x1;i++) {
    const root=roots[j*cols+i];
    if(root) root.pressure=0;
  }
  field.tracks.pressGrass(grass,grassCell);
  const gustAmp=field.gust*1.8, gustTime=field.windTime*2.35;
  const clumps=art.clumps;
  if(c.skewSprite) {
    for(let j=y0;j<y1;j++) {
      const row=j*cols;
      for(let i=x0;i<x1;i++) {
        const root=roots[row+i];
        if(!root) continue;
        const pressure=root.pressure;
        const height=root.h*(1-.84*pressure);
        const lean=gustAmp ? .9+gustAmp*Math.sin(root.phase-gustTime) : .9;
        const sprite=clumps[night?3:root.shade];
        root.height=height;
        root.lean=lean;
        root.sprite=sprite;
        if(pressure>=.98) continue;
        c.skewSprite(sprite,root.x,root.y,root.flip,lean,1.65,height,.48*(1-pressure));
      }
    }
    return;
  }
  c.save();
  for(let j=y0;j<y1;j++) for(let i=x0;i<x1;i++) {
    const root=roots[j*cols+i];
    if(!root) continue;
    const {x,y,pressure}=root;
    const height=root.h*(1-.84*pressure);
    const lean=gustAmp ? .9+gustAmp*Math.sin(root.phase-gustTime) : .9;
    root.height=height;
    root.lean=lean;
    root.sprite=clumps[night?3:root.shade];
    if(pressure>=.98) continue;
    c.globalAlpha=.48*(1-pressure);
    c.save();
    c.transform(root.flip,0,-lean/height,1,x,y);
    c.drawImage(root.sprite,-1.65,-height,3.3,height);
    c.restore();
  }
  c.restore();
}

// Restore only the tips actually crossing the foreground edge. The lower
// blades remain under the cast shadow. Never draw stems over wheel hubs.
function drawTips(c,tx,ty,cs,sn,grass) {
  const {cols,roots,x0,x1,y0,y1}=grass;
  const ax=Math.abs(cs),ay=Math.abs(sn),half=16*ax+11.6*ay;
  const first=Math.max(x0,Math.floor((tx-half)/grassCell));
  const last=Math.min(x1,Math.ceil((tx+half)/grassCell));
  c.save();
  for(let j=Math.max(y0,Math.floor((ty-20)/grassCell));j<y1 && j*grassCell<ty+26;j++) {
    for(let i=first;i<last;i++) {
      const root=roots[j*cols+i];
      if(!root || root.height<2) continue;
      const dx=root.x-tx;
      if(Math.abs(dx)>=half) continue;
      const edge=Math.min(ay>.001?(16-Math.sign(sn)*cs*dx)/ay:Infinity,
                          ax>.001?(11.6+Math.sign(cs)*sn*dx)/ax:Infinity);
      const gap=root.y-ty-edge;
      if(gap<=0 || gap>=root.height || Math.abs(cs*edge-sn*dx)<6) continue;
      const tip=Math.min(root.height-gap,1.35);
      c.globalAlpha=.48*(1-root.pressure)*Math.min(1,gap/2,root.height-gap,half-Math.abs(dx));
      c.save();
      c.transform(root.flip,0,-root.lean/root.height,1,dx,root.y-ty);
      c.drawImage(root.sprite,0,0,12,16*tip/root.height,-1.65,-gap-tip,3.3,tip);
      c.restore();
    }
  }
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
      depth:Math.max(y1,y2),
      minX:x-14, maxX:(vertical?x:x+spanLen)+18,
      minY:y-20, maxY:(vertical?y+spanLen:y)+18,
    };
  }).sort((a,b)=>a.depth-b.depth);
}

function drawWallBases(c, wallData, visible, left, top, right, bottom, night) {
  visible.length = 0;
  for (const w of wallData) {
    if (w.maxX < left || w.minX > right || w.maxY < top || w.minY > bottom) continue;
    visible.push(w);
  }
  if (!visible.length) return;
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
}

// Merge walls and tanks by ground depth. A wall in front must cover both
// the tracks and the tank's shadow. Keep faces below caps at wall junctions.
function drawMasonry(c, visible, start, depth, sprites) {
  let end = start;
  while (end < visible.length && visible[end].depth <= depth) end++;
  for (let j = start; j < end; j++) {
    const w = visible[j];
    if (w.vertical) {
      c.drawImage(sprites.end, w.x - 5, w.y + w.spanLen - 6, 10, 11);
    } else {
      for (let i = 0; i < w.count; i++) {
        c.drawImage(sprites.face, w.x + i * w.tileSpan - 5, w.y - 6, w.tileSpan + .2, 11);
      }
    }
  }
  for (let j = start; j < end; j++) {
    const w = visible[j];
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
  return end;
}

function camera(field,engine,focus,w,h,frameDt=1/60,interp=null,speed=1,blast=null) {
  const {arena,tanks}=engine;
  const fresh = field.arena!==arena;
  const live=tanks.filter(t=>t.alive);
  const target=live.find(t=>t.id===focus) || live.find(t=>t.id===field.target);
  if(fresh || !target) {
    if(fresh) {
      field.wallData=buildWallData(arena);
      field.tallGrass=plantGrass(arena);
      field.radarBg=buildRadarBg(arena);
      field.arena=arena;
    }
    // Prefer a group of opponents at spawn; mid-round also bias near current view
    // so switching targets doesn't whip unnecessarily across the whole arena.
    const score=t=>live.reduce((s,u)=>s+Math.exp(-Math.hypot(t.x-u.x,t.y-u.y)/145),0)
      + (!fresh ? .65*Math.exp(-Math.hypot(t.x-field.x,t.y-field.y)/240) : 0);
    field.target=live.sort((a,b)=>score(b)-score(a))[0]?.id;
  }
  const dpr=field.dpr||1;
  const cw=w/dpr,ch=h/dpr;
  const follow=live.find(t=>t.id===focus) || live.find(t=>t.id===field.target);
  const fit=Math.min((cw-42)/arena.width,Math.max(120,ch-215)/(arena.height*pitch));
  const zoom=field.overview?fit:Math.max(fit,Math.min(4.5,Math.max(2.6,cw/375)));
  const sx=zoom*dpr,sy=sx*pitch;
  const centre=(v,dim,half)=>half>=dim/2?dim/2:clamp(v,half,dim-half);
  const fp=follow ? tankPose(follow,interp,follow.angle) : null;
  let fx=fp ? fp.x : field.x;
  let fy=fp ? fp.y : field.y;
  // Smoothly frame nearby opponents with C1 smoothstep weights so multiple
  // nearby tanks never cause winner-takes-all target flip-flops.
  if(fp && !focus && !field.overview) {
    let sumX=0, sumY=0, sumW=0;
    for(const u of live) {
      if(u===follow) continue;
      const up=tankPose(u,interp,u.angle);
      const d=Math.hypot((fp.x-up.x)/cw,(fp.y-up.y)*pitch/ch)*zoom;
      const rw=smoothstep(.92,.42,d);
      if(rw>0) {
        sumX+=(up.x-fp.x)*rw;
        sumY+=(up.y-fp.y)*rw;
        sumW+=rw;
      }
    }
    if(sumW>0) {
      let ox=sumX/(1+sumW), oy=sumY/(1+sumW);
      const offR=Math.hypot(ox/cw,oy*pitch/ch)*zoom;
      if(offR>.28) {
        const k=.28/offR;
        ox*=k;
        oy*=k;
      }
      fx+=ox;
      fy+=oy;
    }
  }
  if(blast) {
    // Anchor gently toward a nearby blast instead of hard-freezing camera motion.
    if(field.holdBlast!==blast) {
      field.holdBlast=blast;
      field.holdX=field.x+(blast.x-field.x)*.35;
      field.holdY=field.y+(blast.y-field.y)*.35;
    }
    fx=field.holdX;
    fy=field.holdY;
  } else {
    field.holdBlast=null;
  }
  const halfW=w/sx/2-46, halfH=h/sy/2-68;
  const tx=field.overview?arena.width/2:centre(fx,arena.width,halfW);
  const ty=field.overview?arena.height/2:centre(fy,arena.height,halfH);
  const snap=fresh || field.scale!==sx;
  if(snap) {
    field.x=tx;
    field.y=ty;
    field.vx=0;
    field.vy=0;
  } else {
    // Exact critically damped spring: C1 continuous velocity, zero overshoot.
    const speedScale=Math.sqrt(clamp(speed||1,1,4));
    const omega=(blast ? 3.8 : (focus ? 7.2 : 5.6))*speedScale;
    const maxSpeed=520*speedScale;
    const maxDist=(maxSpeed*Math.E)/omega;
    let dx=field.x-tx, dy=field.y-ty;
    const dist=Math.hypot(dx,dy);
    let gx=tx, gy=ty;
    if(dist>maxDist) {
      const k=maxDist/dist;
      dx*=k; dy*=k;
      gx=field.x-dx; gy=field.y-dy;
    }
    const e=Math.exp(-omega*frameDt);
    const vx=field.vx||0, vy=field.vy||0;
    const cx=vx+omega*dx, cy=vy+omega*dy;
    const nx=gx+(dx+cx*frameDt)*e;
    const ny=gy+(dy+cy*frameDt)*e;
    field.vx=(vx-omega*cx*frameDt)*e;
    field.vy=(vy-omega*cy*frameDt)*e;
    const clampedX=field.overview?nx:centre(nx,arena.width,halfW);
    const clampedY=field.overview?ny:centre(ny,arena.height,halfH);
    if(clampedX!==nx) field.vx=0;
    if(clampedY!==ny) field.vy=0;
    field.x=clampedX;
    field.y=clampedY;
  }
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
  vx:0,
  vy:0,
  holdBlast:null,
  holdX:0,
  holdY:0,
  tracks:new Tracks(),
  visibleWalls:[],
  windTime:0,
  gustStart:1.5,
  gustLength:5,
  gust:0,
  async load() {
    await Promise.all(['grass','tank','hull','wall','tread'].map(async name=>{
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
    makeGrassSprites(this.tile);
    const dust=surface(48,48);
    const puff=dust.createRadialGradient(24,24,0,24,24,24);
    puff.addColorStop(0,'#ebc577');
    puff.addColorStop(.55,'#dcaf6388');
    puff.addColorStop(1,'#c69c5200');
    dust.fillStyle=puff;
    dust.fillRect(0,0,48,48);
    this.dust=dust.canvas;
    const crater=surface(96,96);
    const burn=crater.createRadialGradient(48,48,5,48,48,48);
    burn.addColorStop(0,'#1b1716e0');
    burn.addColorStop(1,'#2e210d00');
    crater.fillStyle=burn;
    crater.fillRect(0,0,96,96);
    this.crater=crater.canvas;
    this.grass=tile.createPattern(tile.canvas,'repeat');
    this.grass.setTransform(new DOMMatrix().scale(370/1024));
    // Join the outer three wheels on each end, preserving both track curves.
    const tread=surface(160,42);
    tread.drawImage(art.tread,0,134,856,441,0,0,81,42);
    tread.drawImage(art.tread,1346,134,826,441,81,0,79,42);
    art.wheels=tread.canvas;
    art.rear=rearPlate();
    art.wallSprites=makeWallSprites();
    const {hull,gun}=tankParts({color:'#ffb82e'});
    art.contactShadow=shadowStamp(hull[0],3.6);
    art.hullShadow=shadowStamp(hull[0],8.5);
    art.gunShadow=shadowStamp(gun[0],11,true);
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
        c.region(art.rear);
        c.region(art.contactShadow);
        c.region(art.hullShadow);
        c.region(art.gunShadow);
        for(const clump of art.clumps) c.region(clump);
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
    const blast = !this.overview && !focusedBotId && this.arena===engine.arena &&
      this.frameWidth===w && this.frameHeight===h && !this.wasOverview
      ? state.shockwaves.find(f => f.maxLife-f.life < .62 &&
          Math.abs(f.x-this.x)*this.scale < w*.38 && Math.abs(f.y-this.y)*this.sy < h*.38) || null
      : null;
    camera(this,engine,focusedBotId,w,h,frameDt,state.interp,state.speed,blast);
    this.frameWidth=w;
    this.frameHeight=h;
    this.wasOverview=this.overview;
    const {scale:s,sy,x,y,arena}=this;
    c.save();
    c.imageSmoothingEnabled=true;
    c.translate(w/2-x*s,h/2-y*sy);
    c.scale(s,sy);
    const left=x-w/s/2-2,top=y-h/sy/2-2;
    if(state.running || engine.tick===0) updateWind(this,frameDt);
    const right=left+w/s+4, bottom=top+h/sy+4;
    this.tracks.sample(engine);
    this.tracks.prepare(state,left,top,right,bottom,this.overview);
    if(c.ground) c.ground(this,state,left,top,w/s+4,h/sy+4,shrinkActive);
    else {
      c.fillStyle=this.grass;
      c.fillRect(left,top,w/s+4,h/sy+4);
      c.fillStyle='#091c28a0';
      c.beginPath();
      c.rect(left,top,w/s+4,h/sy+4);
      c.rect(0,0,arena.width,arena.height);
      c.fill('evenodd');
      this.tracks.drawCanvas(c);
    }
    if(!this.overview) drawMeadow(c,this,left,top,right,bottom,state.theme==='neon');
    for(const t of state.wrecks) {
      if(t.x<left-30 || t.x>right+30 || t.y<top-30 || t.y>bottom+30) continue;
      c.drawImage(this.crater,t.x-27,t.y-27,54,54);
    }
    if(!c.ground && state.theme==='neon') {
      c.fillStyle='#12254ca6';
      c.fillRect(left,top,w/s+4,h/sy+4);
    }
    if(!this.overview) this.tracks.drawDust(c,this.dust,engine.time,left,top,right,bottom);
    drawWallBases(c,this.wallData,this.visibleWalls,left,top,right,bottom,state.theme==='neon');
    if(radar.canvas.hidden!==this.overview) radar.canvas.hidden=this.overview;
    if(!this.overview && (this.mapArena!==arena || engine.time-this.mapTime>=.05)) {
      map(this,engine);
      this.mapTime=engine.time;
      this.mapArena=arena;
    }
  },
  units(c,state,label) {
    const {engine,focusedBotId,interp}=state;
    const maxDX=c.canvas.width/(2*this.scale)+90, maxDY=c.canvas.height/(2*this.sy)+65;
    const live=[];
    for(const t of engine.tanks) {
      if(!t.alive) continue;
      const currH=this.tracks.poses.get(t.id)?.a ?? t.angle;
      const pose=tankPose(t,interp,currH);
      if(Math.abs(pose.x-this.x)<maxDX && Math.abs(pose.y-this.y)<maxDY) {
        live.push({t, x:pose.x, y:pose.y, angle:pose.angle, heading:pose.heading});
      }
    }
    live.sort((a,b)=>a.y-b.y);
    const sprites=state.theme==='neon'?art.wallSprites.night:art.wallSprites.day;
    let wallIndex=0;
    const drawMaxDX=c.canvas.width/(2*this.scale)+40, drawMaxDY=c.canvas.height/(2*this.sy)+60;
    for(const item of live) {
      const {t,x,y,angle,heading}=item;
      wallIndex=drawMasonry(c,this.visibleWalls,wallIndex,y,sprites);
      if(t.id===focusedBotId || t.outsideTimer>0) {
        c.strokeStyle=t.outsideTimer>0?'#ff5836':'#ffef95';
        c.lineWidth=1.2;
        c.beginPath();
        c.arc(x,y,23,0,Math.PI*2);
        c.stroke();
      }
      if(Math.abs(x-this.x)>drawMaxDX || Math.abs(y-this.y)>drawMaxDY) continue;
      drawTank(c,t,heading,this,x,y,angle);
    }
    drawMasonry(c,this.visibleWalls,wallIndex,Infinity,sprites);
    c.scale(1,1/pitch);
    drawEffects(c,state,this);
    const dpr=this.dpr||1;
    const size=Math.round(clamp((this.scale/dpr)*4.5,11,16)*dpr);
    c.scale(1/this.scale,1/this.scale);
    c.font='bold '+size+'px monospace';
    c.textBaseline='middle';
    c.textAlign='center';
    for(const {t,x:tx,y:ty} of live) {
      const name=label(t.name,state.labelMode,focusedBotId===t.id);
      if(!name) continue;
      if(c.label){c.label(name,tx*this.scale,ty*this.sy-22*this.scale-size,size,t.color,dpr);continue;}
      const x=Math.round(tx*this.scale),y=Math.round(ty*this.sy-22*this.scale-size);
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
