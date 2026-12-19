import {blastRadius} from './tracks.js';
// Visual events never feed back into engine state.
const pitch = .72;
const random = (lo,hi) => lo+Math.random()*(hi-lo);
const tau = Math.PI*2;

export function burst(state, event) {
  const {x,y,type,angle}=event;
  const blast=type==='kill'||type==='shrink_kill';
  const muzzle=type==='fire';
  const emit=(kind,n,speed,life,size)=>{
    for(let i=0;i<n;i++){
      const a=muzzle ? angle+random(-.5,.5) : random(0,tau);
      const v=random(.22,1)*speed;
      const duration=life*random(.58,1.25);
      state.particles.push({
        kind,x,y,z:muzzle?8:5,vx:v*Math.cos(a),vy:v*Math.sin(a),
        vz:kind==='smoke'?random(6,23):blast?random(24,143):random(3,34),
        life:duration,maxLife:duration,size:size*random(.55,1.25),
        spin:random(-9,9),angle:a
      });
    }
  };
  if(blast) {
    state.shockwaves.push(detonation(x,y));
    emit('metal',20,157,1.04,1.65);
    emit('soot',98,132,.85,.83);
    emit('ember',52,182,.94,.98);
    emit('spark',18,230,.48,.52);
  } else if(muzzle) {
    emit('spark',4,145,.16,.65);
    emit('smoke',3,55,.54,4.2);
    state.muzzleFlashes.push({x,y,angle,life:.12,maxLife:.12});
  } else {
    emit('spark',12,138,.28,.76);
    emit('metal',4,72,.33,1.1);
    emit('smoke',2,34,.47,3.3);
    state.muzzleFlashes.push({x,y,life:.10,maxLife:.10});
  }
}

export function updateEffects(state,dt) {
  for(const p of state.particles) {
    p.x+=p.vx*dt;
    p.y+=p.vy*dt;
    p.z+=p.vz*dt;
    if(p.kind!=='smoke') p.vz-=dt*218;
    if(p.z<0) {
      p.z=0;
      p.vz=Math.abs(p.vz)*.34;
    }
    const drag=Math.exp(-dt*(p.kind==='spark'?3:2));
    p.vx*=drag;
    p.vy*=drag;
    p.angle+=p.spin*dt;
  }
  for(const key of ['particles','shockwaves','muzzleFlashes']) {
    const list=state[key];
    if(!list.length) continue;
    let w=0;
    for(let i=0;i<list.length;i++) {
      const f=list[i];
      if((f.life-=dt)>0) list[w++]=f;
    }
    list.length=w;
  }
}

// Reuse soft halos and stepped smoke sprites across all impacts.
function stamp(glow) {
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=64;
  const c=canvas.getContext('2d');
  if(glow) {
    const g=c.createRadialGradient(32,32,0,32,32,32);
    g.addColorStop(0,'#fffac7');
    g.addColorStop(.19,'#ffbc33cc');
    g.addColorStop(.55,'#ff60165e');
    g.addColorStop(1,'#ff3d0000');
    c.fillStyle=g;
    c.fillRect(0,0,64,64);
  } else {
    for(const [x,y,r] of [[32,32,24],[19,30,17],[43,25,17],[31,16,14],[36,44,17]]) {
      for(const [offset,color] of [[0,'#272532'],[-3,'#494346'],[-7,'#77716b'],[-10,'#b5ac92']]) {
        c.fillStyle=color;
        const radius=r+offset;
        for(let i=-radius;i<=radius;i+=2) {
          const dx=2*Math.round(Math.sqrt(radius*radius-i*i)/2);
          c.fillRect(x-dx,y+i+offset/2,dx*2,2);
        }
      }
    }
  }
  return canvas;
}
const halo=stamp(true), smoke=stamp(false);
const ring=(()=>{
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=128;
  const c=canvas.getContext('2d');
  c.strokeStyle='#fffab9';
  c.lineWidth=1.4;
  c.beginPath();
  c.arc(64,64,60,0,tau);
  c.stroke();
  return canvas;
})();
function glow(c,x,y,r) {
  c.drawImage(halo,x-r,y-r,r*2,r*2);
}

