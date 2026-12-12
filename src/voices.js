import { clamp, TAU } from './util.js';

/* ============================================================
   1b. EXPERIMENTAL VOICES
   ------------------------------------------------------------
   Shore is the app's sound and lives in audio.js. These are other
   answers to the same question — how do you make a breath audible —
   each built on a different idea of what to map the breath onto,
   so that trying them is a comparison of concepts rather than of
   presets:

     wind     spectrum. Air drawn through a gap: a narrow whistling
              band that climbs with the belly on the way in, a broad
              uneven gust that falls on the way out.
     rain     density. Drops gather into a shower as you draw in and
              thin to single drips as you let go; a held breath is a
              drip now and then.
     whisper  vowel. Formant-filtered noise, no pitch: a thin "hee"
              through the teeth on the way in, "haa" opening to "hoo"
              on the way out. The breath as a voice saying itself.
     steps    position, counted. The breath is cut into eight rungs
              and each one plucks a note as you pass it — up a
              pentatonic ladder on the way in, down it on the way
              out — so how far you breathed is something you can
              count. The only pitched voice; nothing in it sustains,
              so it cannot become a drone.

   Every one keeps the engine's contract: it reads the per-frame
   bundle (level, signed velocity split into up/dn, held direction,
   rich, the mix), writes only through m.stF/stG/stQ/stC, and has a
   top() and a bottom() one-shot that are deliberately unlike each
   other. They are chosen under "Try" in Adjust and swapped live;
   none of them is a default.

   Constraints carried over from the shore, on purpose: no target,
   no guide tone, nothing that counts time on its own — the slow
   modulators below are all slower than the slowest breath the
   tracker accepts, and are summed in pairs at unrelated rates so
   they never settle into a pulse.

   Inert at import time: nothing here touches an AudioContext
   until a builder is called with one.
   ============================================================ */

/** Brightness moves every filter corner together, ±1.55 octaves — the same
    curve the shore uses, so the control means the same thing in every voice. */
function bright(X){ return Math.pow(2, (X.bright - 0.5)*3.1); }

/** Exponential interpolation between two frequencies; formants and filter
    corners move in ratios, not in hertz. */
function glide(a, b, k){ return a*Math.pow(b/a, clamp(k, 0, 1)); }

