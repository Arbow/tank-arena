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
        vz:kind==='smoke'?random(6,23):random(3,blast?92:34),
        life:duration,maxLife:duration,size:size*random(.55,1.25),
        spin:random(-9,9),angle:a
      });
    }
  };
  if(blast) {
    emit('flame',16,110,.5,11);
    emit('metal',13,120,.92,2.3);
    emit('spark',34,225,.6,1);
    emit('smoke',10,61,1.45,13);
    state.shockwaves.push({x,y,life:.46,maxLife:.46});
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
    state[key]=state[key].filter(f=>(f.life-=dt)>0);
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
function glow(c,x,y,r) {
  c.drawImage(halo,x-r,y-r,r*2,r*2);
}

export function drawEffects(c,state) {
  c.save();
  for(const b of state.engine.bullets) {
    const y=b.y*pitch-8;
    const points=b.trail;
    c.fillStyle='#20242266';
    c.fillRect(b.x-1,y+9,5,2);
    for(let i=1;i<points.length;i++) {
      const k=i/points.length;
      c.globalAlpha=k*k*.83;
      c.lineWidth=.25+k*2.7;
      c.strokeStyle=i<5?'#ff7b19':'#ffdf62';
      c.beginPath();
      c.moveTo(points[i-1].x,points[i-1].y*pitch-8);
      c.lineTo(points[i].x,points[i].y*pitch-8);
      c.stroke();
    }
    c.globalAlpha=1;
    glow(c,b.x,y,10);
    c.save();
    c.translate(b.x,y);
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
  for(const f of state.shockwaves) {
    const k=f.life/f.maxLife;
    const r=5+42*(1-k*k);
    c.globalAlpha=k;
    c.strokeStyle='#ffda78';
    c.lineWidth=2*k;
    c.beginPath();
    c.ellipse(f.x,f.y*pitch,r,r*pitch,0,0,tau);
    c.stroke();
    glow(c,f.x,f.y*pitch-7,48);
  }
  for(const f of state.muzzleFlashes) {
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
    c.globalAlpha=Math.min(1,k*2);
    if(p.kind==='smoke') {
      const r=s*(1.7-k);
      c.globalAlpha=k*(1-k)*1.9* Math.min(1,(1-k)*2.6);
      c.drawImage(smoke,x-r,y-r,2*r,2*r);
    } else if(p.kind==='flame') {
      const r=s*(1.2-k*.6);
      glow(c,x,y,r*2.2);
      c.fillStyle=k>.72?'#fff9b5':k>.34?'#ffbb23':'#ed5318';
      c.fillRect(x-r*.67,y-r*.32,r*1.34,r*.64);
      c.fillRect(x-r*.51,y-r*.51,r*1.02,r*1.02);
      c.fillRect(x-r*.29,y-r*.73,r*.58,r*1.46);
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
