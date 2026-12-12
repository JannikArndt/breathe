#!/usr/bin/env node
/**
 * audition.mjs — render every voice to a sound file, driven by real breathing.
 *
 *   node tools/audition.mjs recordings/breathe-20260904-1907.json --from 120 --to 240
 *   node tools/audition.mjs <file> --out /tmp/aud --voices shore,rain
 *   node tools/audition.mjs --demo                    # the demo-mode breath, 6/min
 *
 * The voices can only really be judged by ear, and the smoke test's Web Audio
 * is a stub that makes no sound. This runs the real engine (src/audio.js and
 * src/voices.js, unmodified) inside headless Chromium's OfflineAudioContext,
 * feeds it what the app fed it during a recorded session — the `level` and
 * `rest` channels at 10 Hz, turned back into the per-frame bundle the render
 * loop sends — and writes one WAV per voice, plus a table of how loud each
 * one is through the inhale, the exhale and the holds.
 *
 * It needs Playwright and a Chromium, which the app does not and must not
 * (CLAUDE.md §2): this is a desk tool, not part of tools/verify.mjs or CI.
 * Nothing leaves the machine — the page is served from 127.0.0.1.
 *
 * The velocity it reconstructs is an approximation: the recording keeps
 * `level` and the rest gate but not the tracker's own velocity, so this takes
 * the derivative of level, smooths it at the tracker's tau = 0.28 s and gates
 * it by `rest`. Direction comes from its sign, not from the cycle detector.
 * Good enough to hear a voice against a real body; not a replay of the app.
 */
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i+1] : d; };
const demo = argv.includes('--demo');
const file = argv.find(a => a.endsWith('.json'));
const from = parseFloat(opt('--from', '0'));
const to   = parseFloat(opt('--to', 'Infinity'));
const out  = resolve(opt('--out', '/tmp/breathe-audition'));
const RATE = 44100;