/* ---------------------------------------------------------- wind */
function wind(k){
  const {ctx, G, F, O, LOOP} = k;
  const out = G(0), send = G(0.5), trim = 1.0;
  const src = LOOP(k.surfBuf);
  const oscs = [];

  // The draw: two narrow bands at a fixed, inharmonic ratio (2.7) — the
  // edge-tone of air across a gap, which has a pitch-like centre without
  // being a note. Climbs about two and a third octaves over the inhale.
  const drF = F('bandpass', 500, 7),  drG = G(0);
  const edF = F('bandpass', 1350, 11), edG = G(0);
  src.connect(drF); drF.connect(drG); drG.connect(out);
  src.connect(edF); edF.connect(edG); edG.connect(out);

  // The gust: a broad band that falls through the exhale. Its level is
  // modulated by two sines at 0.071 and 0.113 Hz — both slower than the
  // slowest breath accepted, and at a ratio that does not repeat on any
  // breath's time scale — so it swells unevenly instead of in time.
  const guF = F('bandpass', 700, 0.9), guG = G(0), guMod = G(1);
  src.connect(guF); guF.connect(guG); guG.connect(guMod); guMod.connect(out);
  oscs.push(O(0.071, 'sine', 0.22, guMod.gain), O(0.113, 'sine', 0.15, guMod.gain));

  // The floor: low air, strongest when empty, so a hold at the bottom is a
  // quiet room rather than nothing.
  const flF = F('lowpass', 140, 0.7), flG = G(0);
  src.connect(flF); flF.connect(flG); flG.connect(out);

  return {
    out, send, trim,
    frame(m){
      const X = m.mix, br = bright(X);
      const fDraw = br*380*Math.pow(2, 2.3*m.lvl);
      m.stF(drF.frequency, fDraw,     0.12);
      m.stF(edF.frequency, fDraw*2.7, 0.12);
      // tighter as it speeds up: a faster draw whistles more
      m.stQ(drF.Q, 4 + 6*m.up, 0.20);
      m.stQ(edF.Q, 7 + 8*m.up, 0.20);
      // A Q of 7–10 on noise passes very little energy, so these gains are
      // large; measured offline against the shore's swell, not guessed.
      m.stG(drG.gain, 1.10*m.up*m.inG, 0.10);
      m.stG(edG.gain, 0.55*m.up*m.inG*(0.4 + 0.6*m.lvl), 0.10);

      // 1.6 kHz at the top, 260 Hz drained: the gust gets heavier as it goes
      m.stF(guF.frequency, br*260*Math.pow(2, 2.6*m.lvl), 0.18);
      m.stG(guG.gain, 0.34*m.dn*m.outG*(0.7 + 0.3*m.rich), 0.14);

      m.stF(flF.frequency, (90 + 90*(1 - m.lvl))*Math.pow(br, 0.35), 0.30);
      m.stG(flG.gain, 0.16*(0.25 + 0.75*(1 - m.lvl)), 0.25);

      m.stG(send.gain, (0.35 + 0.30*m.rich)*(0.20 + 1.60*X.space), 0.50);
    },
    /** top: the air turns. A whistle that falls away, short and high. */
    top(s){
      s *= k.mix.brk;
      if(s <= 0.02) return;
      const t0 = ctx.currentTime, br = bright(k.mix);
      const n = ctx.createBufferSource(); n.buffer = k.surfBuf;
      const bp = F('bandpass', 1800*br, 9), g = G(0);
      n.connect(bp); bp.connect(g); g.connect(out);
      bp.frequency.setValueAtTime(1800*br, t0);
      bp.frequency.exponentialRampToValueAtTime(520*br, t0 + 1.4);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.55*s, t0 + 0.15);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.5);
      n.start(t0, Math.random()*6); n.stop(t0 + 1.6);
    },
    /** bottom: a low, slow breath of air rising, nothing like the whistle. */
    bottom(s){
      s *= k.mix.brk;
      if(s <= 0.02) return;
      const t0 = ctx.currentTime;
      const n = ctx.createBufferSource(); n.buffer = k.surfBuf;
      const lp = F('lowpass', 120, 1.2), g = G(0);
      n.connect(lp); lp.connect(g); g.connect(out);
      lp.frequency.setValueAtTime(120, t0);
      lp.frequency.exponentialRampToValueAtTime(380, t0 + 1.0);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.20*s, t0 + 0.6);
      g.gain.linearRampToValueAtTime(0, t0 + 1.3);
      n.start(t0, Math.random()*6); n.stop(t0 + 1.4);
    },
    stop(){ try{ src.stop(); }catch(e){} for(const o of oscs) try{ o.o.stop(); }catch(e){} }
  };
}

/* ---------------------------------------------------------- rain */

/** A loop of water drops, written once into a buffer. Each drop is a short
    sine whose pitch rises as it decays — the sound of a drop is the bubble it
    traps ringing up as it shrinks — placed at a random point and a random
    pan. Precomputed rather than scheduled from the render loop, so density
    is a crossfade between two loops and nothing allocates per frame. */
function dropBuffer(ctx, seconds, perSec, durMs, fLo, fHi){
  const rate = ctx.sampleRate, n = Math.floor(rate*seconds);
  const buf = ctx.createBuffer(2, n, rate);
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  const count = Math.round(perSec*seconds), atk = Math.max(1, Math.floor(rate*0.0015));
  for(let j=0; j<count; j++){
    const start = Math.floor(Math.random()*n);
    const f0 = fLo*Math.pow(fHi/fLo, Math.random());
    const amp = 0.25 + 0.75*Math.random()*Math.random();
    const len = Math.floor(durMs*(0.6 + 0.8*Math.random())/1000*rate);
    const p = Math.random()*Math.PI/2, gl = Math.cos(p), gr = Math.sin(p);
    let ph = 0;
    for(let i=0; i<len; i++){
      const q = i/len;
      ph += TAU*f0*(1 + 0.7*q)/rate;
      const v = amp*Math.exp(-5*q)*(i < atk ? i/atk : 1)*Math.sin(ph);
      const at = (start + i) % n;                 // wraps, so the loop is seamless
      L[at] += v*gl; R[at] += v*gr;
    }
  }
  // Unit RMS across both channels, so a gain means the same in either loop.
  let e = 0;
  for(let i=0; i<n; i++) e += L[i]*L[i] + R[i]*R[i];
  const g = e > 0 ? 1/Math.sqrt(e/(2*n)) : 1;
  for(let i=0; i<n; i++){ L[i] *= g; R[i] *= g; }
  return buf;
}