// Each lobe has a hot core, a broken rim and an ash phase. Bake the small
// pixel sprites once so overlapping explosions need only texture draws.
function cloud(seed, colors) {
  const tile=document.createElement('canvas');
  tile.width=tile.height=48;
  const ctx=tile.getContext('2d');
  for(let y=-24;y<24;y++) for(let x=-24;x<24;x++) {
    const angle=Math.atan2(y,x);
    const folds=1.7*Math.sin(angle*5+seed)+1.2*Math.cos(angle*9-seed)
      +.8*Math.sin(x*.65+y*.33+seed)+.7*Math.cos(y*.92-x*.42);
    const radius=Math.hypot(x,y)+folds+random(-1.4,1.4);
    if(radius>20) continue;
    const shade=Math.floor(Math.max(0,radius+.07*y)*colors.length/22);
    ctx.fillStyle=colors[Math.min(shade,colors.length-1)];
    ctx.fillRect(x+24,y+24,1,1);
  }
  return tile;
}

const puffs=Array.from({length:6},(_,i)=>({
  fire:cloud(i,['#fffde0','#fffcb3','#fff884','#ffea41','#ffce24','#ff8d18','#be4015','#632a21','#35212a99']),
  ash:cloud(i,['#95887d','#83766b','#71645e','#665954','#554b48','#504341aa','#46373633'])
}));

function detonation(x,y) {
  const lobes=[];
  for(let i=0;i<23;i++) {
    const ground=i>=17;
    const a=i*2.4;
    const distance=ground?random(6,19):random(5,27);
    lobes.push({
      ...puffs[i%puffs.length],
      delay:ground?random(.23,.44):random(.01,.23),
      x:Math.cos(a)*distance,
      y:ground?random(3,14):Math.sin(a)*distance*.75-11,
      radius:random(6,11),
      rise:ground?5:random(18,38),
      duration:random(.29,.53)
    });
  }
  lobes.sort((a,b)=>a.y-b.y);
  return {x,y,lobes,life:1.65,maxLife:1.65};
}

const unit=v=>Math.max(0,Math.min(1,v));
function drawBlast(c,f) {
  const t=f.maxLife-f.life;
  c.save();
  c.translate(f.x,f.y*pitch);
  // Ground-level pressure wave and reflected light on the grass.
  for(let i=0;i<2;i++) {
    const u=unit((t-i*.075)/.63);
    if(!u || u===1) continue;
    c.globalAlpha=.85*(1-u);
    const r=blastRadius(u);
    c.drawImage(ring,-r,-r*pitch,r*2,r*2*pitch);
  }
  c.globalCompositeOperation='lighter';
  c.globalAlpha=unit(1-t/.68);
  glow(c,0,-8,72);
  if(t<.21) {
    c.globalAlpha=unit(1-t/.21);
    glow(c,0,-8,54);
    glow(c,0,-8,36);
    c.save();
    c.translate(0,-8);
    c.scale(1,.035);
    glow(c,0,0,70);
    c.restore();
  }
  c.globalCompositeOperation='source-over';
  c.imageSmoothingEnabled=false;
  for(const l of f.lobes) {
    const age=t-l.delay;
    if(age<=0) continue;
    const u=age/l.duration;
    const spread=1-Math.exp(-age*10);
    const x=l.x*spread+age*4;
    const y=l.y*spread-l.rise*age;
    const radius=l.radius*unit(age/.11)**.45;
    const smokeR=radius*(.9+age*1.35);
    c.globalAlpha=unit(u*1.4)*unit((1.18-age)/.82)*.53;
    c.drawImage(l.ash,x-smokeR,y-smokeR,2*smokeR,2*smokeR);
    if(u>=1) continue;
    const r=radius*(1-.68*u**3);
    c.globalAlpha=unit((1-u)*3);
    c.drawImage(l.fire,x-r,y-r,2*r,2*r);
    c.globalCompositeOperation='lighter';
    c.globalAlpha=unit((1-u)*1.1);
    glow(c,x,y,r*2.3);
    c.globalCompositeOperation='source-over';
  }
  c.restore();
}

