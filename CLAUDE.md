# CLAUDE.md

Operating notes for coding agents working on **breathe**. Read this before editing anything.
Design rationale and evidence live in `README.md`; this file is the contract.

**Touching the signal chain — `breath.js`, `pulse.js`, or any constant in §4 — means
reading [`recordings/CLAUDE.md`](recordings/CLAUDE.md) as well.** Nearly every number in
§4 was measured against a specific recording, and that file says which one, what it
measured, and what has already been tried and rejected. It also records the trap that
this section is built to avoid: a constant fitted to one session, correct on the session
it was fitted to and wrong on every other one in the repository.

---

## 1. What this is

A single-page web app that reads iPhone motion sensors while the phone lies on the user's
belly, extracts the breathing waveform from the gravity vector, and drives an ambient
Web Audio instrument from it. The sound gets warmer as breathing slows. There is no pacer,
no guide tone and no target rate — see §3.

Repository layout:

```
index.html              markup only
app.css                 every style, and the only place a colour is written down
manifest.webmanifest    name, colours and icon for an installed copy
icons/                  Home Screen PNGs (180, 192, 512, maskable 512, favicon 32), all in sw.js SHELL
sw.js                   service worker: offline, and the update flow
src/util.js             0. helpers, the shared palette, the canvas fitter
src/audio.js            1. the audio engine, and the shore voice
src/voices.js           1b. experimental voices: wind, rain, whisper, steps
src/breath.js           2. the breath tracker
src/pulse.js            3. experimental heart rate
src/store.js            4. Recorder and Store (IndexedDB)
src/review.js           5. the session screen and the session browser
src/hr.js               5b. heart rate recovered from a stored recording
src/main.js             6. releases, lifecycle, render loop, drawing, wiring
README.md               reasoning, decisions, evidence, limitations
CLAUDE.md               this file
recordings/             real sessions, and the evidence every §4 constant rests on
recordings/CLAUDE.md    what each recording proved; read before tuning the chain
recordings/README.md    how to get a session off a phone and into the repository
tools/verify.mjs        everything CI runs, one verdict line: VERIFY: PASS|FAIL
tools/make-icons.mjs   draws icons/ from one function (the ring), `node tools/make-icons.mjs`; PNGs are committed
tools/live.mjs          is this tree's VERSION what Pages serves? LIVE: <VERSION>
tools/deploy-contract.test.mjs  workflows pinned and bounded, docs name the loop
tools/dsp-harness.mjs   headless Node test for the signal chain
tools/smoke.mjs         runs the whole app in Node against stub DOM/audio/IndexedDB
tools/stub/             the DOM, Web Audio and IndexedDB those tests run against
tools/replay.mjs        replays an exported session through the real tracker
tools/analyze.mjs       describes a recorded session: timing, depth, stillness
tools/onset.mjs         measures how early the sound starts at BOTH ends of a breath
tools/audition.mjs      renders every voice to WAV from a real recording (needs Playwright; not in CI)
```

---

## 2. Hard constraints

These are not preferences. Breaking one breaks the product.