function rain(k){
  const {ctx, G, F, LOOP} = k;
  const out = G(0), send = G(0.5), trim = 1.0;
  const cache = k.cache;
  // Built once per context: a few hundred thousand multiply-adds, which is
  // nothing once and a stall if it happened on every swap back to rain.
  if(!cache.shower) cache.shower = dropBuffer(ctx, 6, 48, 22, 1300, 4200);
  if(!cache.drips)  cache.drips  = dropBuffer(ctx, 7, 2.6, 75, 480, 1500);

  const tone = F('lowpass', 7000, 0.5);         // brightness, on the drops
  tone.connect(out);

  const shower = LOOP(cache.shower), shG = G(0);
  shower.connect(shG); shG.connect(tone);
  const drips = LOOP(cache.drips), drG = G(0);
  drips.connect(drG); drG.connect(tone);

  // The wash under the drops: rain on a roof, rather than on a drum.
  const src = LOOP(k.surfBuf);
  const waF = F('lowpass', 1500, 0.6), waG = G(0);
  src.connect(waF); waF.connect(waG); waG.connect(out);

  const rateP = (p, v, m) => p.setTargetAtTime(clamp(v, 0.25, 4), m.t, 0.4);
  let lastRich = 0;

  return {
    out, send, trim,
    frame(m){
      const X = m.mix, br = bright(X);
      lastRich = m.rich;
      m.stF(tone.frequency, br*7000, 0.3);
      // The shower gathers with the inhale and eases, but does not stop,
      // through the first of the exhale.
      m.stG(shG.gain, 0.032*(m.up*m.inG + 0.30*m.dn*m.outG), 0.18);
      // Drips carry the exhale, and a few go on falling through a hold.
      m.stG(drG.gain, 0.040*(0.14 + 0.86*m.dn*m.outG)*(0.75 + 0.25*m.rich), 0.20);
      // Fuller breath, higher drops: the pitch of the whole field follows
      // the belly, so level is audible even between strokes.
      rateP(shower.playbackRate, 0.80 + 0.45*m.lvl, m);
      rateP(drips.playbackRate,  0.75 + 0.40*m.lvl, m);

      m.stF(waF.frequency, br*(700 + 2600*m.lvl), 0.25);
      m.stG(waG.gain, 0.10*(0.12 + m.up*m.inG + 0.35*m.dn*m.outG), 0.20);

      m.stG(send.gain, (0.40 + 0.30*m.rich)*(0.20 + 1.60*X.space), 0.50);
    },
    /** top: one large drop, low, into still water. */
    top(s){
      s *= k.mix.brk;
      if(s <= 0.02) return;
      const t0 = ctx.currentTime, dec = 1.1 + 0.8*lastRich;
      const o = ctx.createOscillator(); o.type = 'sine';
      const g = G(0);
      o.connect(g); g.connect(out);
      o.frequency.setValueAtTime(330, t0);
      o.frequency.exponentialRampToValueAtTime(720, t0 + 0.12);
      o.frequency.exponentialRampToValueAtTime(640, t0 + dec);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.09*s, t0 + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dec);
      o.start(t0); o.stop(t0 + dec + 0.05);
    },
    /** bottom: a soft hush of rain arriving, slow in and out. */
    bottom(s){
      s *= k.mix.brk;
      if(s <= 0.02) return;
      const t0 = ctx.currentTime;
      const n = ctx.createBufferSource(); n.buffer = k.surfBuf;
      const lp = F('lowpass', 900, 0.7), g = G(0);
      n.connect(lp); lp.connect(g); g.connect(out);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.12*s, t0 + 0.5);
      g.gain.linearRampToValueAtTime(0, t0 + 1.4);
      n.start(t0, Math.random()*6); n.stop(t0 + 1.5);
    },
    stop(){ for(const s of [shower, drips, src]) try{ s.stop(); }catch(e){} }
  };
}

/* ---------------------------------------------------------- whisper */

// Formants of three vowels, F1/F2/F3 in Hz: average adult values from the
// classic Peterson & Barney measurements, rounded. Exact values do not matter
// here — only that the three are recognisably different vowels.
const VOW = {
  oo: [300,  870, 2240],
  oh: [570,  840, 2410],
  ah: [730, 1090, 2440],
  ee: [270, 2290, 3010],
};