let chromium;
// require rather than import: a globally installed Playwright is found through
// NODE_PATH, which only CommonJS resolution reads.
try{ ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch(e){ console.log('audition needs Playwright and a Chromium; neither is part of the app.'); process.exit(2); }

/* ---- the breath to play: 10 Hz rows of [level, rest, bpm, rich] */
let rows, label;
if(demo || !file){
  // The demo shape from src/main.js at 6/min: 1.8 s in, 2.0 s held, 3.0 s
  // out, 3.2 s held, smootherstep on the strokes.
  const P = [[0.18, 1], [0.38, 0], [0.68, -1], [1.00, 0]];
  const at = u => { let f = 0, base = -1;
    for(const [t, d] of P){ if(u < t){ if(!d) return base;
      const k = (u-f)/(t-f), e = k*k*k*(k*(k*6-15)+10); return d > 0 ? -1+2*e : 1-2*e; }
      f = t; if(d) base = d; } return base; };
  rows = [];
  for(let i=0; i<600; i++){
    const s = at((i/10/10) % 1), held = Math.abs(at(((i+1)/10/10) % 1) - s) < 1e-4;
    rows.push([(s*0.9+1)/2, held ? 0 : 1, 6, 0.82]);
  }
  label = 'demo breath, 6/min';
}else{
  const j = JSON.parse(readFileSync(resolve(file), 'utf8'));
  const d = (j.session || j).derived, c = d.columns;
  const ix = k => c.indexOf(k);
  rows = d.rows.filter(r => r[0] >= from && r[0] <= to)
               .map(r => [r[ix('level')], ix('rest') >= 0 ? r[ix('rest')] : 1, r[ix('bpm')] || 0, r[ix('rich')] || 0.5]);
  label = `${basename(file)} ${from}–${Math.min(to, d.rows.at(-1)[0]).toFixed(0)} s`;
}
if(rows.length < 20){ console.log('fewer than two seconds of breathing in that stretch'); process.exit(2); }

/* ---- a page that can import the app's own modules */
const TYPES = {'.js':'text/javascript', '.html':'text/html'};
const server = createServer((req, res) => {
  const url = req.url.split('?')[0];
  if(url === '/__audition'){ res.writeHead(200, {'content-type':'text/html'}); return res.end('<!doctype html><title>audition</title>'); }
  const p = resolve(root, '.' + url);
  if(!p.startsWith(resolve(root, 'src')) || !existsSync(p)){ res.writeHead(404); return res.end(); }
  res.writeHead(200, {'content-type': TYPES[extname(p)] || 'application/octet-stream'});
  res.end(readFileSync(p));
}).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const port = server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${port}/__audition`);

const all = await page.evaluate(async () => (await import('/src/audio.js')).Audio.voices());
const voices = (opt('--voices') || all.join(',')).split(',').filter(v => all.includes(v));
mkdirSync(out, {recursive:true});
console.log(`audition: ${label}, ${(rows.length/10).toFixed(0)} s, ${voices.length} voices -> ${out}\n`);
console.log('           level, dBFS RMS                        brightness, Hz');
console.log('voice      all    peak    in    out   held   tops   in     out');

for(const voice of voices){
  const r = await page.evaluate(async ({rows, voice, RATE}) => {
    const { Audio } = await import('/src/audio.js');
    const secs = rows.length/10 + 3;
    const off = new OfflineAudioContext(2, Math.ceil(secs*RATE), RATE);
    // The engine reads ctx.currentTime to schedule each frame; offline, the
    // clock stands still until rendering, so it is lent a clock of its own.
    let now = 0;
    const proxy = new Proxy(off, { get(t, k){
      if(k === 'currentTime') return now;
      if(k === 'state') return 'running';
      if(k === 'resume' || k === 'close') return async () => {};
      const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v;
    }});
    window.AudioContext = function(){ return proxy; };
    Audio.ready = false; Audio.voiceName = voice; Audio.travel = false;
    await Audio.start();
    Audio.fade(0.55, 0.01);

    const dt = 1/60, n = Math.floor(rows.length/10/dt);
    const cls = new Uint8Array(n);                 // 1 in, 2 out, 0 held
    let v = 0, prev = rows[0][0], rising = false, tops = 0, bottoms = 0, hi = 0, lo = 1;
    for(let i=0; i<n; i++){
      now = i*dt;
      const x = i*dt*10, a = Math.min(rows.length-2, Math.floor(x)), f = x - a;
      const lvl  = rows[a][0]*(1-f) + rows[a+1][0]*f;
      const rest = rows[a][1]*(1-f) + rows[a+1][1]*f;
      const raw  = (2*(lvl - prev)/dt)/2.4; prev = lvl;
      v += (raw - v)*(1 - Math.exp(-dt/0.28));
      const vel = Math.max(-1, Math.min(1, v))*rest;
      // Turnarounds by peak/trough with hysteresis on level, the way the
      // tracker's cycle detector works, rather than by the sign of a noisy
      // derivative, which chatters through every hold.
      const was = rising;
      if(rising){ hi = Math.max(hi, lvl); if(lvl < hi - 0.07){ rising = false; lo = lvl; } }
      else      { lo = Math.min(lo, lvl); if(lvl > lo + 0.07){ rising = true;  hi = lvl; } }
      if(was && !rising){ Audio.bell(0.8); tops++; }
      if(!was && rising) bottoms++;
      cls[i] = Math.abs(vel) < 0.01 ? 0 : (vel > 0 ? 1 : 2);
      Audio.frame({level:lvl, vel, speed:Math.abs(vel), inhaling:rising,
                   resting:rest < 0.5, rich:rows[a][3], bpm:rows[a][2], dt});
    }
    const buf = await off.startRendering();
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    const acc = [0,0,0], cnt = [0,0,0], zc = [0,0,0];
    let sum = 0, peak = 0;
    const per = RATE*dt;
    for(let s=0; s<L.length; s++){
      const e = (L[s]*L[s] + R[s]*R[s])/2;
      sum += e; peak = Math.max(peak, Math.abs(L[s]), Math.abs(R[s]));
      const fi = Math.floor(s/per);
      if(fi < n){ acc[cls[fi]] += e; cnt[cls[fi]]++;
                  if(s && (L[s] >= 0) !== (L[s-1] >= 0)) zc[cls[fi]]++; }
    }
    // Zero crossings, as a crude brightness: half the crossing rate is the
    // frequency of a sine that crosses as often. Enough to say whether the
    // two halves of a breath sit in different places, not where exactly.
    const hz = c => cnt[c] ? Math.round(zc[c]/cnt[c]*RATE/2) : 0;
    const db = (e, c) => c ? (10*Math.log10(e/c + 1e-12)).toFixed(1) : '—';
    // 16-bit WAV, encoded here so the transfer is one string
    const pcm = new Int16Array(L.length*2);
    for(let s=0; s<L.length; s++){
      pcm[2*s]   = Math.max(-1, Math.min(1, L[s]))*32767;
      pcm[2*s+1] = Math.max(-1, Math.min(1, R[s]))*32767;
    }
    const bytes = new Uint8Array(pcm.buffer);
    let bin = '';
    for(let s=0; s<bytes.length; s+=0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(s, s+0x8000));
    return { rms: db(sum, L.length), peak: peak.toFixed(2),
             held: db(acc[0], cnt[0]), inh: db(acc[1], cnt[1]), exh: db(acc[2], cnt[2]),
             tops, bottoms, zIn: hz(1), zOut: hz(2), pcm: btoa(bin), frames: L.length };
  }, {rows, voice, RATE});

  const data = Buffer.from(r.pcm, 'base64');
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8);
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(2, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE*4, 28); head.writeUInt16LE(4, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  const wav = resolve(out, `${voice}.wav`);
  writeFileSync(wav, Buffer.concat([head, data]));
  console.log(`${voice.padEnd(10)} ${r.rms.padStart(7)}  ${r.peak.padStart(5)} ${r.inh.padStart(6)} ${r.exh.padStart(6)} ${r.held.padStart(6)}   ${String(r.tops).padStart(4)}  ${String(r.zIn).padStart(5)}  ${String(r.zOut).padStart(5)}`);
}

// A compressed copy beside each WAV when ffmpeg is about, for sending to a phone.
if(argv.includes('--m4a')){
  for(const v of voices){
    spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', resolve(out, `${v}.wav`),
                         '-c:a', 'aac', '-b:a', '128k', resolve(out, `${v}.m4a`)]);
  }
}
await browser.close();
server.close();