export function drawEffects(c,state,view) {
  const halfW=c.canvas.width/(2*view.scale);
  const halfH=c.canvas.height/(2*view.scale);
  const outside=(x,y,pad)=>Math.abs(x-view.x)>halfW+pad || Math.abs(y-view.y*pitch)>halfH+pad;
  const interp=state.interp;
  const alpha=interp?.ready ? interp.alpha : 1;
  c.save();
  for(const b of state.engine.bullets) {
    let bx=b.x, by=b.y;
    if(alpha<1) {
      const pb=interp.bullets.get(b.id);
      if(pb && pb.bounces===b.bounces) {
        bx=pb.x+(b.x-pb.x)*alpha;
        by=pb.y+(b.y-pb.y)*alpha;
      } else if(!pb && b.bounces===0 && b.trail.length>=2) {
        const p0=b.trail[b.trail.length-2];
        bx=p0.x+(b.x-p0.x)*alpha;
        by=p0.y+(b.y-p0.y)*alpha;
      }
    }
    const y=by*pitch-8;
    if(outside(bx,y,48)) continue;
    const points=b.trail;
    c.fillStyle='#20242266';
    c.fillRect(bx-1,y+9,5,2);
    for(let i=1;i<points.length;i++) {
      const k=i/points.length;
      c.globalAlpha=k*k*.83;
      c.lineWidth=.25+k*2.7;
      c.strokeStyle=i<5?'#ff7b19':'#ffdf62';
      c.beginPath();
      c.moveTo(points[i-1].x,points[i-1].y*pitch-8);
      const px=i===points.length-1?bx:points[i].x;
      const py=i===points.length-1?by:points[i].y;
      c.lineTo(px,py*pitch-8);
      c.stroke();
    }
    c.globalAlpha=1;
    glow(c,bx,y,10);
    c.save();
    c.translate(bx,y);
    c.rotate(Math.atan2(b.vy*pitch,b.vx));
    c.fillStyle='#dc5410';
    c.fillRect(-5,-2,9,4);
    c.fillStyle='#ffcb30';
    c.fillRect(-7,-1.6,11,3.2);
    c.fillRect(4,-1,1,2);
    c.fillStyle='#fffce3';
    c.fillRect(-4,-1,8,2);
    c.restore();
  }
  for(const f of state.shockwaves) if(!outside(f.x,f.y*pitch,105)) drawBlast(c,f);
  for(const f of state.muzzleFlashes) {
    if(outside(f.x,f.y*pitch,30)) continue;
    const k=f.life/f.maxLife;
    c.save();
    c.globalAlpha=k;
    c.translate(f.x,f.y*pitch-8);
    glow(c,0,0,12+9*k);
    if(f.angle!==undefined) c.rotate(Math.atan2(Math.sin(f.angle)*pitch,Math.cos(f.angle)));
    for(let j=0;j<6;j++) {
      c.fillStyle=j%2?'#ffd146':'#fff8b5';
      c.fillRect(0,-.9,(j===0&&f.angle!==undefined?18:7)*k,1.8);
      c.rotate(tau/6);
    }
    c.restore();
  }
  for(const p of state.particles) {
    const k=p.life/p.maxLife;
    const {x,size:s}=p;
    const y=p.y*pitch-p.z;
    if(outside(x,y,16)) continue;
    c.globalAlpha=Math.min(1,k*2);
    if(p.kind==='smoke') {
      const r=s*(1.7-k);
      c.globalAlpha=k*(1-k)*1.9* Math.min(1,(1-k)*2.6);
      c.drawImage(smoke,x-r,y-r,2*r,2*r);
    } else if(p.kind==='soot' || p.kind==='ember') {
      c.fillStyle=p.kind==='soot'?'#1c181b':k>.75?'#ffda4f':'#ff6719';
      c.fillRect(x-s*.5,y-s*.5,s,s*1.27);
    } else if(p.kind==='spark') {
      c.strokeStyle=k>.6?'#fffabe':'#ff9a25';
      c.lineWidth=s;
      c.beginPath();
      c.moveTo(x,y);
      c.lineTo(x-p.vx*.042,y-(p.vy*pitch-p.vz)*.042);
      c.stroke();
      c.fillStyle='#fff4b1';
      c.fillRect(x-s/2,y-s/2,s,s);
    } else {
      c.save();
      c.translate(x,y);
      c.rotate(p.angle);
      c.fillStyle='#322e2a';
      c.fillRect(-s,-s*.5,2*s,s);
      c.fillStyle='#d4bc93';
      c.fillRect(-s,-s*.5,1.6*s,.4*s);
      c.restore();
    }
  }
  c.restore();
}