function whisper(k){
  const {ctx, G, F, LOOP} = k;
  const out = G(0), send = G(0.5), trim = 1.0;
  const src = LOOP(k.surfBuf);

  // Three formant bands in parallel, the classic recipe for a whispered vowel.
  // Q rises with the formant, so each band is roughly 80–200 Hz wide.
  const Q = [6, 9, 12], W = [1.0, 0.62, 0.30];
  const fb = Q.map((q, i) => {
    const f = F('bandpass', VOW.ah[i], q), g = G(W[i]);
    src.connect(f); f.connect(g); return {f, g};
  });
  const vowG = G(0);
  for(const b of fb) b.g.connect(vowG);
  vowG.connect(out);

  // Sibilance: the hiss of air drawn in through the teeth.
  const siF = F('highpass', 3800, 0.8), siG = G(0);
  src.connect(siF); siF.connect(siG); siG.connect(out);

  const cur = [0, 0, 0];

  return {
    out, send, trim,
    frame(m){
      const X = m.mix, br = Math.pow(bright(X), 0.5);   // formants stay vowels
      // Out: "ah" when full, "oh" half way, "oo" when empty.
      // In:  "oo" when empty narrowing to "ee" when full.
      for(let i=0; i<3; i++){
        const ex = m.lvl > 0.5 ? glide(VOW.oh[i], VOW.ah[i], (m.lvl - 0.5)*2)
                               : glide(VOW.oo[i], VOW.oh[i], m.lvl*2);
        const inh = glide(VOW.oo[i], VOW.ee[i], m.lvl);
        cur[i] = glide(inh, ex, m.outG)*br;
        m.stF(fb[i].f.frequency, cur[i], 0.12);
      }
      // The exhale is voiced-sounding and full; the inhale barely there.
      m.stG(vowG.gain, 1.25*(0.30*m.up*m.inG + m.dn*m.outG)*(0.75 + 0.25*m.rich), 0.12);
      m.stF(siF.frequency, bright(X)*(3000 + 2600*m.lvl), 0.15);
      m.stG(siG.gain, 0.20*m.up*m.inG, 0.10);
      m.stG(send.gain, (0.30 + 0.25*m.rich)*(0.20 + 1.60*X.space), 0.50);
    },
    /** top: a short breathy "ha", the vowel opening. */
    top(s){
      s *= k.mix.brk;
      if(s <= 0.02) return;
      const t0 = ctx.currentTime;
      const n = ctx.createBufferSource(); n.buffer = k.surfBuf;
      const g = G(0);
      for(let i=0; i<2; i++){
        const f = F('bandpass', VOW.ah[i], Q[i]), w = G(W[i]);
        n.connect(f); f.connect(w); w.connect(g);
      }
      g.connect(out);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(1.3*s, t0 + 0.07);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.9);
      n.start(t0, Math.random()*6); n.stop(t0 + 1.0);
    },
    /** bottom: a closed-mouth "mm", low and slow. */
    bottom(s){
      s *= k.mix.brk;
      if(s <= 0.02) return;
      const t0 = ctx.currentTime;
      const n = ctx.createBufferSource(); n.buffer = k.surfBuf;
      const lp = F('lowpass', 260, 1.4), g = G(0);
      n.connect(lp); lp.connect(g); g.connect(out);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.26*s, t0 + 0.45);
      g.gain.linearRampToValueAtTime(0, t0 + 1.2);
      n.start(t0, Math.random()*6); n.stop(t0 + 1.3);
    },
    stop(){ try{ src.stop(); }catch(e){} }
  };
}

/* ---------------------------------------------------------- steps */

// D major pentatonic from D4: no semitones, so any two notes that ring
// together are consonant, and an unresolved ladder never sounds wrong.
const LADDER = [293.66, 329.63, 369.99, 440.00, 493.88, 587.33, 659.25, 739.99];

