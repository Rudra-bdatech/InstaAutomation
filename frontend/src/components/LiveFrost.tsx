import { useEffect, useRef } from 'react';

/* Live frost: now and then one patch of the screen freezes over with snow crystals, like a window
   in winter. It can be anywhere, also partly behind the card, and never looks the same twice: one
   large crystal and a few smaller ones, each growing its six arms from the middle until it meets a
   neighbour. After a moment it all melts in patches, and later another place freezes.

   The ice is drawn as a height map (how thick it is), only ever adding the newly grown bits. The
   graphics card then lights it from the top left, with shadows and sparkles, like a photo. */

const SIZE = 440;
const FIRST = 3; // seconds until the first patch
const HOLD = 4;
const MELT = 4.5;
const PAUSE = 6;
const CELL = 2; // how close two feathers may come

/** The plan of one crystal. All six arms follow it, so they come out alike. */
interface Crystal {
  id: number;
  every: number; // space between the side branches
  wave: number;
  shift: number;
  full: number; // how long the side branches get
}
/** A growing end: 0 is one of the six arms, 1 a side branch, 2 a twig on that. */
interface Tip {
  level: 0 | 1 | 2;
  crystal: Crystal;
  x: number;
  y: number;
  angle: number;
  length: number;
  done: number;
  next: number;
  wait: number;
}
const SPEED = [26, 19, 12];
const SIXTH = Math.PI / 3;

const VERTEX = 'attribute vec2 p;varying vec2 v;void main(){v=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=vec4(p,0.,1.);}';
const LIGHT = `precision highp float;
varying vec2 v; uniform sampler2D ice; uniform vec2 px;
float h(vec2 o){return texture2D(ice,v+o*px).a;}
float rnd(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float soft(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(rnd(i),rnd(i+vec2(1,0)),f.x),mix(rnd(i+vec2(0,1)),rnd(i+vec2(1,1)),f.x),f.y);}
float cloud(vec2 p){return soft(p)*.5+soft(p*2.1+7.)*.27+soft(p*4.3+3.)*.15+soft(p*9.1)*.08;}
void main(){
  vec2 at=v/px;                                    // in pixels
  float t=h(vec2(0));
  float near=(h(vec2(3,0))+h(vec2(-3,0))+h(vec2(0,3))+h(vec2(0,-3))+h(vec2(6,6))+h(vec2(-6,6))+h(vec2(6,-6))+h(vec2(-6,-6)))*.125;
  vec2 fine=vec2(h(vec2(-1,0))-h(vec2(1,0)),h(vec2(0,-1))-h(vec2(0,1)));
  vec2 wide=vec2(h(vec2(-4,0))-h(vec2(4,0)),h(vec2(0,-4))-h(vec2(0,4)));
  float patchy=cloud(at*.018+3.);                  // thicker here, thinner there
  float crumb=cloud(at*.33);
  vec3 n=normalize(vec3(fine*1.7+wide*1.1+(vec2(crumb,cloud(at*.33+9.))-.5)*.9*t,.75));
  vec3 l=normalize(vec3(-.62,-.6,.55));
  float lit=max(dot(n,l),0.);
  float shine=pow(max(dot(n,normalize(l+vec3(0,0,1))),0.),34.);
  float body=smoothstep(.02,.95,t*.75+near*.45)*(.8+patchy*.5);
  float glint=step(.9965,rnd(floor(at*.5)))*smoothstep(.25,.7,t)*(.4+lit);
  vec3 c=mix(vec3(.5,.63,.79),vec3(.95,.98,1.),smoothstep(.12,.95,lit));
  c=mix(c,vec3(.9,.95,1.),smoothstep(.55,1.,near)*.35)+shine*.5+glint*.8;
  float a=clamp(body*(.62+lit*.6)+shine*.35*t+glint*.7,0.,.97);
  float shade=clamp(h(vec2(-5,-5))*.6+h(vec2(-9,-9))*.4-t,0.,1.)*.4*(1.-a);
  gl_FragColor=vec4(min(c,1.)*a,a+shade);
}`;

/** Lights the height map. Without a graphics card the plain white ice is shown instead.
    Call it early and the result later: the card gets its program ready in between. */