| Constraint | Why |
|---|---|
| Zero dependencies and no build step. Static files only | This was "one file" until the owner lifted it explicitly, so that it could be modularised. What did not change: what GitHub Pages serves is exactly what is in the repository. Do not add npm, a bundler, TypeScript compilation, a CSS preprocessor, or a CDN import. The cost of the split is that `file://` no longer works — ES modules are blocked by CORS there — so the app must be served over http(s). That is already true of `devicemotion`, which needs a secure context. |
| Anything the app is made of goes in `sw.js`'s `SHELL`, and `VERSION` there matches `RELEASES[0].v` | There is no build step to generate either. A file missing from the precache list is a file that vanishes offline; a stale `VERSION` means the update never installs. `tools/smoke.mjs` asserts both — if you add a module, that check fails until you list it. |
| IndexedDB is the **only** permitted store. No `localStorage`, `sessionStorage` or cookies | The ban on all persistence held until the owner lifted it explicitly, to collect real breathing data for algorithm work. A twenty-minute session is ~2.8 MB exported, far past localStorage's ~5 MB ceiling for even two recordings, so IndexedDB is a capacity requirement rather than a preference. `Store.available` must go false and every method resolve harmlessly when IndexedDB is blocked — a recording failure must never disturb a breathing session. |
| Recordings never leave the device | Storage changed; the privacy claim did not. No upload, no sync, no analytics. Export is `Blob` → `URL.createObjectURL` → `<a download>`, and only the user starts it. |
| No network call to any origin but this app's own | The privacy claim in the UI ("Motion never leaves the phone") must stay literally true. No fonts, no analytics, no error reporting, no CDN. The service worker fetches this app's own files and nothing else; it is the only thing in the codebase that calls `fetch()`, and it must stay that way. |
| `DeviceMotionEvent.requestPermission()` is called synchronously inside the Begin tap handler, **with no `await` anywhere before it** | It requires transient activation and a secure context; without activation it rejects with `NotAllowedError` (https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent/requestPermission_static). WebKit is cruder than the spec — activation in practice only holds inside the same stack as the click handler, so one `await` before the call is enough to lose it (https://macwright.com/2022/07/11/activation). This shipped broken once: `await Audio.start()` sat above the call. See §9. |
| `AudioContext` is created in the same tap | iOS starts it suspended otherwise and the session runs silently. `Audio.start()` is async but constructs the context before its first `await`, so calling it without awaiting is correct and deliberate. |
| Every failure path produces a specific notice | A sensor failure that falls through silently reads to the user as "the app is broken". `requestSensor()` returns `ok` / `denied` / `unsupported` / `error:<Name>`; `begin()` must handle all four. |
| No medical claims in UI copy | It says "A relaxation tool, not a medical device." Keep it that way. Feature copy may describe what the sound does, never what the body will do. |
| System fonts only | No webfont fetch. The stacks in `:root` degrade sanely on Android and desktop. |

---

## 3. Map of the modules

The section numbers survived the split into files, because the numbering is how every
comment in the codebase refers to them.

| Module | Contents |
|---|---|
| `src/util.js` | `$`, `clamp`, `lerp`, `TAU`, `lp()` one-pole filter, `fin()` finite guard, `notice()` toast, `fitCanvas()`, `palette()`/`alpha()` |
| `src/i18n.js` | `LANGS`, the string tables, `t()`, `n()` localised decimal, `apply()` |
| `src/audio.js` | `Audio` — the shared bus (procedural noise and impulse response, mid/side width, travel panner, limiter), the shore voice, `setVoice()` live swapping, per-frame parameter updates |
| `src/voices.js` | `VOICES` — the experimental voices, each a builder returning `{out, send, trim, frame, top, bottom, stop}` |
| `src/breath.js` | `Breath` — filtering, continuous axis tracking, projection, AGC, cycle detection, rest, confidence, phase |
| `src/pulse.js` | `Pulse` — experimental heart rate from the same accelerometer |
| `src/hr.js` | `HR` — the same estimator run over a stored recording's raw motion, chunked, after the fact |
| `src/store.js` | `Recorder` (typed-array capture) and `Store` (IndexedDB: recordings, settings, eviction, export) |
| `src/review.js` | `Review` — one screen per session (End lands on it, so does a row in the browser), the segmentation and window statistics behind its numbers, and the browser itself |
| `src/main.js` | `RELEASES`/`Updater`/`Log`, `UI`/`el`, `Pace`, `Shore` and `Lead`, the control table, permissions, wake lock, session lifecycle, rAF loop, canvas drawing, event wiring |

The dependency graph is a DAG and should stay one. Everything imports `util`; `audio` imports `voices`; `hr` imports
`pulse`; `review` imports `store` and `hr`; `main` imports the rest. **Nothing imports `main`** — that is what keeps
the tracker loadable in Node without a DOM, which is what every tool in `tools/` relies
on. If a helper in `main` is wanted somewhere else, move it to `util`, as `fitCanvas` was.

`audio`, `voices`, `breath`, `pulse`, `store`, `hr` and `review` **must be inert at import time**: no
`document.getElementById`, no `indexedDB`, no `new AudioContext`, only inside methods.
`main` is the exception — it wires the DOM as it loads, which is safe because
`<script type="module">` is deferred.

Colours live in `app.css` and nowhere else. Canvas cannot use `var()`, so `palette()`
reads the tokens once off `:root` and `alpha()` turns one into `rgba()`; a hex literal in
a CSS *rule* (as opposed to a `:root` definition) is a bug, and so is one anywhere in
`src/` except `palette()` itself. **`palette()` is the single exception and it is not a
precedent.** Its literals are the fallbacks taken when `getComputedStyle` returns nothing
— which is exactly what happens under the Node stub — so they have to be kept identical
to `:root` or the canvas quietly draws in an older palette wherever the fallback is used.
`tools/smoke.mjs` checks all three: no hex in a CSS rule, no hex in any `src/*.js` but
`util.js`, and every `palette()` fallback equal to its token.

There is no spoken guidance, no session length, and no calibration step. Start asks for
motion access and the session begins; End stops it and lands on the summary. Do not add a
setup phase, a countdown, or a voice — the app sonifies breathing and gets out of the way.

There is no pacer. The app once led the user from their measured rate toward a target
and rewarded them for staying phase-locked to a guide tone; that was removed because it
competes for attention with the breathing itself. Nothing should reintroduce a target
rate, a guide tone, or a sync reward.

**The lead-in is not that, and must not be allowed to become it.** `Lead` in `src/main.js`
carries the home screen's wave into the session at 6/min and hands over once there is
something to hand over *to*. Four things keep it on the right side of the line: it is the
same single voice rather than a tone laid over one, it never adapts to what the user does,
nothing scores them against it, and **it ends**. Growing any one of those back is how this
becomes the pacer again.

`ready()` is three tests and the last one is the one that matters. One wave and
`Breath.follow` over 0.6, or three waves and `follow` over 0.35 — and in any case
`MAX` waves, which is six, a minute. The `follow` terms are there because the first
version handed over on wave count alone, and a phone lying on a table satisfied that
outright and handed over to nothing. The cap is there because a wave that never stops
is the pacer. Do not remove either; do not make the cap conditional.

The wave count restarts when `Breath.settled` first goes true (see §4c), so the waves
spent watching someone put the phone down do not count against a tracker that was not
listening through them.

It exists because a session used to open in silence. Measured on the 31 Aug recordings,
the tracker first reported a rate 91 s into the session the owner called great, 192 s into
the next, and never in a third that ran 109 s. It also earns its keep twice, because it is
what makes the direction observable — see below.

**Experiments live under "Try" and default to off.** `Flags` in `src/main.js` holds them;
they are ordinary rows in `TOGGLES`, so they save and restore like everything else. The
heading says out loud that they are not sure of themselves. This is where to put something
worth trying that is not worth defaulting on — it is not a place to park a half-finished
feature, and a flag that has earned its keep should graduate out of the section rather
than live there forever.

**`src/main.js` exports `UI`, `Flags`, `Dim`, `Shore` and `Lead`, for `tools/smoke.mjs` only.** The test
drives the app the way a finger does and needs to see state a finger cannot — a timer that
is armed, a flag that is set. Nothing in `src/` may import them; see §3.

**`Pace` is the rate of the wave, and there is only one of it.** The home screen's wave,
the lead-in, and the velocity reference both are normalised against all read `Pace.bpm` —
2 to 12 a minute, set by the slider on the home screen and saved like every other control. `Pace.vRef` is the
steepest the wave ever moves at that rate, derived from `PHASES` rather than written down,
because a fixed divisor would fade the wave out exactly as the user slowed it down. That
is the same rule `Audio.frame()` applies to real breathing and it is there for the same
reason; §5 says so about breathing, and this is the wave's half of it. The two used to
divide by a hardcoded 0.73, correct for the shore's 0.70 stroke and 1.43× hot for the
lead's stroke of 1 — so the lead clamped and the handover changed loudness. Both go
through `Pace.vRef` now.

**Demo mode's simulated body does not follow `Pace`.** It runs at a fixed `DEMO_PERIOD`,
six a minute. The pace control sets the rate of the *wave*; if the fake body followed it
too, the two could never disagree, and a wave at one rate handing over to a body at
another is the case worth being able to hear.

**A session with ten breaths in it moves the pace.** `learnPace()` sets it halfway between
that session's average and its fastest breath — not the average, because the wave is where
you *start* and the owner works their way down inside a session (6.2 → 2.5 a minute over
seven minutes in one recording here), so opening at the average would ask them to speed up
to meet it. It says so on the summary through `Review.note`, not in a toast: a toast at
the end of a session queues behind the update announcement and loses. It is a default, not
a target — nothing scores anyone against it, and the slider still wins.

**The sound switch in the header is not a saved setting.** `Shore.mute` lives for the
visit. The volume slider is the setting; this is a way out of silence, and back into it,
for a phone where the sound did not start itself. It calls `wantAudio(true)` — the tap
*is* the gesture, so it must not go and ask whether the page has been touched.

**The home screen is one wave and the sound of it, from one signal.** `Shore` in
`src/main.js` owns both: `reach` is the demo breath, the drawing and `Audio.frame()` are
fed from the same number on the same frame, and the crest fires where the spray is thrown.
They match by construction, not by tuning — do not give either one its own clock.

The wave washes up the sand and drains back, which is a beach and is also a breath: it
advances over the inhale, hangs, drains over the exhale, rests. The spray is launched at
one and a half to three times the speed of the water that threw it, because at the water's
own speed the edge outruns it and the drops trail behind on the wet side.

**The waves have their own band above the text and must not sit behind it.** They were
behind it and legible enough to read over, which is not the same as not being in the way.

**The sound starts itself, which a browser will not let it do.** `Shore.wantAudio()` tries,
and if the context comes up suspended it takes the first `pointerdown` or `keydown` the
page gets. There is no way around the gesture requirement; there is a way around making
someone press a button for it.

**Demo mode is not a sine wave.** It is the shape the owner described from their own
trace — a long flat bottom, a quick rise, a pause at the top, a slower fall — at 6/min,
with smootherstep on the two strokes so the turnarounds have no corner for the τ = 0.35 s
filter to ring on. It was a sinusoid, which is exactly the case the tracker finds easy and
which hid both of the timing bugs this app has shipped. Do not put the sine back: demo mode
is how the sound gets auditioned, and it should audition against something breathable.

**Nothing but `Recorder` may write a sample channel.** `Store._write` refuses any write
that would replace a non-empty motion channel with an empty one, and says so in
`lastError`. This is not defensive coding for its own sake: `Review.persist()` called
`Store.put(this.session)`, the session on that screen is deliberately fetched without its
samples, and so the one action a person takes to make a recording more useful silently
destroyed the raw signal of three of the four recordings that existed at the time. Two of
those three were deleted as unreplayable; the survivor is `breathe-20260831-0853.json`,
and it is still the one file here with no raw motion in it.

There is now no metadata-edit path at all — nothing on the session screen writes anything,
so `setTrim`, `setLabels` and `_editMeta` are gone (§6a). The store's refusal is what
actually holds the promise, and it is the part to keep: the edit path was the polite version
of it. **Both ways into the session screen still fetch with `{motion:false}`**, because the
graph draws from `derived` at 10 Hz and materialising 48 000 motion rows for that is a pause
nobody asked for. `Review.startHr()` reads the raw rows separately, once, after the screen
is already up — and never writes them back.

**A session is as long as its longest channel, not as long as its motion.**
`Recorder.MAX_MIN` stops the raw 60 Hz channel at 45 minutes — 162 000 samples, 2.6 MB
of buffer — while the derived channel runs to 90. `Store.build` read the length off
motion alone, so a 63-minute session was written claiming 2700.012 s, and because the
review screen clamps its time axis to `durationSec`, the last eighteen minutes of a
recording that was sitting on the phone could not be scrolled to. It takes the later
of the two now; `hz` still divides by the motion span, because that is the span those
samples actually cover. Files written the old way are read past rather than migrated,
in `Review.prepare` and `tools/analyze.mjs`. A truncated recording also carries a
`recording-truncated` event, and the session screen uses it to say why the heart rate
stops partway along a lane the breathing runs the whole length of.

**A summary of a session is never the last sample of it.** `Store.calFromEvents` fills
`calibration.axis` from the `axis` events, and it used to take the last one — which is the
one event guaranteed to be wrong, because a session ends with the phone being picked up
and the axis tracker follows it. The 0906 recording ran thirteen minutes at
`[-0.03, 0.995, 0.09]` and was exported carrying `[-0.42, 0.90, 0.10]`, 24° off. Filtering
on the event's own `ok` flag does not save you: confidence is an average over several
cycles, so it lags, and it recovers to 0.59 and 0.84 while the axis is still 35° and 24° off. It
takes the **median of the confident samples** now, and sign-aligns them first because an
eigenvector has no sign and two consistent axes would otherwise cancel. `tools/analyze.mjs`
does the same arithmetic so the files already committed read correctly. The same hazard
applies to anything else summarised from the end of a session.

**Language: the English lives in `index.html`, keyed by `data-t`.** `src/i18n.js` holds a
table per language and `apply()` swaps the text in. So the page reads correctly before any
script runs, a missing key falls back to the English in the markup rather than showing a
key name, and the markup is still what you edit to change the English. Strings the script
raises — notices, labels that change with state — call `t(key, vals, english)`; the third
argument is the fallback, and it is not optional in practice. `tools/smoke.mjs` asserts
that every key used anywhere has a German string, and drives every screen in German.

**The home screen has to survive a translation.** It is sized for a small phone and
German runs longer than English — six wrapped lines against four, before those lines were
shortened. The intro scrolls rather than clips now, which removes an old trap (anything
taller than the stage used to be unreachable), and `tools/smoke.mjs` compares the wrapped
line count of each setup line against its English. A first screen that needs scrolling is
still a bad first screen.

**`RELEASES` is deliberately not translated.** It grows by a paragraph whenever anything
changes, and a translation of it would be stale within a day of being written.

**Every saved control belongs in `SLIDERS`, `TOGGLES` or `CHOICES` in `src/main.js`.** Each row
of those tables says what the control drives, what its default is, and what key it saves
under; the wiring, the restore, the save and the reset are all generated from them. A
control wired by hand gets three of the four and looks fine until someone reloads. The
tables do not care which screen the element is on — the pace slider is a `SLIDERS` row and
sits on the home screen. Two controls are deliberately outside them and each says why in a
comment: demo mode, which is not saved on purpose, and the header's sound switch, which is
a button whose label says what the next tap does rather than a switch with a state to keep.
`resetMixBtn` puts the sound controls back; volume, sensitivity and pace are the user's and
are left alone.

---

## 4. Signal-chain invariants

The numbers below were chosen against the physics, not tuned by ear. Changing one without
re-running the harness is how this regresses.

**Band.** Breathing at 5–20 breaths/min is 0.08–0.33 Hz. The chain isolates roughly
0.013–0.45 Hz:

```
raw (accelerationIncludingGravity, m/s²)
  → smooth   = lp(raw,    τ = 0.35 s)   # kills pulse, tremor, sensor noise
  → baseline = lp(smooth, τ = 3 × period, 12–60 s)   # tracks posture and settling
  → d = smooth − baseline               # the band-passed gravity deviation
  → s = d · u                           # u = breath axis from calibration
```

- **Use `accelerationIncludingGravity`, not `acceleration`.** Belly motion is quasi-static
  tilt; the gravity-removed vector is near zero at these frequencies. `acceleration` is only
  a fallback when the gravity variant is absent. Both are m/s² on three axes:
  https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent
- **The baseline spans three breaths, not twelve seconds.** It is a high-pass, and a
  high-pass turns a hold into a ramp: across a 10 s hold a τ = 12 s baseline has already
  climbed 57 % of the way back to the signal, so the app hears an inhale starting while
  the belly is flat. A recorded session at 3 breaths/min holds the bottom for 5–10 s, and
  against the raw tilt the sound was swelling a median 1.9 s early and up to 9.8 s early.
  `τ = clamp(3 × period, 12, 60)`. The floor is the old value, so nothing moves for
  ordinary rates; the ceiling keeps a standing postural offset (τ × drift rate) smaller
  than a breath. Do not put it back to a constant — the constant is what breaks slow
  breathing, and slow breathing is the point of the app.
- **All filters take measured `dt`.** `devicemotion` fires at a regular but
  device-dependent interval (https://developer.mozilla.org/en-US/docs/Web/API/Window/devicemotion_event);
  iOS is around 60 Hz. Never hardcode a sample rate — the passband must not move if the
  rate does. `dt` is clamped to 0.5 s and falls back to 1/60 on a stall.

**Axis tracking.** There is no calibration. `trackAxis()` keeps a covariance of `d` with
exponential forgetting (τ = 25 s) and re-solves the dominant eigenvector every 0.4 s by
power iteration **warm-started from the axis already in use** — so it costs a handful of
rounds and cannot jump between refreshes. Early on the forgetting factor is `max(1/n, …)`,
which averages everything seen so far and converges in seconds rather than time constants.

**The covariance is taken about the mean.** Postural drift leaves a standing offset in `d`
— 0.6 m/s² per minute puts 0.12 through the 12 s high-pass, larger than a breath — and a
covariance about zero locks the axis onto that offset. The drift check went from 0.00/min
to 6.00/min when this was fixed.

`√λ₁` is `axisAmp`, the size of a breath in m/s². It is the only physical quantity in the
chain and the one that tells a belly from a table.

**Sign is observed, not guessed.** An eigenvector has no natural sign, and the seed the
power iteration starts from — the screen normal — is very nearly orthogonal to the answer
on a phone lying on a belly, so which of the two directions it lands on is settled by noise
in the first seconds. Across the five recorded sessions the axis came out along the **same
line every time** — 0.0°, 1.6°, 3.4° and 9.5° apart — and the sign was a coin flip. The two
sessions the owner reported as inverted are exactly the two that came out negative.

`resolveSign()` reads it off the lead-in instead: `Breath.lead(ref)` is fed the wave the
user is breathing along with, once per sample, and accumulates `Σ s·ref` against
`Σ |s|·|ref|`, weighted in m/s² so the seconds before the axis has converged count for
little. It needs `leadMag > 1.0` and `|r| > 0.20`; below either it **leaves the sign alone**
rather than flipping a coin. Resolved once and then left alone — a sign that changes
mid-session is indistinguishable from the user turning over. It re-arms only after 45 s of
lost tracking. *Flip direction* stays the user-facing escape hatch.

The 1.0 threshold is measured, over the first 30 s of every recording against a 6/min
reference at every phase (theirs is unknown): the three belly sessions accumulate 8.6, 77
and 135, a phone on a table 0.11, the bogus recording 0.13. Eight times of margin either
way.

**Three things that cannot resolve the sign, so do not try them again.** Timing — the old
test flipped when `exhaleDur < inhaleDur*0.8`, on the assumption that relaxed breathing
exhales more slowly; it never fired in any of the five recordings, including both inverted
ones, and it could not be trusted if it had, because the detector measures the interval
between turning points and a pause lands inside whichever stroke it falls in (58% of the
held time in the good session sits mid-wave, not at either end). Shape — the signal does
linger at one end, but two recordings agree and a third is silent, which is not a sample.
Orientation — whether the phone tilts toward the head or the feet as the belly rises
depends on where it sits relative to the fullest part of the curve; the belly's upward
travel would settle it and is placement-independent, but at 3/min and a centimetre it is
~0.0005 m/s² against a tilt of 0.5, three orders of magnitude under.

**AGC.** `rms = lp(s², τ = 14 s)`, `scale = max(√rms · 1.55, 0.006)`, output clamped to
±1.8. The 0.006 floor stops the gain running away when the phone is on a table. If you
raise the τ, the app takes longer to adapt after the user shifts position.

**Known bias.** The τ = 0.35 s smoothing filter delays sharp transitions more than gentle
ones, so on asymmetric breathing the reported inhale runs ~0.4 s long and the exhale ~0.4 s
short at a 7 s cycle. The total is unaffected. The harness asserts these bounds explicitly
rather than the true values — if those checks start failing, the smoothing τ has moved.

**That ~0.4 s is a figure for a 7 s cycle and it does not stay 0.4 s.** Measured on
the waking stretch of `breathe-20260907-1553` — a 23 s cycle, deep and clean — the
body's own strokes are nearly symmetric (rise 11.35 s against fall 10.97 s, ratio
1.03) while the app reported 13.08 and 10.31, a ratio of 1.27. That is **2.4 s of
asymmetry the body did not have**, six times the documented figure, and it does not
split evenly the way the note above describes: +1.73 s onto the inhale against
−0.66 s off the exhale. The combined magnitude is roughly what scaling 0.8 s by
23.7/7 predicts, so the *size* is consistent with the filter; the lopsidedness is
not explained. **Do not read `inhaleSec`/`exhaleSec` from a slow session as the
body's own timing** — at three breaths a minute they carry a couple of seconds of
the filter in them. The review screen measures its four phases from turning points
and the rest gate for this reason, not from these two fields.

`resolveSign()` sets `Breath.flipped` when it inverts the axis, and the render loop
copies it into each `axis` event purely so an exported session can say so. It changes no
behaviour, and **it is not a warning**: an eigenvector has no natural sign, so the flag
says the mechanism ran, not that the session came out upside down. It is set on two of
the thirteen recordings here and one of them is the reference session. (There is no
`finishCalibration()`; there has been no calibration step for several releases.)
`Breath.vel()` returns the *signed* velocity, −1..1, positive while inhaling. The
audio engine needs direction; `speed()` only ever carried magnitude.

**Cycle detection.** Peak/trough with hysteresis scaled to the depth the user actually
breathes at: `H = clamp(strokeAmp · 0.30, 0.30, 0.80)`, where `strokeAmp` is an EMA
(α = 0.25) of measured peak-to-trough excursions, seeded at 1.7. Periods outside 3–36 s
are discarded — see §4a for the fast end and §4b for the slow one. Period EMA α = 0.45, bpm EMA α = 0.4. Lowering the coefficient makes it
double-count on noisy signals; raising it drops shallow breaths.

`H` was a fixed 0.34 until the first real recording measured a median stroke of 1.75
normalised units — so the threshold sat at 19 % of a breath, and 56 of 57 exhale bottoms
cleared it more than 0.6 s before the signal reached half a stroke. At `H = 0.61` on that
same recording the count falls to 23 of 57 with the *identical* 57 peaks and troughs and
the same 11.28 s median period, so the sensitivity costs nothing in rate tracking.

**Rest.** Slow breathing has real holds in it. `detectRest()` compares `|ṡ|` against this
user's own **peak** stroke velocity, followed directly: `slopePeak` attacks at τ = 0.5 s and
releases at τ = 30 s, so a stroke sets it within half a second and it holds across a long
pause. It enters "still" under a ratio of 0.22 and leaves it over 0.50 — a dead band, so a
wobble on the threshold cannot chatter.

That peak used to be *inferred* from the mean as `mean · 1.57`, which is the ratio for a
sinusoid and only for a sinusoid. A 3 s inhale inside a 20 s cycle sits several times
further above its mean, so the inferred peak came out far too low, every hold measured as
movement against it, and the gate stayed open through exactly what it exists to catch —
12 % of a hold-heavy session read as rest where 43 % does now. **Do not re-derive the peak
from the mean.** The thresholds are unchanged because they were always expressed against a
peak; only the estimate of it moved.

**A stroke may not set that peak until the gain has converged.** `slopePeak` is measured in
normalised units, and normalised units mean nothing until the AGC does. It opens from
`rms = 0.02` — a scale of 0.219, right for a modest breath and three times too small for a
deep one — and converges over τ = 14 s. On the 2055 recording the phone settled at 45.0 s
(at `SETTLE_CAP`, not by the hold test: it was still being moved) and the projection then
swung from +0.63 to the ±1.8 clamp in 1.3 s, five times faster than any real stroke in that
session, purely because the gain had not caught up. `|dsLp|` hit 2.27 against a true stroke
peak of 0.37, `slopePeak` latched to 1.90, and since the reference releases over two periods
— 52 s at 2.3 a minute — the ratio never cleared the 0.50 leave-threshold again for the best
part of a minute. The gate sat at 0.00 through the first three real inhales and the session
opened silent; the owner heard the fourth arrive, drop out and come back half a second
later. So `REST_WARM` is 28 s, two AGC time constants, and for that long after settling a
stroke may not raise the reference. It still *decays* throughout, so the seed cannot latch
either, and nothing else in the chain waits on it.

**Lowering the seed instead does not work, and was measured.** `slopePeak` starts at 0.55
and the value that broke this was 1.57 — three times the seed, so the seed was never what
set it. Reseeding to 0.05 moves the first inhale's reference from 1.579 to 1.559 and its
gate not at all; doing both pins the reference at its own 0.05 floor for two breaths, and
then no hold is detected at all. Do not re-derive this from the seed.

`resting` needs 0.35 s of holding, and `restGate` fades both ways over
0.30 s. **`vel()` and `speed()` are both multiplied by `restGate`.**
This exists because velocity is normalised against breathing rate in `Audio.frame()`: at
5.4 /min the reference peak is 0.216, so a belly tremor of 0.05 divides out to a
quarter-strength inhale. Comparing against the rate alone cannot tell a hold from a stroke;
comparing against the user's own strokes can.

**Those two numbers are a latency, and the two ends of a breath do not give it the same
amount of time.** They were 0.5 s and 0.60 s — about 0.8 s from the belly stopping to the
sound being gone. Across the eight recordings `tools/onset.mjs` can read, the median hold
at the top of an inhale is about a second (0.48 to 2.55 s, six of the eight at or under
1.05 s) where the bottom of an exhale holds about two and a half. So the bottom comfortably
outlasted the latency and the top did not: the exhale swelled while the belly was still at
the top, and the owner reported exactly that — the bottom good, the top too early. Time
actually spent silent inside the top hold was 0.03 and 0.22 s on two of the 0.19.0 sessions
against 1.13 and 0.80 s at their bottoms.

**`breathe-20260830T223632.json` is why that lasted.** It is the recording every other
constant in `detectRest` was measured against, and it is the *only* session of the eight
that holds equally at both ends (2.55 / 2.45 s). Measured on it, a symmetric gate looks
correct. This is the standing hazard in this section: a constant fitted to one recording,
right on that recording and wrong everywhere else. **Check a change to any of these
against every session `onset.mjs` can read, not against one.**

The thresholds above (0.22 in, 0.50 out) were deliberately left alone — they decide
*whether* a hold is a hold, and they were never what was wrong. Raising the enter
threshold to 0.30 reads better on the early counts while taking the gate to 43–56 % of a
session and pushing one session's inhale onset to 2.5 s *late*. That is buying silence,
which is the failure this gate exists to avoid. A separate `slopePeak` per direction was
also measured and rejected: the reference flips sign mid-hold and the top regressed on
every other recording. Both are written up in `recordings/CLAUDE.md` §4 with the numbers.

**Phase.** `phase = atan2(−ṡ_lp / ω, s)` with `ω` clamped to 0.25–2.2 rad/s and
`ṡ` low-passed at τ = 0.28 s.

```
phase = 0        top of the inhale
phase ∈ (0, π)   exhaling
phase = ±π       bottom of the exhale
phase ∈ (−π, 0)  inhaling
```

Nothing else depends on this convention now that the pacer is gone, but every recorded
session carries a `phase` channel that uses it, so replay and analysis still read it.

---

## 4a. Is it breathing at all?

The app used to sonify whatever the accelerometer produced. `recordings/breathe-*-bogus.json`
is a phone left on a table and then waved by hand, and the app reported **248 breaths at
26/min** from it. Two numbers now come out of `scoreConfidence()`, because the two questions
have different deadlines:

| | what it asks | how fast | what it drives |
|---|---|---|---|
| `follow` | is there movement of a plausible size? | seconds | the sound |
| `conf` | is it rhythmic enough to call a rate? | a few cycles | rate readout, breath count, recorded `bpm` |

Three terms, each set against measurement rather than taste:

- **size** — `axisAmp` between a floor and a ceiling. Real sessions measured 0.32 and
  0.45 m/s²; a phone on a table 0.007; being waved 6.4. Both bounds matter — a belly does
  not move the gravity vector by six.
- **rhythm** — how alike consecutive periods are. Real sessions 1.09–1.29×, the bogus
  recording 1.66–6.03×. **Capped at 0.30 until three periods exist**, so "no evidence yet"
  cannot read as "confident". That cap is what keeps the gap structural: a rate is reported
  above 0.45, and confidence without rhythm evidence cannot reach it.
- **calm** — `motionRms`, which rejects a phone being carried.

The plausible period band is **3–36 s**. The fast end was 2 s, which admitted the bogus
recording's 1.2 s "breaths"; nobody using this app breathes faster than 20/min. For the
slow end see §4b.

**Sensitivity** (a user control, 0–1) moves both the size floor and the rhythm tolerance.
Where the line falls between a shallow breather and a still phone depends on the body and
where the phone sits, and is not something two recordings can settle.

**Do not re-tune these against the recordings in `recordings/`.** Two sessions is not a
sample; the sensitivity control exists so the user can settle it on their own body.

## 4b. The slow end

**The target range is 14 down to 1 breath a minute, and the owner works their way down
inside a session.** Their 0831 trace descends 6.2 → 2.5/min over seven minutes. Nothing in
the chain may need restarting for that, and nothing does: the baseline spans three of the
*current* periods, the hysteresis follows the learned stroke depth, the AGC re-normalises,
`velRef` follows the rate, and the rest reference releases over two periods. What the app
had instead of a range problem was a set of **hard stops** set for a narrower range. Those
are the numbers below. The harness has a check that walks 8 → 2/min without a reset.

`reward(bpm)` in `src/main.js` is two segments, not one line: 0.75 of the range is earned
between 14 and 6/min, the remaining 0.25 between 6 and 1. One straight line to 6 reached
its ceiling ninety seconds into that session and never moved again through the six minutes
that followed. Weight the first segment down and you rob an ordinary breather to pay a very
slow one; the split is the trade, and it is meant to be argued with rather than tuned
quietly.

The owner breathes at a median **2.9 breaths a minute**, with a period distribution of
p25 17.8 s, median 20.4 s, p75 24.3 s and a longest of 30.1 s. Two constants were set for
someone breathing three or four times faster than that, and both were measured against
that recording rather than guessed:

- **The detector's period ceiling was 30 s**, so the longest breath in that session was
  discarded outright, and 6 of its 28 periods sat within 20% of being discarded. It is
  **70 s** now — 0.86 a minute. The fast end has not moved and must not: that one is
  load-bearing against the bogus recording and §4a explains why. The slow end never
  rejected anything, and has twice been the thing that discarded a real breath.
- **The baseline ceiling was 60 s**, which is three periods only down to a 20 s breath.
  **150 s** now. Raising it was measured rather than assumed: the drift check reads 6.00/min
  at both 60 and 200, the phone-on-a-table check is unchanged, and the bogus recording still
  peaks at 0.135 — because a *steady* standing offset is taken out by the
  covariance-about-the-mean and by the AGC. The ceiling bounds a runaway; it does not shape
  the passband.
- **The rest reference released at a fixed τ = 30 s.** That is two hold-lengths at 6 a
  minute and half of one at 1, so during a long hold the reference decayed, the ratio
  climbed, and the gate re-opened on nothing. It follows the rate now: `clamp(2 × period,
  30, 150)`.
- **`Audio.frame()` clamped `bpm` to a floor of 4/min** before computing the velocity
  reference. At a real 2.9/min that made the reference **32% too large for the whole
  session**, so every velocity-fed layer — the swell's inhale gain and resonance, the
  foam, the spray — ran about a quarter under-scaled. The floor is 2/min now, and the
  reference is `velRef(bpm)`, exported so the smoke test can check it directly rather
  than inferring it from a filter somewhere.

`omega` is clamped to **0.087**–2.2 rad/s — a 72 s breath, just past the detector's own
ceiling — because the recorded `phase` channel was being bent for anything slower than the
old floor.

The DSP harness tracks 12, 6, 3, ~2 and 1/min, and walks a rate down from 8 to 2 without
a reset. **The 1/min case is synthetic and says so** — nobody has recorded a 60 s breath
for this repository, and the harness's tilt is a test signal, never evidence about a body. The 2/min case deliberately alternates 27 s
and 32 s breaths, because real slow breathing is not metronomic and a clean 30.0 s
sinusoid slips under a 30 s ceiling: with the old ceiling that check reports 2.18/min from
3 of 6 periods instead of 2.02 from 6 of 6.

**Do not re-tighten either constant to "reject noise".** Neither one is what rejects the
bogus recording — size, rhythm and stillness are, and they are unchanged.

## 4c. Phase one: settling

Reaching over to tap Start, or laying the phone on the belly, swings the gravity vector by
tens of degrees where a breath moves it by a fraction of one. Fed to the filters that swing
is a step, and a step through a high-pass is a ramp several breaths long — so the opening
of a session was spent sonifying an event that was already over. Measured on the two
sessions recorded on 1 September: a phone lying untouched on a table reported `follow` of
0.88, its projection sat pinned against the ±1.8 clamp from the first sample, and the axis
locked onto the tap. **`Breath.settled` gates the whole chain.**

Two things, both in `src/breath.js`:

- **The first `devicemotion` event is dropped.** It is not a reading. Both 1 September
  recordings open with one: a phone flat and untouched reported (1.81, −5.95, −7.81) before
  settling to (0, 0, −9.85) one sample later, and every filter here is seeded from the first
  sample it sees. At 60 Hz waiting one event costs 17 ms.
- **`trackSettle()` compares two smoothed copies of the gravity vector**, τ = 4 s and
  τ = 12 s, and settles when the angle between them has been under 1.5° for 2 s, after a
  1 s warm-up. Both are far slower than a breath, so an oscillation moves them together
  and a *step* pulls them apart. Until it settles, `base` is pinned to `smooth`, so `d` is
  exactly zero: nothing reaches the axis tracker, the gain, the cycle detector or
  `Breath.lead()`, `s` reads 0 and `follow`/`conf` stay 0.

**A rate test was tried first and must not be put back.** It measured how fast the tilt was
turning and separated every recording in this repository cleanly — but only because they are
all slow breathing. Against a synthetic 12 and 20 a minute at the same depth it never
settled at all, because at those rates a breath alone turns the tilt faster than any usable
threshold. The two-filter test settles 3, 6, 12 and 20 a minute alike.

**The warm-up is load-bearing, and one second is the size of it.** Both filters are seeded
from the same sample, so they start identical and drift apart over a time constant; without
`sinceBegin > SETTLE_WARM` the hold can be satisfied by the seeding alone. It was
`TAU_FAST`, four seconds, which put a 6 s floor under a phone that was already lying still —
too slow to open a session on. Removing it entirely is a second too far: the bogus
recording's peak confidence goes 0.14 → **0.38**, past the 0.45 gate's neighbourhood and
past the 0.35 the harness asserts. One second keeps every rejection and halves the wait.

Measured over every recording here: everything already lying still settles at the 3 s floor
— table, both belly-start sessions, and the session the owner called great; the session
started with the phone in the hand runs to the 45 s cap (its own test says 53 s); three
minutes of deliberate shaking **never**. Against the same recordings the table session's
peak `follow` falls from 0.88 to 0.30 and its projection from 1.80 to 0.03.

`SETTLE_CAP` is 45 s and is a bound, not a lock-out: past it the tracker listens anyway and
the confidence gates of §4a decide. **There is no way back into phase one.** Once a session
has settled it stays settled — shifting position mid-session is the axis tracker's and the
AGC's job, and dropping back into a phase that reports nothing would take the sound away
from someone who is still breathing.

**Do not reseed the AGC at the handover.** `reset()` leaves `rms` at 0.02, the gate means it
has not run at all, and the signal opens from a flat line at a plausible gain. Seeding it
lower — the obvious thing, since nothing has been measured — pins the first two breaths of
a real session against the clamp.

## 4a2. Pulse (experimental)

Ballistocardiography from the same accelerometer. It is **off by default** and must stay
that way: on a belly the beat is one to ten milli-g against a breathing tilt of 90, and it
finds nothing far more often than it finds something.

- Band-pass 4–14 Hz, **two poles on the high-pass**. One pole leaves breathing only 27 dB
  down, and rectifying that leak produced an envelope with no beat in it at all — the
  autocorrelation was a clean monotonic slope from the breathing and nothing else.
- The envelope is de-trended (`τ = 0.35 s`) before buffering, because rectification folds
  slow modulation straight back in.
- **Take the best *local* maximum of the autocorrelation, never the global one.** The
  envelope is smoothed at 60 ms, so neighbouring samples correlate strongly and the curve
  decays monotonically from zero lag; the global maximum is always the shortest lag tried,
  whatever the real rate.
- **Prefer the shortest lag within 80 % of the strongest.** Every beat also peaks at twice
  its period. Without this the estimate alternates between a rate and half of it, and any
  smoothing then parks on an average the heart never had — 96/min was reported as 48.
- A jump over 20 % replaces the estimate rather than blending into it, for the same reason.
- **`MAX_MOTION` is 0.25 m/s², and it must stay above the noise floor of a still body.**
  It was 0.05, which is *below* it: 9.5 minutes of someone lying quietly with the phone on
  the belly measures 0.084 median and 0.117 at the 95th percentile, so `reading()` returned
  0 for the whole of every session and the readout could never show anything at all. 0.25
  clears a still body twice over and sits five times under a phone being carried (1.28 on
  the bogus recording). Any tightening of this number needs a still-body measurement first.
- `reading()` returns 0 whenever confidence is under `MIN_CONF` or `Breath.motionRms`
  exceeds `MAX_MOTION`, and the UI shows a dash. **Never hold the last number on screen
  after the evidence has gone** — that makes it look far more reliable than it is.
- No medical claims. It is labelled experimental in the settings and says so plainly.

**It is also run after the fact, over a stored recording, by `src/hr.js`** — the same
estimator, unmodified, fed the same way, so the two can never quietly disagree. This exists
because Pulse is off by default and therefore `hr`/`hrConf` are empty in effectively every
recording anyone owns, while the raw 60 Hz motion those channels would have been derived
from is stored in full. So the session screen shows a heart rate on recordings made long
before the setting was ever switched on. Two rules there: it uses an isolated instance
(`Object.create(Pulse)` plus `reset()`, which assigns every stateful field) so it cannot
leave the live estimator primed with a recording's filter state, and it does **not** run the
breath tracker to get `motionRms` — that is a τ = 0.35 s smoothing and a τ = 1.5 s average of
the residual, twenty lines of `Breath.push`, and running five hundred to get them would
double an already slow pass. The pass is chunked and yields between chunks; 48 000 rows in
one go is a visible stall on the screen it is drawing into.

On the 2055 recording it reports on 773 of 795 points at a median of 77.3/min, which agrees
with an independently written band-pass and autocorrelation to within 5.5/min on the five
stillest stretches. **That is still two implementations of one method agreeing, not
validation of the method** — the caveat above is unchanged and applies wherever the number
is shown.

Measured on synthetic data: correct within 4/min across 42–135 bpm (39 of 39 runs), zero
false positives on noise over 10 runs, and a lock threshold around 2 milli-g of beat
amplitude. On the one real belly recording that carries motion rows it holds 73–83 /min
across 9.5 minutes (p50 78.5) at confidence 0.46–0.98, reporting on 55 of 55 samples, while
the bogus recording gives 4 scattered readings out of 14. That is plausible and remarkably
steady, but **steady is not correct: it has still never been checked against a real
heartbeat.** Say so wherever the number is discussed.

## 5. Audio invariants

- **`Audio.frame(f)` takes an object, and it carries direction.** `tools/smoke.mjs` holds
  this as a check rather than a hope: it drives `frame()` at the same belly position and
  the same speed in both directions and asserts that the parameters differ. With `vel`
  replaced by `|vel|` that check reports 0 parameters differing, which is what the bug
  below actually looked like. The old positional
  `frame(level, speed, rich, …)` passed only the *magnitude* of belly movement,
  so inhaling and exhaling at the same belly position produced identical parameters —
  no amount of mix tuning could make the two halves distinguishable. `f` now carries
  `{level, vel, speed, inhaling, resting, rich, bpm, dt}`, where `vel` is signed and
  positive while inhaling. There is no `pacerLvl` or `pacerVel` — the guide tone and its
  two oscillators are gone from the graph. **If a voice ever sounds directionless, check
  that `vel` is actually being passed before touching the voice.**
- **Velocity is normalised against the current rate.** Peak `|vel|` scales with
  breathing rate: at 6/min it is ~43 % of its 14/min value, because `ds/dt` peaks at
  `ω = 2π·bpm/60`. Dividing by a fixed constant made every velocity-fed layer quieter
  exactly as the user slowed down — the app rewarded slowness with `rich` while fading
  out its most breath-like layer. `frame()` divides by the peak the current rate
  implies. Do not replace that with a constant.
- **Shore is the sound; the others are experiments, and they are concepts rather than
  presets.** `src/voices.js` holds four more, picked under Try (`voicePick`, a `CHOICES`
  row, saved as `voice`) and swapped live by `Audio.setVoice()` with a 0.8 s crossfade —
  the outgoing voice is stopped and unhooked once silent, and `tools/smoke.mjs` checks
  nothing is left looping. Each maps the breath onto something different: wind onto the
  spectrum, rain onto *density*, whisper onto a vowel, steps onto counted notes. A new
  one should be a new mapping, not a new timbre on an old one. Every voice must pass
  the same two checks the shore does (inhale ≠ exhale, top ≠ bottom), carry a `top()`
  and a `bottom()` that are unlike each other, and come within ~2 dB of the shore on
  `tools/audition.mjs` — rain was 6 dB hot and peaking at 0.98 until that tool
  measured it. A voice that earns its keep becomes the default by the owner's call,
  not by quiet promotion. **Travel** (`tglTravel`) pans whichever voice is sounding
  with level — left empty, right full — through one `StereoPanner` ahead of the
  width network.
- **Seven controls, and four of them are the shore's.** Tide and Harmonium were deleted
  rather than kept as also-rans. Swell, foam, spray and undertow hide while another
  voice sounds; break, brightness and space mean the same thing in every voice. `Audio.mix` carries swell, brk, foam, spray, under
  (0–1.5, so a layer can be pushed past its designed level), and bright/space (0–1).
  `setMix(key, v)` is safe at any time. Brightness moves every filter corner together over
  ±1.55 octaves, **except the undertow, which follows at `br^0.35`** — taking the bottom
  out along with everything else makes the sound thinner rather than darker.
- **There is no pitched layer.** A 55/110 Hz sub and a pair of upper tones sat under the
  water behind a `tone` control; the owner called them annoying and asked what they were
  for, which is the right question — they read as a drone laid over the sea rather than as
  part of it. Deleted, control and all. Do not reintroduce a pitch centre "for warmth";
  `rich` is the warmth channel. The one pitched sound is the *steps* experiment, and it
  stays on the right side of that line by construction: plucked, pentatonic, nothing in
  it sustains, and it carries information (how far you breathed) rather than warmth.
- **Space is width first, reverb second.** A send alone was inaudible, and correctly so:
  the voice is entirely noise, and convolved noise still sounds like noise because there is
  no transient for a room to smear. Space now drives a mid/side width gain (0.35 narrow,
  1.9 wide) on the whole voice as well as the send. If the width network is ever removed,
  the control goes back to doing nothing you can hear.
- **The break announces itself when its slider moves.** It only ever sounds at the top of a
  breath, so a user adjusting it while sitting up holding the phone heard no difference
  between 0 and 150 — the event was simply never firing. Moving `#mBreak` previews the
  crest, debounced at 900 ms. Any control whose sound is an event rather than a level needs
  the same treatment.
- **Everything is a `setTargetAtTime` on a smoothed parameter.** Never set an
  `AudioParam.value` directly in the render loop; it produces zipper noise on a signal this
  slow. Time constants in `Audio.frame()` are 0.09–0.5 s and are part of how the instrument
  feels.
- **`rich` saturates at 6/min and the owner breathes at 3.** Known, deliberate, and not to
  be "fixed" without asking: `0.28 + 0.72·clamp((14 − bpm)/8)` reaches 1.0 at 6/min, so on
  every session they have recorded `rich` has been pinned at maximum from the second breath
  onward. Extending the curve down takes something away from an ordinary breather to give
  it to a very slow one, and feeding it from the holds instead rewards a behaviour, which
  is instruction wearing a different hat. See the README's open questions.
- **`rich` (0–1) is the reward channel.** It opens the drone low-pass, fades in the pad, and
  raises reverb wet. It rises with slowness alone, `0.28 + 0.72·clamp((14 − bpm)/8)`, then
  is low-passed at τ = 3 s so the reward arrives as a gradual warming rather than a switch. Anything new that rewards the user should feed
  `rich` rather than adding a parallel mechanism.
- **The turnaround markers fire from `Breath.onExhaleStart`**, strength scaled by the
  preceding inhale duration. Keep them under ~0.16 gain — a cue, not a downbeat.
  `bell()` dispatches to the current voice, and each voice times its *bottom* marker
  from the top one, so removing this call silences both.
- **`DynamicsCompressor` at threshold −10 dB, ratio 12 is the output limiter.** Layers can
  sum unpredictably when a user breathes hard; do not remove it.
- **A context built before the page has been touched is a context that never speaks.**
  `Shore.wantAudio()` used to build one on load, every time; on iOS it comes up suspended
  and does not reliably resume, so the home screen was silent until a session had been run
  and `Audio.stop()` had torn that context down — which is why the sound only ever arrived
  the second time round. It now waits for the first gesture (`navigator.userActivation`
  where it exists, an observed `pointerdown`/`keydown`/`click` otherwise) and builds the
  context inside it. If one comes up suspended anyway, `Audio.discard()` throws it away so
  the next gesture gets a fresh one — do not add a retry loop that keeps calling `resume()`
  on it.
- **iOS silent switch:** `primeSilentChannel()` starts a silent looping `<audio>` element so
  the page is treated as media playback. This is community-reported behaviour, **not a
  documented API**, and has not been verified against WebKit source. If it stops working,
  the fallback advice is headphones — do not build anything load-bearing on it.

---


## 6. Testing

**The gate is `node tools/verify.mjs`.** It runs every step CI runs (both suites below,
`--android`, onset, replay and analyze over real recordings, and the workflow contract),
runs them all even after a failure, prints only what failed, and ends on `VERIFY: PASS` or
`VERIFY: FAIL (<steps>)`. CI's test job calls that same file, so the two cannot drift;
`node tools/verify.mjs smoke` runs one step. There is no `package.json` (§2), so there is
no `npm run verify`.

Two suites. Run both.

```bash
node tools/dsp-harness.mjs      # the signal chain
node tools/smoke.mjs            # everything else
```

### The DSP harness

38 checks, all but two against synthetic tilt: axis recovery with no calibration step, rate tracking at
12, 6, 3 and ~2/min, inhale/exhale split, direction resolved from the lead-in with the phone
inverted — and left alone when there is no lead-in to resolve it from — tolerance to
0.6 m/s² per minute of postural drift, the quality meter, the phase convention, that the
signal is live in the first seconds without detecting cycles, the learned stroke
amplitude, and rest detection — that a hold reads as rest and closes the gate while an
ordinary stroke does neither — and that confidence separates breathing from a still phone.
Two checks replay real recordings from `recordings/` and skip rather than fail when it is
not checked out: the bogus one, asserting peak confidence stays under 0.35 (it is 0.135),
and the 2055 one, asserting the mean rest gate across its first real inhale clears 0.45
(0.00 before the fix below, 0.77 now). The second is there because the synthetic feed
structurally cannot catch it — it settles in three seconds and never opens the gain on a
breath deeper than the seed expects, which is exactly the case that broke.

**Two of the rest checks are a pair and have to stay one.** One holds 8 s at the bottom of
an exhale, which is the case the 0830 recording is full of; it cannot fail for a gate that
is merely slow, because eight seconds forgives any latency — and a slow gate is exactly
what was wrong at the top. The other holds 1.5 s at the *top* of an inhale, which is about
what these recordings actually do there, and requires the sound to have gone quiet by the
end of it: it reports 0.36 with the old constants and 0.08 with the current ones, and the
noise moves neither by more than 0.01. Deleting the short one puts the §4 bug straight
back within reach. Note that a synthetic hold *understates* the problem — the raised cosine
turns sharply where a belly rounds off — so a real recording is still the better witness.

Four more cover the pulse estimator: it recovers a synthetic 62 bpm
heartbeat, it reports nothing on noise alone, it reads through the 0.12 m/s² a still body
produces, and it refuses at the 0.8 m/s² of a phone being carried.

**`feed()` advances `state.t` itself.** A hold loop that also advances it feeds the tracker
33 ms samples and doubles the length of the hold it thinks it is testing; the 8 s check was
really 16 s until this was fixed. If you write a new synthetic-hold check, freeze the phase
and let `feed` keep the clock.

It imports `src/breath.js` and `src/pulse.js` directly. It used to slice them out of
`index.html` between two banner comments, which meant renaming a section silently broke
every tool in `tools/`. Pass a different module directory as the first argument to test
another copy.

The harness synthesises tilt at 0.9 m/s² peak-to-peak, which is what the real recordings
measure. It uses random noise, so it is mildly stochastic — it passed five consecutive
runs at the current thresholds. A single flake is worth re-running once; two is a
regression.

**Run it after any change to `util`, `audio`, `breath` or `pulse`.**

### The smoke test

`tools/smoke.mjs` runs the whole app in Node — `src/main.js` and everything it pulls in —
against a stub DOM built from `index.html`, a stub Web Audio and an in-memory IndexedDB,
all in `tools/stub/`. Around a hundred and eighty checks: it opens each panel, drives the update
flow (check, nothing new, a version arriving, a failed install, the handover), works the
header's sound switch both ways, slows the wave with the pace slider and checks it really
runs slower, turns on Demo mode, taps Start, watches the tracker stay silent until the phone
settles and then the lead-in hand over to it, breathes for three simulated minutes through
the real render loop, switches each experiment on and looks at what changed, taps End,
reads the session screen and the pace it learned from the session, zooms into half of it
and checks the numbers under the graph actually followed the selection rather than still
describing the session, checks the four parts of a breath add up to one breath and the rate
histogram is drawn, then browses, opens the recording again, waits for the heart rate to be
recovered from its stored motion and checks it reached the numbers under the graph, cancels
a pass in flight, exports and deletes the recording — and throws a short one away from the
screen End landed on.

This is what covers the wiring: an id that no longer resolves, a symbol that moved to
another module, a control wired to its effect but not to the thing that saves it, a
parameter written the wrong way. It found two real breaks in the commit that introduced
it. Some checks are structural rather than behavioural, and those are the ones that hold
the no-build-step arrangement together — that `sw.js`'s `VERSION` matches `RELEASES[0].v`
and its `SHELL` lists exactly the files on disk, and that every slider's default in
`SLIDERS` matches its `value=` in the markup.

The stubs are deliberately strict and deliberately small. `getElementById` returns `null`
for an id `index.html` does not carry, so `$('gone').textContent` throws here exactly as
it would in Safari; `setTargetAtTime` rejects a non-finite value; every `AudioParam`
counts direct `.value` writes, so the rule that the render loop never sets one is a check
rather than a convention. A call the app does not make is not implemented, on purpose:
better a loud failure than a stub quietly returning the wrong thing.

It runs in two worlds and every check must pass in both. Plain, it is iOS: motion is
gated behind `DeviceMotionEvent.requestPermission()` and a real tap. With `--android` that
method does not exist, so `requestSensor()` attaches the listener directly. That is the
one branch deciding whether the app works or silently does nothing, and CI runs both.

**Run it after any change to `index.html`, `app.css`, `sw.js`, `store`, `review` or
`main`.** In practice: run it after any change at all.

There is still no browser in this loop. The stubs answer "would this run", not "does this
look right" — layout, real Web Audio and actual Safari behaviour are still only checkable
on a phone.

### Replaying a real recording

```bash
node tools/replay.mjs recordings/some-session.json
node tools/replay.mjs bundle.json --session <id>     # an "Export all" file
node tools/replay.mjs s.json --from 40 --to 200      # one labelled stretch
```

It imports the tracker that ships, so it measures the code that actually runs. This is the
point of recording: an algorithm change can be checked against real breathing instead of
synthetic tilt.

`tools/onset.mjs` answers the one question the harness structurally cannot: how early does
the sound start, measured against the body rather than against the app's own signal? It
finds the usable stretch itself — from `Breath.settled` and confidence over 0.45 — rather
than being handed one, and takes its hysteresis from a 2nd/98th percentile of that stretch
rather than its min and max, because confidence lags by several cycles and is still high for
a few seconds after the phone is picked up at the end of a session. One such sample used to
be enough to set the range: on the 2055 recording that put it at −7.08..10.03 m/s² when the
breathing in it spans 0.375, so the threshold came out eleven times larger than a breath and
the tool reported no cycles at all.

```bash
node tools/onset.mjs recordings/some-session.json
node tools/onset.mjs recordings/some-session.json --src /tmp/variant-src   # A/B a change
```

Ground truth is the accelerometer smoothed at τ = 0.35 s and nothing else — no high-pass,
no AGC — projected on the axis the tracker settled on, with cycles segmented from *that*.
It needs raw motion rows, so it skips sessions exported before that fix. `--src` is the
only flag.

**It measures both turnarounds, and it did not always.** For its first few releases it
reported only trough→peak, so every number it printed was about the bottom of a breath —
which was fine, while the top was arriving up to 1.5 s early on recordings this tool
called healthy. A tool that watches one end of a breath will be believed about both. It
now reports, per direction: the lead in seconds, how many strokes opened more than half a
second early, and the gate at the steepest point of each real stroke — the check that a
fix for "too early" has not simply bought silence.

**The last block is the one that matches what a person reports.** A lead in seconds says
when the exhale channel crossed a quarter of its peak; it does not say whether there was
ever any silence for it to interrupt. So it also finds each hold — the tracker's own rest
test applied to the body — and prints how much of it the sound was actually silent for.
That is the number that went 0.03 → 0.58 s at the top on the 2033 session.

The harness cannot see any of this: it feeds a raised cosine, which has no holds in it,
and a synthetic hold understates the problem because it turns sharply where a belly rounds
off. **Run it on real recordings after any change to the baseline, the AGC, or rest
detection — on every session it can read, not on one.** `recordings/CLAUDE.md` says which
those are and what each is good for.

**Every tool here describes whatever stretch it is given, and one recording is now two
sessions.** `breathe-20260907-1553` is 23 minutes of deliberate slow breathing followed
by 39 of the owner asleep, and run over the whole file it turns 2.5/min into 16.88,
0.57 amplitude into 0.13, and a 13 s inhale into 2.3 — none of which describes either
half. Use `--from`/`--to`, and read `recordings/CLAUDE.md` §3a before quoting a number
off that file.

`tools/analyze.mjs` describes a recording rather than re-running the tracker over it:
cycle timing, stroke depth, how much of the session was spent held still, and how often
the hysteresis would trip early. Use it to check a DSP change against real breathing. Its
`axis` line is recomputed from the session's `axis` events rather than read out of
`calibration`, because that field was filled from the last event — sampled while the phone
was being picked up — in anything exported before 0.20.0. See `recordings/CLAUDE.md` §6.

### Hearing a voice

`tools/audition.mjs` renders every voice — the real `src/audio.js` and `src/voices.js`,
unmodified — in headless Chromium's `OfflineAudioContext`, driven by a recording's
`level` and `rest` channels, and writes one WAV each plus a table: RMS through the
inhale, exhale and holds, and a zero-crossing brightness per direction. The stub in
`tools/stub/` makes no sound, so this is the only level check there is. It needs
Playwright, which the app must not; it is a desk tool and stays out of `verify.mjs`.

```bash
node tools/audition.mjs recordings/breathe-20260904-1907.json --from 200 --to 290 --m4a
node tools/audition.mjs --demo --voices shore,steps
```

### Language

`node tools/smoke.mjs` opens every screen in German at the end of its run, and checks that
every key the app asks for exists. It asserts nothing about the words themselves — the
failure it catches is a screen that cannot render, not a clumsy translation.

### Android

The app derives its own breath axis from the data rather than assuming one, and every
filter takes a measured `dt`, so neither Chrome's axis convention nor its sample rate
should matter. `requestSensor()` handles the missing `requestPermission` and
`tools/smoke.mjs --android` drives the whole app down that branch. Copy that could be
reached on either platform says "your browser", not "Safari"; the two notices that only
fire where `requestPermission` exists still name Safari, because there they are right.

**Nobody has run this on an Android phone.** Everything above is the code path being
correct, not the hardware being checked.

### Manual checks nothing here can do

Do these on a real phone over HTTPS before calling a change done:

1. Start → permission prompt appears → sound starts within a couple of breaths.
2. Deliberate slow breathing opens the sound up audibly within ~30 s.
3. Lock the screen and unlock: audio resumes, wake lock re-acquires.
4. Sit up mid-session: the signal line drops to "noisy", recovers within ~30 s.
5. Ringer switch on silent, no headphones: check whether sound survives. Record the result
   and the iOS version in the README's limitations section either way.
6. Airplane mode, then open the app from the Home Screen: it must start a session.
7. Push a new release, then open the installed copy: it should offer the update within a
   few seconds, and installing it should land on the new version stamp.

---

## 6a. Views and how you move between them

Seven screens. Two shells: `#app` (home and the live session) and three overlays that sit
on top of it, `#panel` (settings), `#log` (changes) and `#review` (session, list).

```mermaid
stateDiagram-v2
    [*] --> Home

    Home --> Breathing: Start
    Home --> List: Recordings
    Home --> Settings: Adjust
    Home --> Changes: version stamp

    Breathing --> Session: End
    Breathing --> Settings: Adjust

    Session --> Home: Back (opened by End)
    Session --> Home: Delete (opened by End)
    Session --> List: Back (opened from the list)
    Session --> List: Delete (opened from the list)
    List --> Home: Back
    List --> Session: tap a recording

    Changes --> Home: Back
    Settings --> List: Storage, Open
```

**There is one screen per session, and `from` is the only thing that differs.** It was
two — a summary End landed on, and a detail screen you reached from it by tapping Label —
showing the same recording twice. The split only existed to give the labelling step
somewhere to live. Labelling is gone, so they are one: `Review.showInfo(session, from)`,
where `from` decides the title, whether the date is shown, and where Back and Delete go.
Do not split them again to give a new feature somewhere to sit.

Two rules hold everywhere, and the previous layout broke both:

**Back is top-left, and it is the only way out.** There are no Done or Close buttons. The
bottom bar carries actions only — Begin, End, Export all and Import. Before this, Back was at the top
and Done at the bottom did the same job, on different screens.

**The session screen has no bottom bar at all**, and that is the point. Export and Delete
are two quiet full-width rows under the numbers, in `.rev-acts`. Export used to be the
primary action in a bar; a screen you open to look at a recording should not put its most
irreversible and its most incidental action under your thumb. If something ever needs to be
the primary action here, it has to justify the bar coming back.

**There is no labelling, and no trim.** A recording once carried `meta.trim =
{fromSec, toSec}` — where the usable part starts and stops, set with two buttons — which
replaced an earlier vocabulary of nine label chips and a free-text note. Both are gone.
The reason the trim existed was that the tracker could not tell for itself where a session
became worth reading, and it can: `tools/onset.mjs` derives the same stretch from
`Breath.settled` and confidence over 0.45, and comes out *better* than the hand-marked
interval did — on the 2055 recording the worst-case onset error falls from 0.92 s to
0.07 s, and the table and shaking recordings stop producing phantom breaths altogether.
`tools/replay.mjs` no longer reads a trim either; `--from`/`--to` are how you narrow it.

Stored recordings keep whatever `trim` and `labels` they already carry — `_pack` and
`_assemble` still round-trip both, and `Store._cleanTrim` normalises one on the way in — so
nothing anyone has recorded loses a field. They are simply never edited again, and
`Store` has no metadata-edit path any more: `setTrim`, `addLabel`, `removeLabel`,
`setLabels` and `_editMeta` are deleted. **Do not add a labelling mechanism back without a
measurement showing the tracker cannot find the same thing itself.**

**Import is the export contract read backwards, and it is the only way into the store
that is not `Recorder`.** `Store.importJson()` takes the text of a `breathe-session/1`
file or a `breathe-sessions/1` bundle and hands each session to `Store.put()` — the same
path a live recording takes, id included, so importing the same file twice overwrites
rather than duplicating. `Store.sessionsIn()` is what decides a parsed object is a
recording at all; a JSON file that merely parses must never be written to the store.
It exists so a session recorded on a phone can be opened on a desktop, where the tools
in `tools/` are. It does not weaken §9: the file is read with `FileReader` off the local
disk, nothing fetches and nothing is uploaded. **It also does not weaken the rule that
nothing but `Recorder` writes a sample channel** — `_write` still refuses a put that
would replace a non-empty motion channel with an empty one, so an import carrying no
motion cannot erase a recording that has some.

**One delete, and where it lands is the whole difference.** There were two — a Discard on
the summary for a session under 30 seconds, and a Delete on the detail screen — because
there were two screens. One screen wants one button: two taps, because it cannot be undone,
and it goes Home when End opened the screen and back to the list when the list did. Do not
add a second delete beside it, and do not bring back a separate Discard: `DISCARD_UNDER`
and the short-session special case are gone with it.

**The fine lane zooms by pinch**, not by a row of width buttons, and `+`/`-` do the same
from a keyboard. The readout row that used to sit under it — "At 3:20 / You 0.42 / Your
rate 3.1" — is gone: the lane has a time axis and a signal on it, and the row restated both.

**Two lanes, two stories.** The overview strip is the whole session — breath depth as an
envelope, the held stretches shaded, and the rate line, which it absorbed from the summary's
own canvas when the two screens merged. The rate is the one thing a waveform cannot show at
that zoom: a session that opens at six a minute and ends at two looks the same at either
end. The fine lane is the window you pinch into, and it carries the waveform and the heart
rate. Do not give the fine lane the rate line as well; two scales on one lane was tried on
paper and is a chart, not a picture of a breath.

**Every number under the graph describes the slice the fine lane is showing, and that
is the whole point of the screen.** It used to describe the session. A recording that
was slow deliberate breathing for 23 minutes and then something else for 39 —
`breathe-20260907-1553`, and see `recordings/CLAUDE.md` §3a — averaged the two into
11.76 breaths a minute, which is a rate that occurred at no moment of it. There is no
honest single average for a session with structure in it; there is only a way to ask
about one part at a time, and pinching is it. So the screen **opens on the whole
recording** rather than on a 90 s window, because the window now decides what the
numbers mean, and the caption is down to "pinch to zoom".

**The four parts of a breath are seconds per breath, not per stroke and not per
pause.** In, the hold at the top, out, the hold at the bottom — divided by the number
of cycles in the window, so they add up to one cycle and the ratio under them means
something. Dividing the holds by the *holds* gives the length of a pause when there
was one, which is a different and much larger number: asleep this owner holds at the
top of maybe one breath in four, and that arithmetic reported a 6.4 s breath in a
stretch whose cycles are 3.3 s long. `tools/smoke.mjs` asserts the four sum to
60/avg within 8%, because if they ever stop doing that the ratio has quietly become
four unrelated numbers with colons between them.

**The rate histogram is weighted by time, not by breath.** A stretch that spends four
minutes at 3 a minute and one at 18 was mostly at 3, and counting breaths says the
opposite — eighteen of them against twelve. The weighting is also what makes the mean
exact rather than merely fairer: `Σ(bpm·sec)/Σsec` is `60·breaths/seconds`, the number
you get by dividing one by the other. Its axis is the 2nd and 98th percentile of the
window rather than the slowest and fastest breath in it, the same lesson
`tools/onset.mjs` learned about its own thresholds: one mis-segmented cycle at 20 a
minute inside twenty minutes of breathing at two stretched the axis to 0.4–20.5 and
squeezed every real breath into the first eighth of the picture.

**`Review.segment()` is the tracker's own rule, run over the stored waveform.**
Peak/trough with a hysteresis that follows the stroke depth (`strokeAmp` seeded at
1.7, α = 0.25, `H = clamp(strokeAmp·0.30, 0.30, 0.80)`) — the same numbers as
`Breath.detectCycle`, so this cannot quietly become a second opinion. Two things
differ deliberately and both are load-bearing:

- **It reads `derived`, not the raw motion.** Both ways into this screen fetch
  without the motion channel, and 10 Hz is thirty-five samples across the fastest
  cycle the detector will take.
- **It is not the live period band.** The tracker emits a breath on *every* peak and
  gates only its *rate estimate* on 3–70 s, which is why a session recorded at 18 a
  minute carries breath events whose periods are under three seconds. Rejecting those
  here showed 213 breaths for a stretch that has 375 in it. The screen uses
  1.5–120 s: 40 a minute is still above anything a resting body does, so the bogus
  recording's 1.2 s "breaths" stay out. Measured on 1553 it finds 764 cycles where
  the app recorded 769 events, and matches two independently written counters window
  by window.

**The holds come from the recorded `rest` channel**, not from a second slope test, so
the seconds under the graph and the shading on it cannot disagree about where a
breath stopped. A recording made before that channel existed shows dashes and no
ratio, and says why — two zeros in a four-part ratio would read as a breath with no
pause in it rather than as a recording that cannot say. Note that the gate is the
app's opinion and not the body's: on 1553's waking stretch it gives a 4.7 s top hold
where the body's own slope test gives 2.67 s. That gap is worth understanding and is
not yet understood.

**The heart rate is drawn on the fine lane, on its own scale, with no gutter reserved for
it.** The lane's full width is the time axis and `bindLane`/`timeAtX` map a finger straight
onto it, so narrowing the plot to make room for a scale would put every pinch and drag a few
pixels out. The two bounds are written at the right edge over the plot instead. **The line
breaks wherever the estimator declined** — under `MIN_CONF`, or the body moving too much to
read through — and drawing it straight through such a gap is the one thing §4a2 says not to
do, because it makes the number look far steadier than it is.

**The home screen carries two controls, and they are the only two outside Adjust.** The
sound switch sits in the header where the status tag goes during a session, and the pace
slider sits under the setup lines. Both are hidden while breathing. Anything else that
wants to live on that screen has to earn it against §3's warning about the first screen
needing to survive a translation on a small phone.

**Recordings is a place, not a setting.** It is reachable from the home screen. Reaching it
used to mean opening Adjust first, which is why it was hard to find. The row under Storage
in Settings still opens it, since that is where the space it uses is reported.

`Review.back()` implements the Detail split: it returns to whichever screen opened the
detail, and leaving the Summary is what calls `onDone` and returns the app to Home.

Adjust stays reachable while breathing — it holds volume, sensitivity and the sound
controls. Recordings does not, because opening the browser over a running session is not
something to do by accident.

**Added to the Home Screen there is no way to reload, so `sw.js` provides one.**
`apple-mobile-web-app-capable` makes the app standalone, which is right for lying down with
your eyes shut and wrong for picking up a new version: no address bar, no pull-to-refresh,
and iOS goes on serving the copy it has, including in answer to `location.reload()`.

The service worker holds the whole app as one cache named for `VERSION`. A new worker
precaches the new set and then sits in `waiting` — `install` deliberately does **not**
call `skipWaiting()`, because swapping the code out from under a running session is worse
than being a version behind. `Updater.refresh()` asks for a new worker on open and on every
return to the foreground (an installed copy otherwise waits for the browser's own schedule,
which can be days), silently, and `tools/smoke.mjs` holds it; what it finds waits until End
mid-session like any other arrival. `Updater` in `src/main.js` notices, says so, and offers the
install; the install posts `skip-waiting`, and the resulting `controllerchange` reloads
once. Cache-first *inside a version* is what makes this safe: a fresh `index.html` can
never end up driving last week's modules, because both come from the same cache and that
cache is deleted whole on activate.

`controllerchange` fires in two situations and only one wants a reload. On a **first**
visit there is no controller: the worker installs, activates and claims the page a second
or two after it loads. Reloading there restarts the app under someone's finger — possibly
mid-session — and nothing is stale, so `Updater.handingOver` gates it and only the Install
button sets that flag. A version that arrives **during a session** sets `Updater.pending`
and says nothing until End: the Changes screen is out of reach while breathing anyway, and
a toast is the one thing on that screen that can pull attention back to the phone.

Do not make the fetch handler network-first "so it is always fresh" — that reintroduces
exactly the skew this design exists to prevent, and costs the offline start. Do not add a
`Cache-Control` meta tag: browsers ignore those for HTTP caching, so it would look like a
fix and do nothing. `updateViaCache:'none'` on the registration is load-bearing — without
it the HTTP cache can answer for `sw.js` itself, and the mechanism cannot see the update
it exists to find.

Where there is no service worker (an old browser, a private window, plain http) `Updater`
falls back to the old trick: `location.replace(location.pathname + '?r=' + Date.now())`, a
URL the phone has never seen and therefore cannot answer from cache. Keep that fallback.

**The version stamp is the release, and `RELEASES` is where it comes from.** There is no
build step, so the top entry of that array stamps the home screen and every recording's
`app.build`. Nothing else in the app changes shape between releases, so without it a fixed
version and a stale cache look identical on the phone — which is the whole reason it is
there. Add an entry in the same commit as the change it describes, and write the notes for
someone who has never read the code: what the sound or the screen does differently, never
how.

**Fold a run of entries together before it reaches a phone.** The reader is someone opening
Changes to find out what is different since the version they were running, and a list of
fifteen internal steps answers that worse than one entry does. When several releases have
gone out in a day with nobody having installed any of them, collapse them into a single
minor bump and rewrite the notes as one list. This is not rewriting history — the commits
are the history; `RELEASES` is a message to a person. The changes screen and the build line hide during a session, like Recordings.

## 7. Style

- Metric units everywhere, in code comments and UI.
- Comments explain *why a constant has that value*, not what the line does. The `τ = 12 s`
  baseline filter needs a reason; `ctx.createGain()` does not.
- UI copy: sentence case, active voice, second person, no exclamation marks. A control says
  what happens when it is used. Errors say what went wrong and what to do — see the notice
  strings in section 4 for the register.
- CSS: custom properties in `:root` for every colour and font stack. No new hex literals in
  rules. Watch selector specificity between `.bar` and `.panel .bar` — margins there have
  collided before.
- **The dim scrim is black, not `--abyss`.** Blending toward the page colour moves the
  text almost all the way to the background and leaves the background where it was — foam
  227 → 30 over a ground still at 8, so the words go grey. Black scales every channel by
  the same factor, which is what turning a screen down actually does: foam 227 → 41,
  ground 8 → 1, and the ratio comes out where it started.
- Respect `prefers-reduced-motion` (handled globally by `*{transition-duration:.01ms}`)
  and keep focus outlines. The dim scrim is the one deliberate exemption: that rule is
  there to stop things sliding, and snapping a brightness change to instant turns waking
  the screen into a flash — the opposite of what someone asking for less motion wants.
- **Never put the `transition` shorthand on a broad selector** (`body > …`, `*`, `:root`).
  It resets every transition property, so out-specifying a component's own rule silently
  deletes what that component declared for itself. Dimming did exactly this to the Adjust
  sheet and the notice. Adjust one from outside with `transition-duration` or
  `transition-property`; `tools/smoke.mjs` checks for the shorthand.
- No hex literal outside the `:root` block, and none in `src/` except the fallbacks in
  `palette()`, which must stay equal to the tokens they fall back to. All three are
  checked in `tools/smoke.mjs`.

---

## 8. Deployment

The app is a directory of static files with nothing to compile, so branch publishing is
the simplest correct option — **no Actions workflow deploys this app, and none should**
unless a build step appears. What GitHub Pages serves is what is committed.

`.github/workflows/test.yml` is not a deploy workflow. Its `test` job fails the build if a
`package.json`, a lockfile or a `node_modules` appears — the one constraint a CI job can
usefully hold that a human reviewer forgets — and then runs `node tools/verify.mjs`. On a
push its `live` job waits (up to ten minutes, Pages' CDN) until the served
`https://jannikarndt.github.io/breathe/sw.js` carries the committed `VERSION`; locally
`node tools/live.mjs` asks once and `node tools/live.mjs --wait` waits, ending on
`LIVE: <VERSION>` or `NOT LIVE: want …`. Actions are pinned to commit SHAs, workflows carry
`permissions`, `concurrency` and a timeout per job, and Node is 24; `tools/deploy-contract.test.mjs`
holds all of that. Dependabot bumps the pins weekly (majors ignored) and
`dependabot-merge.yml` merges its pull requests once `tools/verify.mjs` passes; no deploy is
started, because a push to `main` publishes by itself.

**The ship loop:** `node tools/verify.mjs` → commit and push `main` → `node tools/live.mjs --wait`
(in the background). A change is not done until that says `LIVE:`; after one cold start on
the phone the version stamp under Mehr/Changes should match.

1. Settings → Pages → Source: **Deploy from a branch** → pick the branch and the root
   folder. Everything the app needs is at the repository root.
2. `.nojekyll` at that root is already committed. Keep it: Jekyll ignores paths beginning
   with an underscore, and that is a trap waiting for the first `_something.js`.
3. Push; allow up to ~10 minutes for the first deploy.

Every path in the app is relative (`./sw.js`, `src/main.js`, `app.css`), so it works
whether it lands at `user.github.io` or at `user.github.io/breathe/`. Keep them relative:
a leading slash would put the service worker's scope at the domain root, where a project
page cannot register it.

HTTPS is mandatory, not cosmetic: `devicemotion`, `requestPermission()` and
`serviceWorker.register()` are all secure-context only (see the MDN links in §2 and §4).
`*.github.io` is HTTPS by default.

A deploy is only finished when `node tools/live.mjs` says `LIVE:` and, on the phone, the version stamp changes. Because the worker
serves cache-first, the first load after a push still shows the old version and then
offers the new one — that is the design, not a failed deploy.

> These GitHub Pages steps come from a local reference, not from GitHub's documentation
> re-fetched in this session. Verify against https://docs.github.com/pages before relying
> on exact menu labels or action versions.

**Embedded frames:** motion access is commonly blocked in cross-origin iframes, so the app
must be opened at its own origin. If someone reports "no sensor data", check this first —
the app already surfaces a notice after 5 s of silence.

---

## 9. Do not

- Add accounts, sync, or a network call to any origin but this one. Recording is now
  permitted and on by default — that ban was lifted deliberately — but "it never leaves
  the phone" is still the privacy story, and it is now the *only* one. Anything that would
  move a recording off the device breaks the claim the intro makes. `sw.js` is the only
  file that may call `fetch()`, and only for this app's own files.
- Let a storage failure touch a breathing session. `Store` degrades to unavailable and
  reports afterwards; it never interrupts, and it never blocks the audio path.
- Add a countdown, streaks, scores, or any gamification. The reward is the sound
  opening up. **The summary screen is where this will break first** — it reports
  measurements with units and nothing else. No grading, no congratulation, no arrow
  joining the first and last rate into a progress claim.
- Replace the peak/trough detector with FFT-based rate estimation without a plan for the
  latency: at 6 breaths/min a usable window is 60 s+, and the app needs a rate estimate
  within two breaths.
- Move `requestPermission()` or `new AudioContext()` out of the tap handler, or make the
  click handler `async` and put an `await` above them. The handler is deliberately
  synchronous: it starts both promises and hands them to `begin()`, which does the awaiting.
  If you find yourself adding `await` to that handler, you are re-introducing a shipped bug.
- Add a `catch` that returns a bare `'error'`. Carry the `err.name` through — the difference
  between `NotAllowedError` and anything else is the whole diagnosis.
- Tighten `H`, `τ`, or the AGC floor "to make it more responsive" without running the
  harness — those constants trade responsiveness against false cycles, and the harness is
  the only thing that measures the trade.
- Introduce claims about physiological effects into the interface.
- Call `skipWaiting()` in the worker's `install` handler, or make the fetch handler
  network-first. Both look like improvements and both break the guarantee that the page
  and the modules under it come from the same version. See §6a.
- Add a control to Adjust without a row in `SLIDERS` or `TOGGLES`. It will work, and it
  will silently not be saved.
- Reach into `src/main.js` from another module. Nothing imports it, which is the only
  reason `tools/` can load the tracker in Node.