function steps(k){
  const {ctx, G, F, LOOP} = k;
  const out = G(0), send = G(0.5), trim = 1.0;
  const N = LADDER.length;
  const tone = F('lowpass', 4200, 0.5);
  tone.connect(out);

  // A faint air bed under the notes, following how fast you move, so a
  // stroke is still a breath between plucks.
  const src = LOOP(k.surfBuf);
  const aiF = F('bandpass', 600, 0.8), aiG = G(0);
  src.connect(aiF); aiF.connect(aiG); aiG.connect(out);

  let rung = -1, lastRich = 0;

  /** One plucked note. Inhaling it is glassier and shorter (a partial at
      three times the fundamental); exhaling it is rounder and rings longer
      (the octave below instead) — so the direction is in the timbre as well
      as in which way the ladder runs. */
  function pluck(f, inhaling, s, delay){
    const t0 = ctx.currentTime + (delay || 0);
    const dec = inhaling ? 1.3 + 0.6*lastRich : 2.2 + 1.4*lastRich;
    const env = G(0);
    env.connect(tone);
    const parts = inhaling ? [[f, 1], [f*3, 0.18]] : [[f, 1], [f/2, 0.30]];
    for(const [pf, pg] of parts){
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(pf, t0);
      const g = G(pg); o.connect(g); g.connect(env);
      o.start(t0); o.stop(t0 + dec + 0.05);
    }
    env.gain.setValueAtTime(0, t0);
    env.gain.linearRampToValueAtTime(0.085*s, t0 + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dec);
  }

  return {
    out, send, trim,
    frame(m){
      const X = m.mix, br = bright(X);
      lastRich = m.rich;
      // Hysteresis of a fifth of a rung, so a belly resting on a boundary
      // does not tap the same note over and over.
      const x = m.lvl*N;
      const r = clamp(Math.floor(x), 0, N - 1);
      if(rung < 0) rung = r;
      else if(r !== rung && Math.abs(x - (r + 0.5)) < 0.5 - 0.2){
        const moving = Math.max(m.up, m.dn);
        // Only while the belly is actually moving: the level drifts a little
        // through a hold, and a hold should be quiet.
        if(moving > 0.12){
          const goingUp = r > rung, step = goingUp ? 1 : -1;
          // Rungs skipped by a fast stroke are played in quick succession,
          // 70 ms apart, rather than dropped — the count is the point of this
          // voice. A jump of more than three is not a stroke (the tracker
          // re-centring, the lead-in handing over) and plays nothing.
          if(Math.abs(r - rung) <= 3){
            let d = 0;
            for(let q = rung + step; q !== r + step; q += step, d += 0.07)
              pluck(LADDER[q], goingUp, clamp(0.55 + 0.45*moving, 0, 1), d);
          }
        }
        rung = r;
      }
      // Fuller breath, brighter notes.
      m.stF(tone.frequency, br*(2400 + 3600*m.lvl), 0.3);
      // The air is higher and narrower drawn in, lower and wider let out —
      // the same direction the ladder runs, said a second way.
      m.stF(aiF.frequency, br*(400 + 900*m.lvl)*(1 + 0.8*m.inG), 0.2);
      m.stQ(aiF.Q, 0.7 + 1.3*m.inG, 0.2);
      m.stG(aiG.gain, 0.10*(m.up + m.dn)*(0.6 + 0.4*m.outG), 0.15);
      m.stG(send.gain, (0.40 + 0.35*m.rich)*(0.20 + 1.60*X.space), 0.50);
    },
    /** top: a soft high harmonic above the ladder — the ladder's top rung
        and its fifth, together, once. */
    top(s){
      s *= k.mix.brk;
      if(s <= 0.02) return;
      const t0 = ctx.currentTime, dec = 2.4 + 1.2*lastRich;
      const env = G(0); env.connect(tone);
      for(const [f, g0] of [[LADDER[N-1]*2, 1], [LADDER[N-1]*3, 0.4]]){
        const o = ctx.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(f, t0);
        const g = G(g0); o.connect(g); g.connect(env);
        o.start(t0); o.stop(t0 + dec + 0.05);
      }
      env.gain.setValueAtTime(0, t0);
      env.gain.linearRampToValueAtTime(0.030*s, t0 + 0.02);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + dec);
    },
    /** bottom: the root an octave down, slow to arrive. */
    bottom(s){
      s *= k.mix.brk;
      if(s <= 0.02) return;
      const t0 = ctx.currentTime;
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(LADDER[0]/2, t0);
      const g = G(0); o.connect(g); g.connect(out);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.11*s, t0 + 0.35);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.0);
      o.start(t0); o.stop(t0 + 2.05);
    },
    stop(){ try{ src.stop(); }catch(e){} }
  };
}

/** Name → builder. The order is the order of the picker in Adjust. */
export const VOICES = { wind, rain, whisper, steps };