function lighting(view: HTMLCanvasElement, sharp: number) {
  const gl = view.getContext('webgl', { premultipliedAlpha: true, antialias: false, failIfMajorPerformanceCaveat: true });
  if (!gl) {
    const plain = view.getContext('2d');
    return () => (ice: HTMLCanvasElement) => {
      plain?.clearRect(0, 0, view.width, view.height);
      plain?.drawImage(ice, 0, 0);
    };
  }
  const program = gl.createProgram() as WebGLProgram;
  for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, LIGHT]] as const) {
    const shader = gl.createShader(type) as WebGLShader;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  return () => {
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ])
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    gl.uniform2f(gl.getUniformLocation(program, 'px'), sharp / 2 / view.width, sharp / 2 / view.height);
    gl.viewport(0, 0, view.width, view.height);
    return (ice: HTMLCanvasElement) => {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, ice);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  };
}

const between = (from: number, to: number) => from + Math.random() * (to - from);

function crystals(): Tip[] {
  const tips: Tip[] = [];
  const spots: { x: number; y: number; size: number }[] = [];
  const add = (x: number, y: number, size: number, wait: number) => {
    spots.push({ x, y, size });
    const crystal = { id: spots.length, every: between(5, 7.5), wave: between(0.12, 0.3), shift: between(0, 6), full: between(0.42, 0.62) };
    const turn = between(0, SIXTH);
    for (let arm = 0; arm < 6; arm += 1)
      tips.push({ level: 0, crystal, x, y, angle: turn + arm * SIXTH, length: size, done: 0, next: 6, wait });
  };
  const big = between(88, 122);
  add(SIZE / 2, SIZE / 2, big, 0);
  const around = Math.round(between(5, 8));
  const start = between(0, 6);
  for (let i = 0; i < around; i += 1) {
    const angle = start + (i / around) * Math.PI * 2 + between(-0.25, 0.25);
    const size = between(22, 58);
    const away = big * 0.8 + size * between(0.55, 1);
    const x = SIZE / 2 + Math.cos(angle) * away;
    const y = SIZE / 2 + Math.sin(angle) * away;
    if (spots.slice(1).every((s) => Math.hypot(s.x - x, s.y - y) > (s.size + size) * 0.62)) add(x, y, size, between(1.4, 3.4));
  }
  return tips;
}

/** A random place: not where it just was, and never fully hidden behind the card. */
function place(area: DOMRect, last: [number, number]): [number, number] {
  const card = document.querySelector('.ha-login form')?.getBoundingClientRect();
  let best: [number, number] = [0, 0];
  for (let i = 0; i < 40; i += 1) {
    best = [between(0, area.width), between(0, area.height)];
    const [x, y] = best;
    const hidden = card && x > card.left + 45 && x < card.right - 45 && y > card.top + 45 && y < card.bottom - 45;
    if (!hidden && Math.hypot(x - last[0], y - last[1]) > Math.min(420, area.height * 0.45)) break;
  }
  return best;
}

export function LiveFrost() {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const view = ref.current;
    const canvas = document.createElement('canvas'); // the height map
    const pen = canvas.getContext('2d');
    if (!view || !pen || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const sharp = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = SIZE * sharp;
    canvas.height = SIZE * sharp;
    view.width = canvas.width;
    view.height = canvas.height;
    let ready: ReturnType<typeof lighting> | null = null;
    let light: ReturnType<ReturnType<typeof lighting>> | null = null;
    pen.scale(sharp, sharp);
    pen.strokeStyle = '#fff';
    pen.lineCap = 'round';

    // A soft dab: for the haze between the feathers, and to melt holes.
    const dab = document.createElement('canvas');
    dab.width = dab.height = 64;
    const soft = dab.getContext('2d');
    if (!soft) return;
    const fade = soft.createRadialGradient(32, 32, 0, 32, 32, 32);
    fade.addColorStop(0, 'rgba(255,255,255,1)');
    fade.addColorStop(0.5, 'rgba(255,255,255,.45)');
    fade.addColorStop(1, 'rgba(255,255,255,0)');
    soft.fillStyle = fade;
    soft.fillRect(0, 0, 64, 64);
    const smudge = (x: number, y: number, size: number, alpha: number) => {
      pen.globalAlpha = alpha;
      pen.drawImage(dab, x - size, y - size, size * 2, size * 2);
    };

    const columns = Math.ceil(SIZE / CELL);
    const taken = new Uint8Array(columns * Math.ceil(SIZE / CELL));
    let tips: Tip[] = [];
    let phase: 'wait' | 'grow' | 'hold' | 'melt' = 'wait';
    let left = FIRST;
    let last: [number, number] = [-999, -999];
    let odd = false;
    let frame = 0;
    let before = 0;

    const freeze = () => {
      light ??= ready?.() ?? null;
      last = place((view.parentElement as HTMLElement).getBoundingClientRect(), last);
      view.style.transform = `translate(${last[0] - SIZE / 2}px, ${last[1] - SIZE / 2}px)`;
      view.style.opacity = '1';
      pen.globalCompositeOperation = 'source-over';
      pen.clearRect(0, 0, SIZE, SIZE);
      taken.fill(0);
      tips = crystals();
      phase = 'grow';
    };

    const grow = (dt: number) => {
      const hairs = [new Path2D(), new Path2D(), new Path2D()];
      const alive: Tip[] = [];
      const born: Tip[] = [];
      for (const t of tips) {
        if (t.wait > 0) {
          t.wait -= dt;
          alive.push(t);
          continue;
        }
        const step = Math.min(SPEED[t.level] * dt, t.length - t.done);
        const x = t.x + Math.cos(t.angle) * step;
        const y = t.y + Math.sin(t.angle) * step;
        const cell = Math.floor(y / CELL) * columns + Math.floor(x / CELL);
        const inside = x >= 0 && x < SIZE && y >= 0 && y < SIZE;
        // Another crystal is in the way.
        if (inside && taken[cell] && taken[cell] !== t.crystal.id) continue;
        if (inside) taken[cell] = t.crystal.id;
        else continue;
        if (t.level === 0) {
          const young = 1 - t.done / t.length;
          pen.globalAlpha = 0.75;
          pen.lineWidth = (1.3 + young * 1.5) * (0.6 + t.length / 200);
          pen.beginPath();
          pen.moveTo(t.x, t.y);
          pen.lineTo(x, y);
          pen.stroke();
        } else {
          hairs[t.level].moveTo(t.x, t.y);
          hairs[t.level].lineTo(x, y);
        }
        t.x = x;
        t.y = y;
        t.done += step;
        if (t.level < 2 && t.done >= t.next) {
          const c = t.crystal;
          const rest = t.length - t.done;
          // Long and short branches take turns in waves; none reaches past the next arm.
          const size =
            t.level === 0
              ? Math.min(t.done * 0.8, rest * c.full + 4) * (0.62 + 0.38 * Math.sin(t.done * c.wave + c.shift))
              : Math.min(rest * 0.45, 9);
          if (size > 1.8)
            for (const side of [-1, 1])
              born.push({
                level: (t.level + 1) as 1 | 2, crystal: c, x, y,
                angle: t.angle + side * SIXTH, length: size, done: 0, next: 3.6, wait: 0,
              });
          t.next = t.done + (t.level === 0 ? c.every : 3.8);
          if (t.level === 0) {
            // White rime settles around the arms, with loose grains of snow.
            smudge(x + between(-9, 9), y + between(-9, 9), between(12, 26), 0.075);
            for (let i = 0; i < 3; i += 1) smudge(x + between(-24, 24), y + between(-24, 24), between(0.7, 2.1), between(0.3, 0.95));
          }
        }
        if (t.done < t.length) alive.push(t);
      }
      pen.globalAlpha = 0.62;
      pen.lineWidth = 1.5;
      pen.stroke(hairs[1]);
      pen.globalAlpha = 0.5;
      pen.lineWidth = 1;
      pen.stroke(hairs[2]);
      tips = alive.concat(born);
      // Lighting every second frame is enough at this speed.
      odd = !odd;
      if (odd || !tips.length) light?.(canvas);
    };

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - before) / 1000); // a hidden tab simply goes on later
      before = now;
      left -= dt;
      if (!ready && left < FIRST / 2) ready = lighting(view, sharp);
      if (phase === 'grow') {
        grow(dt);
        if (!tips.length) {
          phase = 'hold';
          left = HOLD;
        }
      } else if (left > 0 && phase === 'melt') {
        pen.globalCompositeOperation = 'destination-out';
        for (let i = 0; i < 5; i += 1) smudge(between(0, SIZE), between(0, SIZE), between(12, 34), 0.35);
        light?.(canvas);
        view.style.opacity = String(Math.min(1, (left / MELT) * 1.5));
      } else if (left <= 0) {
        if (phase === 'wait') freeze();
        else if (phase === 'hold') {
          phase = 'melt';
          left = MELT;
        } else {
          pen.clearRect(0, 0, SIZE, SIZE);
          light?.(canvas);
          phase = 'wait';
          left = PAUSE;
        }
      }
    };
    frame = requestAnimationFrame((now) => {
      before = now;
      tick(now);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return <canvas ref={ref} aria-hidden className="ha-frost absolute left-0 top-0" style={{ width: SIZE, height: SIZE }} />;
}
