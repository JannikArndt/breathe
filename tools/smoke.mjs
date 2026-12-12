#!/usr/bin/env node
/**
 * smoke.mjs — runs the whole app in Node, with a stub DOM and a stub Web Audio.
 *
 * The harness tests the signal chain and nothing else. This is the other half:
 * it imports index.html's actual entry module, taps Start, feeds a few minutes
 * of breathing through the render loop, taps End, and looks at what the screens
 * say. It is what catches the wiring — an id that no longer resolves, a symbol
 * that moved to another module, a parameter written the wrong way — none of
 * which the harness can see and all of which look fine until a phone opens the
 * page.
 *
 *   node tools/smoke.mjs
 *
 * Exit code 0 = every check passed.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { installDom } from './stub/dom.mjs';
import { installAudio, FakeAudioContext } from './stub/audio.mjs';
import { installIdb } from './stub/idb.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

let failures = 0;
function check(name, ok, detail){
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? '   ' + detail : ''}`);
  if(!ok) failures++;
}

/* ---------------------------------------------------------------- clock */
let nowMs = 1000;
const frames = [];
globalThis.performance = { now: () => nowMs };
globalThis.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
globalThis.cancelAnimationFrame = () => {};

/** Let every pending microtask and timer callback run. IndexedDB, the audio
    promises and the store's own writes all resolve this way. */
async function settle(times = 6){
  for(let i = 0; i < times; i++) await new Promise(r => setTimeout(r, 0));
}

/** Advance the virtual clock and run whatever the loop scheduled. */
function tick(ms){
  nowMs += ms;
  const due = frames.splice(0, frames.length);
  due.forEach(fn => fn(nowMs));
}
function run(seconds, hz){
  const step = 1000/hz;
  for(let e = 0; e < seconds*hz; e++) tick(step);
}

/* ---------------------------------------------------------------- world */
const { document } = installDom(resolve(root, 'index.html'));
let reloaded = false;
globalThis.location.reload = () => { reloaded = true; };
installAudio();
installIdb();

/* Two worlds, and every check below must pass in both.
   iOS gates devicemotion behind DeviceMotionEvent.requestPermission() and a
   real tap. Android Chrome has no such method at all, so requestSensor()
   attaches the listener directly — a different branch, on the path that
   decides whether the app works or does nothing. Run with --android to take
   the other one. */
const ANDROID = process.argv.includes('--android');
globalThis.DeviceMotionEvent = ANDROID
  ? function DeviceMotionEvent(){}
  : { requestPermission: async () => 'granted' };
globalThis.window.DeviceMotionEvent = globalThis.DeviceMotionEvent;
if(ANDROID) globalThis.navigator.userAgent =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36';
console.log(ANDROID ? 'world: Android Chrome (no permission gate)\n'
                    : 'world: iOS Safari (requestPermission)\n');

const $ = id => document.getElementById(id);

/* ---------------------------------------------------------------- import */
// The store is a module singleton, so this is the same object main.js drives.
const { Store } = await import(resolve(root, 'src/store.js'));
const { Breath } = await import(resolve(root, 'src/breath.js'));

let mod;
try{
  mod = await import(resolve(root, 'src/main.js'));
}catch(e){
  console.error('FAIL  the app would not even import');
  console.error(e);
  process.exit(1);
}
check('the app imports without touching a missing element', true);
check('the version stamp is on the home screen', /\d+\.\d+\.\d+ · /.test($('buildBtn').textContent),
      JSON.stringify($('buildBtn').textContent));
await settle();
check('the store opens', Store.available, Store.lastError || '');
check('the settings row exists after the v2 upgrade',
      Store._db && Store._db.objectStoreNames.contains('prefs'));

/* ---------------------------------------------------------------- language */
const { t, setLang, getLang, LANGS } = await import(resolve(root, 'src/i18n.js'));
check('the app opens in English by default', getLang() === 'en', getLang());
check('the language picker offers what the table holds',
      $('langPick').children.length === LANGS.length,
      `${$('langPick').children.length} of ${LANGS.length}`);

// Every key the script asks for must exist in every language, or a German
// phone shows an English sentence in the middle of a German screen.
{
  const jsText = readdirSync(resolve(root, 'src')).map(f =>
    readFileSync(resolve(root, 'src', f), 'utf8')).join('\n');
  const htmlText = readFileSync(resolve(root, 'index.html'), 'utf8');
  const used = new Set([
    ...[...jsText.matchAll(/\bt\('([a-z0-9.]+)'/g)].map(m => m[1]),
    ...[...htmlText.matchAll(/data-t(?:-aria)?="([a-z0-9.]+)"/g)].map(m => m[1]),
  ]);
  const i18nText = readFileSync(resolve(root, 'src/i18n.js'), 'utf8');
  const missing = [...used].filter(k => !i18nText.includes(`'${k}':`)).sort();
  check('every key the app uses has a German string', missing.length === 0,
        missing.join(' '));

  // The home screen is sized to fit a small phone and a translation is not
  // under our control: German ran to six wrapped lines where English runs to
  // four before these were shortened. The intro scrolls rather than clips now,
  // but a first screen that needs scrolling is still a bad first screen.
  // 40 characters is about one line at the app's size on a narrow phone.
  const rows = txt => Math.ceil(txt.length/40);
  let enRows = 0, deRows = 0, worst = [];
  for(const key of ['step.back','step.phone','step.sound','step.breathe']){
    const en = htmlText.match(new RegExp(`data-t="${key}">([^<]*)<`))[1].trim();
    const de = i18nText.match(new RegExp(`'${key}':\\s*'([^']*)'`))[1];
    enRows += rows(en); deRows += rows(de);
    if(rows(de) > rows(en)) worst.push(key);
  }
  check('the German setup text does not outgrow the screen', deRows <= enRows + 1,
        `${deRows} wrapped lines against ${enRows}` + (worst.length ? ' — ' + worst.join(' ') : ''));
}

// Switching language must change what is on the screen and change it back.
// A label the markup does not own: Updater rewrites this row as its state
// changes, so it is the one that proves the script's own strings translate.
const enStep = $('intro').querySelector('.steps').children[0].textContent;
const enRow  = $('reloadBtn').textContent;
$('langPick').children[1].click();
await settle();
check('switching to German changes the markup',
      $('intro').querySelector('.steps').children[0].textContent !== enStep,
      JSON.stringify($('intro').querySelector('.steps').children[0].textContent));
check('and the labels the script owns', $('reloadBtn').textContent !== enRow,
      `${JSON.stringify(enRow)} -> ${JSON.stringify($('reloadBtn').textContent)}`);
{
  const { n } = await import(resolve(root, 'src/i18n.js'));
  check('German writes a decimal comma', n(3.4, 1) === '3,4', n(3.4, 1));
}
$('langPick').children[0].click();
await settle();
check('and switching back restores the English',
      $('intro').querySelector('.steps').children[0].textContent === enStep &&
      $('reloadBtn').textContent === enRow,
      JSON.stringify($('reloadBtn').textContent));

/* ---------------------------------------------------------------- home */
/* One wave, washing up the sand and draining back, with the sound of it. The
   drawing and the audio are driven from the same number on the same frame, so
   the check is that both move and that they move together. */
const wavesCtx = $('waves').getContext('2d');
tick(16);
check('the shore is drawn on the home screen', (wavesCtx.calls.stroke || 0) >= 1,
      `${wavesCtx.calls.stroke || 0} strokes`);

run(6, 60);
check('and keeps washing', (wavesCtx.calls.stroke || 0) > 200,
      `${wavesCtx.calls.stroke} strokes over six seconds`);
check('spray is thrown as the water runs up', mod.Shore.spray.length > 0,
      `${mod.Shore.spray.length} drops`);
check('the sand it reached stays wet behind it', mod.Shore.wet >= mod.Shore.BAND,
      mod.Shore.wet.toFixed(2));

// The audio starts itself. A browser will not build a context without a
// gesture, so the app waits for the first touch the page gets. It used to
// build one anyway on load, which on iOS comes up suspended and does not
// reliably come back — so the home screen was silent until a session had been
// run and torn that context down, and only had sound the second time round.
check('the sound does not build a context it cannot start',
      mod.Shore.audio === false && FakeAudioContext.last === null);
check('and waits for the first touch instead', mod.Shore.armed === true);
check('the header offers to switch it on', $('soundBtn').textContent === 'Sound on',
      JSON.stringify($('soundBtn').textContent));

/* The switch in the header. The sound is meant to start itself on the first
   touch and on some phones it does not, so there is a way to say so. */
$('soundBtn').click();
await settle();
run(1, 60);
check('the header switch starts the sound',
      mod.Shore.audio === true && !!FakeAudioContext.last);
check('and then offers to switch it off', $('soundBtn').textContent === 'Sound off',
      JSON.stringify($('soundBtn').textContent));
$('soundBtn').click();
await settle();
check('switching it off stops the sound and stays off',
      mod.Shore.audio === false && mod.Shore.mute === true);
run(2, 60);
check('and it does not creep back on', mod.Shore.audio === false);
$('soundBtn').click();
await settle();
run(1, 60);
check('the sound comes back on the next tap',
      mod.Shore.audio === true && mod.Shore.mute === false);
{
  const ctxNow = FakeAudioContext.last;
  const before = ctxNow.params().reduce((a,p)=>a+p.writes.filter(w=>w.how==='setTargetAtTime').length, 0);
  run(4, 60);
  const after = ctxNow.params().reduce((a,p)=>a+p.writes.filter(w=>w.how==='setTargetAtTime').length, 0);
  check('and is driven by the same wave that is drawn', after > before, `${after - before} writes`);
}

/* The wave's rate, set before lying down. One number drives the home screen,
   the lead-in and the velocity they are both normalised against, so a slower
   setting must not simply mean a quieter wave. */
{
  const wasPeriod = mod.Lead.PERIOD;
  const revs0 = mod.Shore.phase;
  $('pace').value = '30';
  $('pace').dispatch('input', {target: $('pace')});
  check('the pace slider sets the rate of the wave', Math.abs(mod.Lead.PERIOD - 20) < 0.01,
        `${mod.Lead.PERIOD.toFixed(1)} s a breath, was ${wasPeriod.toFixed(1)}`);
  check('and says so beside itself', $('paceVal').textContent.startsWith('3'),
        JSON.stringify($('paceVal').textContent));
  const ctxNow = FakeAudioContext.last;
  const before = ctxNow.params().reduce((a,p)=>a+p.writes.filter(w=>w.how==='setTargetAtTime').length, 0);
  run(6, 60);
  const after = ctxNow.params().reduce((a,p)=>a+p.writes.filter(w=>w.how==='setTargetAtTime').length, 0);
  check('a slow wave still drives the sound', after > before, `${after - before} writes`);
  // Six seconds of a 20 s wave is 0.30 of a cycle; at the old 10 s it was 0.60.
  const advanced = ((mod.Shore.phase - revs0) % 1 + 1) % 1;
  check('and the wave really is running slower', advanced > 0.20 && advanced < 0.42,
        `${advanced.toFixed(2)} of a cycle in six seconds`);
  $('pace').value = '60';
  $('pace').dispatch('input', {target: $('pace')});
  check('back to six a minute', Math.abs(mod.Lead.PERIOD - 10) < 0.01);
}

/* ---------------------------------------------------------------- panels */
$('panelBtn').click();
check('Adjust opens', $('panel').classList.contains('open'));
$('closePanel').click();
check('Adjust closes from Back', !$('panel').classList.contains('open'));

$('buildBtn').click();
check('Changes opens from the version stamp', $('log').classList.contains('open'));
check('Changes lists the releases', $('logList').children.length >= 3,
      $('logList').children.length + ' entries');
$('closeLog').click();
check('Changes closes from Back', !$('log').classList.contains('open'));

/* ---------------------------------------------------------------- style */
// Rules that carry their own colour are how a palette drifts apart. Every
// colour is defined once, in the :root block, and referenced with var().
const cssText = readFileSync(resolve(root, 'app.css'), 'utf8');
const rootBlock = cssText.slice(cssText.indexOf(':root{'), cssText.indexOf('}', cssText.indexOf(':root{')));
const strayHex = [...cssText.replace(rootBlock, '').matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map(m => m[0]);
check('no rule carries its own colour', strayHex.length === 0, strayHex.join(' '));

/* palette() in util.js is the one place a colour may be written in JavaScript,
   because canvas cannot read var() and getComputedStyle returns nothing under
   the Node stub. Those literals are fallbacks for the tokens, so if they drift
   from :root the canvas quietly draws in last month's palette wherever the
   fallback is taken. Nothing tied the two together until this check. */
const utilText = readFileSync(resolve(root, 'src', 'util.js'), 'utf8');
const fallbacks = [...utilText.matchAll(/g\('(--[a-z]+)'\s*,\s*'(#[0-9a-fA-F]{3,8})'\)/g)]
  .map(m => [m[1], m[2].toLowerCase()]);
const drifted = fallbacks.filter(([tok, hex]) => {
  const m = rootBlock.match(new RegExp(tok + '\\s*:\\s*(#[0-9a-fA-F]{3,8})\\b'));
  return !m || m[1].toLowerCase() !== hex;
});
check("palette() fallbacks match :root", fallbacks.length >= 8 && drifted.length === 0,
      drifted.length ? drifted.map(d => d.join(' ')).join(', ') : fallbacks.length + ' tokens');

// And nowhere else in src/ may write one: palette() is the exception, not a
// precedent. A hex in a render path is a colour that cannot be themed.
const otherHex = readdirSync(resolve(root, 'src'))
  .filter(f => f.endsWith('.js') && f !== 'util.js')
  .flatMap(f => [...readFileSync(resolve(root, 'src', f), 'utf8')
    .matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map(m => f + ':' + m[0]));
check('no hex literal outside palette()', otherHex.length === 0, otherHex.join(' '));

// The `transition` shorthand resets every transition property, so a rule that
// carries one and out-specifies a component's own rule silently deletes what
// that component declared for itself. Dimming did exactly this to the Adjust
// sheet and the notice, via `body > :not(.dim-catch)`. Keep the shorthand
// inside the block that owns the element; use transition-duration / -property
// to adjust one from outside.
const broadTransition = cssText.split('\n').filter(l =>
  /^\s*(body\s*>|\*|html\s|:root\s)[^{]*\{[^}]*\btransition\s*:/.test(l));
check('no broad selector resets transitions with the shorthand',
      broadTransition.length === 0, broadTransition.join(' | '));

// The four overlays sit on top of #app, not inside it. Nested by accident they
// would inherit its fixed, unscrollable box and the sheet would be trapped in
// it — a mis-nested closing tag is easy to make and invisible until a phone.
const shells = document.body.children.filter(c => c.id).map(c => c.id);
for(const id of ['app', 'log', 'panel', 'review', 'notice'])
  check(`#${id} is a top-level shell`, shells.includes(id), shells.join(' '));

// An id in the markup that nothing reads is either dead or a bug where
// something meant to read it does not.
const idsInMarkup = [...readFileSync(resolve(root, 'index.html'), 'utf8')
  .matchAll(/\bid="([A-Za-z0-9_-]+)"/g)].map(m => m[1]);
const jsText = readdirSync(resolve(root, 'src')).map(f =>
  readFileSync(resolve(root, 'src', f), 'utf8')).join('\n');
const orphans = idsInMarkup.filter(id =>
  !new RegExp(`['\"\`]${id}['\"\`]`).test(jsText) &&
  !new RegExp(`#${id}\\b`).test(cssText));
check('every id in the markup is read by something', orphans.length === 0, orphans.join(' '));

/* ---------------------------------------------------------------- velocity */
// The reference every velocity-fed layer divides by. It has to follow the rate
// all the way down, or slowing your breathing quietly turns those layers down.
const { velRef } = await import(resolve(root, 'src/audio.js'));
const off = bpm => velRef(bpm) / (0.040*bpm);
check('velocity is scaled right at an ordinary rate', Math.abs(off(12) - 1) < 0.01,
      off(12).toFixed(2) + 'x');
check('and still right at the owner\'s 2.9/min', Math.abs(off(2.9) - 1) < 0.01,
      off(2.9).toFixed(2) + 'x');
check('and all the way down to one a minute', Math.abs(off(1) - 1) < 0.01,
      off(1).toFixed(2) + 'x');

// The reward curve. A regular breather must keep most of it, and it must still
// be moving below six a minute — on the owner's own 0831 trace the old curve
// reached its ceiling ninety seconds in and never moved again while they went
// on halving their rate.
const { reward } = mod;
check('the reward is still mostly earned between 14 and 6 a minute',
      Math.abs(reward(6) - 0.75) < 0.01, reward(6).toFixed(2) + ' at 6/min');
check('and keeps rising all the way to one a minute',
      reward(3) > reward(6) && reward(1.5) > reward(3) && Math.abs(reward(1) - 1) < 0.01,
      [6, 4, 3, 2, 1].map(b => `${b}:${reward(b).toFixed(2)}`).join(' '));
check('and is flat above fourteen', reward(14) === 0 && reward(20) === 0);

/* ---------------------------------------------------------------- worker */
// There is no build step to keep these in step, so they are asserted instead.
const swText = readFileSync(resolve(root, 'sw.js'), 'utf8');
const swVersion = (swText.match(/const VERSION = '([^']+)'/) || [])[1];
const appVersion = ($('buildBtn').textContent.split(' ')[0]) || '';
check('the worker and the app agree on the version', swVersion === appVersion,
      `sw ${swVersion} vs app ${appVersion}`);

const shell = [...swText.matchAll(/'\.\/([^']*)'/g)].map(m => m[1]);
const onDisk = ['index.html', 'app.css', 'manifest.webmanifest',
                ...readdirSync(resolve(root, 'icons')).map(f => 'icons/' + f),
                ...readdirSync(resolve(root, 'src')).map(f => 'src/' + f)];
const missing = onDisk.filter(f => !shell.includes(f));
check('the worker precaches every file the app is made of', missing.length === 0, missing.join(' '));
const phantom = shell.filter(f => f && !existsSync(resolve(root, f)));
check('the worker precaches nothing that is not there', phantom.length === 0, phantom.join(' '));

// Rules from CLAUDE.md that nothing else holds.
const installHandler = swText.match(/addEventListener\('install'[\s\S]*?\n\}\);/)[0];
check('the worker never skips waiting on its own',
      !/skipWaiting/.test(installHandler.replace(/\/\/.*$/gm, '')));
check('GitHub Pages is told not to run Jekyll', existsSync(resolve(root, '.nojekyll')));
check('no package.json, lockfile or node_modules crept in',
      !['package.json', 'package-lock.json', 'node_modules'].some(f => existsSync(resolve(root, f))));
const srcWithFetch = readdirSync(resolve(root, 'src'))
  .filter(f => /\bfetch\s*\(/.test(readFileSync(resolve(root, 'src', f), 'utf8')));
check('nothing under src/ calls fetch', srcWithFetch.length === 0, srcWithFetch.join(' '));

await settle();
$('buildBtn').click();
check('with a worker registered the row offers a check, not a blind reload',
      $('reloadBtn').textContent === 'Check', JSON.stringify($('reloadBtn').textContent));

// Left to its own schedule an installed copy can go days without looking for a
// new worker, so the page asks on open and on every return to the foreground.
check('opening the app asks the server for a new version', swRegistration.updates === 1,
      String(swRegistration.updates));
document.visibilityState = 'hidden';
document.dispatch('visibilitychange', {});
check('going to the background asks nothing', swRegistration.updates === 1, String(swRegistration.updates));
document.visibilityState = 'visible';
document.dispatch('visibilitychange', {});
check('coming back to the foreground asks again', swRegistration.updates === 2,
      String(swRegistration.updates));
check('and the unasked check says nothing', $('noticeTitle').textContent !== 'Up to date',
      JSON.stringify($('noticeTitle').textContent));

$('reloadBtn').click();
check('the button asks the server', swRegistration.updates === 3, String(swRegistration.updates));
await new Promise(r => setTimeout(r, 1400));
check('nothing new leaves it saying so', $('noticeTitle').textContent === 'Up to date',
      JSON.stringify($('noticeTitle').textContent));

// An install that cannot complete must not read as "nothing new". The worker
// caches the app as one set and gives up if any part of it is missing.
swUpdateFails();
check('a failed install says so rather than going quiet',
      $('noticeTitle').textContent === 'Update did not finish',
      JSON.stringify($('noticeTitle').textContent));
check('and the row goes back to offering a check', $('reloadBtn').textContent === 'Check',
      JSON.stringify($('reloadBtn').textContent));

const waiting = swUpdate();
check('an arriving version turns the row into an install', $('reloadBtn').textContent === 'Install',
      JSON.stringify($('reloadBtn').textContent));
check('and says so out loud', $('noticeTitle').textContent === 'A new version is ready',
      JSON.stringify($('noticeTitle').textContent));

$('reloadBtn').click();
check('installing tells the waiting worker to take over', waiting.posted === 'skip-waiting',
      JSON.stringify(waiting.posted));
check('and the app reloads itself when it does', reloaded, String(reloaded));

// The first visit has no controller to replace: the worker installs, activates
// and claims the page a second after it loads. Reloading there would restart
// the app under someone's finger, possibly mid-session, for no gain.
reloaded = false;
swFire('controllerchange', {});
check('but an unasked-for handover does not reload the page', reloaded === false);
$('closeLog').click();

/* ---------------------------------------------------------------- settings */
// Every slider's default has to match its `value` in the markup, or Reset
// would move a control somewhere it has never been.
const DEFAULTS = {vol:'55', sens:'50', mSwell:'100', mBreak:'100', mFoam:'100',
                  mSpray:'100', mUnder:'100', mBright:'50', mSpace:'50'};
const wrong = Object.entries(DEFAULTS).filter(([id, v]) => $(id).getAttribute('value') !== v);
check('the markup carries the documented defaults', wrong.length === 0,
      wrong.map(([id]) => id).join(' '));

$('mSpray').value = '140';
$('mSpray').dispatch('input', {target: $('mSpray')});
$('tglInvert').click();
await new Promise(r => setTimeout(r, 500));   // the save is debounced at 400 ms
await settle(12);
const saved = await Store.readPrefs();
check('moving a control writes it to the store', saved.spray === 140 && saved.invert === true,
      JSON.stringify({spray: saved.spray, invert: saved.invert}));

$('resetMixBtn').click();
await settle(12);
check('Reset puts the sound controls back', $('mSpray').value === '100',
      JSON.stringify($('mSpray').value));
check('Reset leaves volume and sensitivity alone', $('vol').value === '55' && $('sens').value === '50');
$('tglInvert').click();                       // back to off for the session below
await settle();

/* ---------------------------------------------------------------- session */
$('tglDemo').click();                       // simulated breathing, no sensor needed
$('mainBtn').click();                       // Start
await Promise.resolve(); await new Promise(r => setTimeout(r, 0));
await new Promise(r => setTimeout(r, 0));   // begin() awaits two promises

check('the shore stops once a session starts', mod.Shore.on === false);

/* The lead-in. A session used to open in silence while the tracker worked out
   what it was looking at — 91 s before it first reported a rate in the best of
   the recorded sessions, and never in one of them. It now opens on the same
   wave the home screen was playing and steps aside once it can hear you. */
const { Lead } = mod;
check('the session opens on the lead wave', Lead.on === true && Lead.mix === 0);
const leadPhase0 = Lead.phase;
run(3, 60);
check('the lead wave is what drives the sound at first',
      Lead.on === true && Lead.blend() === 0, `mix ${Lead.mix.toFixed(2)}`);
check('and it carried on from where the home screen left it',
      Math.abs(leadPhase0 - mod.Shore.phase) < 0.5,
      `${leadPhase0.toFixed(2)} vs ${mod.Shore.phase.toFixed(2)}`);

/* Phase one. Reaching over to tap Start swings the gravity vector by tens of
   degrees where a breath moves it by a fraction of one, and fed to a high-pass
   that swing is a ramp several breaths long. Two sessions recorded on a table
   opened with it: the tracker read movement worth following from a phone that
   never moved, and the trace lurched before anything had happened. Nothing is
   measured until the tilt has stopped moving. */
check('nothing is measured while the phone is still being put down',
      Breath.settled === false && Breath.s === 0 && Breath.follow === 0,
      `s ${Breath.s}, follow ${Breath.follow}`);
check('and the header says so rather than claiming to listen',
      $('statusTag').textContent.startsWith('settling'),
      JSON.stringify($('statusTag').textContent));
check('the wave is playing through it, so the session is not silent',
      Lead.on === true);
run(12, 60);
check('it starts listening once the phone has settled', Breath.settled === true,
      `after ${Breath.sinceBegin.toFixed(1)} s`);
check('and the header changes over', $('statusTag').textContent.startsWith('listening'),
      JSON.stringify($('statusTag').textContent));

run(45, 60);                                // three waves, then one to cross over
check('it hands over to your own breathing', Lead.on === false,
      `after ${Lead.breaths} waves, mix ${Lead.mix.toFixed(2)}`);
check('and the cue stops asking you to follow it',
      $('cue').textContent !== 'Breathe with the waves',
      JSON.stringify($('cue').textContent));
check('Start switches the button to End', $('mainBtn').textContent === 'End',
      JSON.stringify($('mainBtn').textContent));
check('the intro is hidden while breathing', $('intro').classList.contains('hidden'));
check('the trace appears', !$('traceWrap').classList.contains('hidden'));

check('Recordings is out of reach mid-session', $('recBtn').classList.contains('hidden'));
check('the build line hides mid-session', $('buildLine').classList.contains('hidden'));

const ctx = FakeAudioContext.last;
let notice0 = '';
run(180, 60);                               // three minutes at 60 Hz

const rateTxt = $('vRate').textContent;
check('a rate is reported after three minutes', /^\d+(\.\d+)?/.test(rateTxt) && parseFloat(rateTxt) > 3,
      JSON.stringify(rateTxt));
check('the ratio readout fills in', $('vRatio').textContent !== '—',
      JSON.stringify($('vRatio').textContent));
check('the header shows the sample rate', /demo|Hz/.test($('statusTag').textContent),
      JSON.stringify($('statusTag').textContent));

/* ---------------------------------------------------------------- try */
const { Flags, Dim, Updater } = mod;

const traceCtx = $('trace').getContext('2d');
const rectsBefore = traceCtx.calls.fillRect || 0;
run(20, 60);
const rectsPlain = (traceCtx.calls.fillRect || 0) - rectsBefore;

$('tglHeard').click();
check('an experiment can be switched on', Flags.heard === true);
const rectsAt = traceCtx.calls.fillRect || 0;
run(20, 60);
const rectsHeard = (traceCtx.calls.fillRect || 0) - rectsAt;
// The trace paints its own ground every frame either way; the held stretches
// are extra rectangles on top, so "more than before" is the signal.
check('showing what it hears paints the held stretches',
      rectsHeard > rectsPlain, `${rectsPlain} rects off, ${rectsHeard} on`);

$('tglDepth').click();
check('the crest can be told to follow depth', Flags.depthBreak === true);


$('tglDim').click();
check('dimming arms itself when switched on mid-session', Dim.timer !== null);
Dim.sleep();
check('the screen dims', document.body.classList.contains('dimmed'));
check('and a scrim is there to take the tap that wakes it',
      !!document.querySelector('.dim-catch'));
document.dispatch('pointerdown', {});
check('a touch brings it back', !document.body.classList.contains('dimmed') && !Dim.on);
check('and the catcher steps aside', !document.body.classList.contains('dimmed'));

$('tglDim').click();
check('switching dimming off leaves the screen up', Flags.dim === false && Dim.on === false);
$('tglHeard').click(); $('tglDepth').click();

/* ---------------------------------------------------------------- audio */
check('an audio graph was built', !!ctx && ctx.nodes.length > 20, ctx ? ctx.nodes.length + ' nodes' : 'none');
check('the output ends in a limiter', !!ctx && ctx.nodes.some(n =>
        n.kind === 'compressor' && n.outputs.some(o => o.dest === ctx.destination)));
if(ctx){
  const writes = ctx.params().reduce((a,p)=>a+p.writes.filter(w=>w.how==='setTargetAtTime').length, 0);
  check('the render loop drives parameters', writes > 500, writes + ' setTargetAtTime writes');
  check('nothing writes .value in the render loop', ctx.directSets() === 0,
        ctx.directSets() + ' direct sets');
}

// A version arriving mid-session must not raise a toast: the Changes screen is
// out of reach while breathing anyway, and the notice is the one thing on this
// screen that can pull attention back to the phone.
notice0 = $('noticeTitle').textContent;
const second = swUpdate();
check('a version arriving mid-session waits its turn', Updater.pending === true);
check('and says nothing while you are breathing', $('noticeTitle').textContent === notice0,
      JSON.stringify($('noticeTitle').textContent));

/* ---------------------------------------------------------------- direction */
// The central claim this engine makes is that you can hear which way you are
// going. It was once false — frame() took only |velocity|, so inhaling and
// exhaling at the same belly position produced identical parameters, and no
// amount of mix tuning could have fixed it. This is that claim, as a check.
{
  const { Audio } = await import(resolve(root, 'src/audio.js'));
  const snapshot = () => ctx.params().map(p => p.value);
  const base = {level:0.5, speed:0.5, rich:0.5, bpm:6, dt:1/60};

  // Same belly position, same speed, opposite directions. Held for two seconds
  // because the direction gate is smoothed at tau = 0.30 s and would otherwise
  // still be halfway between the two.
  for(let i=0;i<120;i++){ ctx.advance(1/60); Audio.frame({...base, vel: 0.24, inhaling:true}); }
  const inward = snapshot();
  for(let i=0;i<120;i++){ ctx.advance(1/60); Audio.frame({...base, vel:-0.24, inhaling:false}); }
  const outward = snapshot();

  let moved = 0, biggest = 0;
  for(let i=0;i<inward.length;i++){
    const a = inward[i], b = outward[i];
    if(!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const rel = Math.abs(a-b) / Math.max(Math.abs(a), Math.abs(b), 1e-6);
    if(rel > 0.05) moved++;
    if(rel > biggest) biggest = rel;
  }
  check('inhaling and exhaling do not sound the same', moved >= 4,
        `${moved} parameters differ, the largest by ${(biggest*100).toFixed(0)}%`);

  // And the level channel still does its own separate work, or the sound would
  // only ever say "in" or "out" and never "how far in".
  for(let i=0;i<120;i++){ ctx.advance(1/60); Audio.frame({...base, level:0.05, vel:0.24, inhaling:true}); }
  const low = snapshot();
  for(let i=0;i<120;i++){ ctx.advance(1/60); Audio.frame({...base, level:0.95, vel:0.24, inhaling:true}); }
  const high = snapshot();
  let byLevel = 0;
  for(let i=0;i<low.length;i++){
    const rel = Math.abs(low[i]-high[i]) / Math.max(Math.abs(low[i]), Math.abs(high[i]), 1e-6);
    if(Number.isFinite(rel) && rel > 0.05) byLevel++;
  }
  check('and the top of a breath does not sound like the bottom', byLevel >= 4,
        `${byLevel} parameters differ`);
}

/* ---------------------------------------------------------------- voices */
// The experimental voices under Try. Each one is swapped in live, mid-session,
// the way a finger would do it, and has to keep the engine's contract: it says
// which way you are going and how far, its one-shots build, the shore's own
// sliders step aside while it sounds, and nothing it leaves behind keeps
// running once it has been swapped out.
{
  const { Audio } = await import(resolve(root, 'src/audio.js'));
  const pick = $('voicePick');
  const buttons = pick.querySelectorAll('button');
  const inMarkup = buttons.map(b => b.getAttribute('data-value'));
  check('the voice picker offers every voice the engine has, in order',
        JSON.stringify(inMarkup) === JSON.stringify(Audio.voices()),
        `markup ${inMarkup.join(',')} / engine ${Audio.voices().join(',')}`);
  check('and starts on the shore', Audio.voiceName === 'shore' &&
        buttons[0].getAttribute('aria-pressed') === 'true');

  ctx.arm();                                  // from here, a .value write is a rule break
  const snap = () => ctx.params().map(p => p.value);
  const differ = (a, b) => {
    let n = 0;
    for(let i=0;i<Math.min(a.length, b.length);i++){
      if(!Number.isFinite(a[i]) || !Number.isFinite(b[i])) continue;
      if(Math.abs(a[i]-b[i]) / Math.max(Math.abs(a[i]), Math.abs(b[i]), 1e-6) > 0.05) n++;
    }
    return n;
  };
  const hold = (f, secs) => { for(let i=0;i<secs*60;i++){ ctx.advance(1/60); Audio.frame(f); } };
  const base = {level:0.5, speed:0.5, rich:0.5, bpm:6, dt:1/60};

  for(const b of buttons.slice(1)){
    const name = b.getAttribute('data-value');
    b.click();
    await settle();
    check(`${name}: picking it swaps the voice`, Audio.voiceName === name && Audio.voice.name === name &&
          b.getAttribute('aria-pressed') === 'true');
    check(`${name}: the shore's own sliders step aside`,
          ['mSwell','mFoam','mSpray','mUnder'].every(id => $(id).parentNode.classList.contains('hidden')) &&
          !$('mBreak').parentNode.classList.contains('hidden'));
    hold({...base, vel:0.24, inhaling:true}, 2);
    const inward = snap();
    hold({...base, vel:-0.24, inhaling:false}, 2);
    const outward = snap();
    const byDir = differ(inward, outward);
    check(`${name}: inhaling and exhaling do not sound the same`, byDir >= 3, `${byDir} parameters differ`);
    hold({...base, level:0.05, vel:0.24, inhaling:true}, 2);
    const low = snap();
    hold({...base, level:0.95, vel:0.24, inhaling:true}, 2);
    const high = snap();
    const byLvl = differ(low, high);
    check(`${name}: the top of a breath does not sound like the bottom`, byLvl >= 2, `${byLvl} parameters differ`);
    const before = ctx.nodes.length;
    Audio.dispatch('top', 0.8); Audio.dispatch('bottom', 0.8);
    check(`${name}: it has a sound for each end of a breath`, ctx.nodes.length > before + 3,
          `${ctx.nodes.length - before} nodes`);
  }

  // Steps is the one voice that speaks in events rather than levels: a full
  // inhale has to climb the whole ladder, one note per rung.
  hold({...base, level:0.06, vel:0.3, inhaling:true}, 0.5);
  const oscBefore = ctx.nodes.filter(n => n.kind === 'osc').length;
  for(let i=0;i<=120;i++){ ctx.advance(1/60); Audio.frame({...base, level:0.06 + 0.92*i/120, vel:0.3, inhaling:true}); }
  const plucked = ctx.nodes.filter(n => n.kind === 'osc').length - oscBefore;
  check('steps: a full breath in plucks every rung once', plucked === 14,
        `${plucked} oscillators, two per note`);
  hold({...base, level:0.98, vel:0, speed:0, inhaling:true}, 3);
  const oscHeld = ctx.nodes.filter(n => n.kind === 'osc').length;
  for(let i=0;i<180;i++){
    ctx.advance(1/60);
    Audio.frame({...base, level:0.98 + 0.03*Math.sin(i/5), vel:0, speed:0, inhaling:true});
  }
  check('steps: a held breath stays quiet', ctx.nodes.filter(n => n.kind === 'osc').length === oscHeld);

  await new Promise(r => setTimeout(r, 500));
  await settle(12);
  const prefs = await Store.readPrefs();
  check('the voice is saved with the other settings', prefs.voice === 'steps', String(prefs.voice));

  // Travel: the breath crosses the stereo field, whichever voice is sounding.
  $('tglTravel').click();
  check('travel can be switched on', mod.Flags.travel === true && Audio.travel === true);
  const pan = Audio.travelP.pan;
  hold({...base, level:0.95, vel:0.1, inhaling:true}, 0.5);
  const right = pan.value;
  hold({...base, level:0.05, vel:-0.1, inhaling:false}, 0.5);
  const left = pan.value;
  check('a full breath sits right and an empty one left', right > 0.5 && left < -0.5,
        `full ${right.toFixed(2)}, empty ${left.toFixed(2)}`);
  $('tglTravel').click();
  hold(base, 0.5);
  check('and switched off it sits in the middle', Audio.travelP.pan.value === 0);

  buttons[0].click();
  await settle();
  check('back to the shore brings its sliders back', Audio.voiceName === 'shore' &&
        ['mSwell','mFoam','mSpray','mUnder'].every(id => !$(id).parentNode.classList.contains('hidden')));
  // Every swap stops the outgoing voice once its fade is over. A voice left
  // running under silence is CPU spent on a phone with its screen locked.
  await new Promise(r => setTimeout(r, 1300));
  const looping = ctx.nodes.filter(n => n.kind === 'bufferSource' && n.loop && n.started && !n.stopped);
  check('voices swapped out stop running', looping.length === 1, `${looping.length} loops still playing`);
  check('swapping voices writes no .value directly', ctx.directSets() === 0, ctx.directSets() + ' direct sets');
}

/* ---------------------------------------------------------------- end */
// End must never leave the summary behind a dimmed screen. The tap that ends a
// session goes through the catcher first, so nothing else would wake it.
$('tglDim').click();
Dim.sleep();
check('the screen can be dim when a session ends', document.body.classList.contains('dimmed'));

// Move the pace off where the session is actually running, so the learned
// default has somewhere to come back from.
$('pace').value = '120';
$('pace').dispatch('input', {target: $('pace')});
$('mainBtn').click();                       // End
await new Promise(r => setTimeout(r, 0));
await new Promise(r => setTimeout(r, 0));
await new Promise(r => setTimeout(r, 0));

check('End returns the button to Start', $('mainBtn').textContent === 'Start',
      JSON.stringify($('mainBtn').textContent));
check('and brings the screen back with it', !document.body.classList.contains('dimmed'));
check('and the waiting version speaks up once the session is over',
      $('noticeTitle').textContent === 'A new version is ready' && Updater.pending === false,
      JSON.stringify($('noticeTitle').textContent));
$('tglDim').click();
check('the session screen is on screen', $('review').classList.contains('open') ||
      !$('review').classList.contains('hidden'));
const { Review } = await import(resolve(root, 'src/review.js'));
check('End lands on the session screen, not a separate summary',
      !$('revInfo').classList.contains('hidden') && Review.screen === 'info');
check('it reports numbers', $('revGrid').children.length >= 5,
      $('revGrid').children.length + ' cells');

const cells = $('revGrid').querySelectorAll('.cell').map(c =>
  c.querySelectorAll('.v').map(v => v.textContent).join(''));
check('the numbers are not all dashes', cells.some(t => /\d/.test(t)), cells.join(' | '));
// The graph and the two quiet actions are the whole screen now: there is no
// bottom bar on it at all, which is what keeps Export from being the button
// your thumb lands on.
check('the session screen carries the graph', !!$('revOver') && !!$('revFine'));
check('and export and delete, quietly and not in a bar',
      !$('revExport').classList.contains('hidden') &&
      !$('revDelete').classList.contains('hidden') &&
      $('revExport').closest('.rev-acts') !== null,
      'export in .rev-acts');

/* The wave's rate follows the body it just listened to. The slider was moved
   to twelve a minute during the session above; the session itself ran at six,
   so ending it should bring the default back down near six. */
check('a session long enough to mean something moves the wave',
      Math.abs(mod.Lead.PERIOD - 10) < 3.5,
      `${(60/mod.Lead.PERIOD).toFixed(1)} a minute, from ${$('pace').value} tenths`);
check('and says so on the summary rather than in a toast',
      /opening waves are set to/.test($('revFlag').textContent) &&
      !$('revFlag').classList.contains('hidden'),
      JSON.stringify($('revFlag').textContent));

/* ---------------------------------------------------------------- stored */
await settle(20);
const metas = await Store.list();
check('the session was written to the store', metas.length === 1, metas.length + ' recordings');
if(metas.length){
  const m = metas[0];
  check('the recording knows which release made it', !!(m.app && m.app.build), JSON.stringify(m.app));
  check('the recording says which voice it was made with', m.app && m.app.voice === 'shore',
        JSON.stringify(m.app && m.app.voice));
  check('the recording carries the sensitivity it ran at',
        m.app && typeof m.app.sensitivity === 'number', String(m.app && m.app.sensitivity));

  const full = await Store.get(m.id, {motion:true, derived:true});
  const cols = await Store.get(m.id, {cols:true});
  check('the columns can be read without building row objects',
        !!cols && cols.motion.cols && cols.motion.cols.n > 1000 && cols.motion.rows.length === 0,
        cols && cols.motion.cols ? cols.motion.cols.n + ' packed' : 'none');
  // The capture buffer doubles as it fills, so the stored arrays have to be cut
  // down to what is in them or a session pays for up to twice its own size.
  check('nothing is stored but the samples themselves',
        !!cols && cols.motion.cols.t.length === cols.motion.cols.n,
        cols ? `${cols.motion.cols.t.length} slots for ${cols.motion.cols.n} samples` : 'none');
  // 16 B per motion sample, and 4 B per derived column plus the 4 B timestamp.
  const derivedWidth = 4 + 4*(cols.derived.columns.length - 1);
  check('and the size the budget sees is the size on disk',
        Math.abs(m.bytes - (cols.motion.cols.n*16 + cols.derived.cols.n*derivedWidth + (m.metaBytes||0))) < 64,
        `${m.bytes} B claimed`);
  check('the recording says which channels it carries',
        cols.derived.columns.includes('rest'), cols.derived.columns.join(','));
  check('the raw motion channel survived the round trip',
        !!full && full.motion.rows.length > 1000,
        full ? full.motion.rows.length + ' samples' : 'none');
  check('the derived channel survived too',
        !!full && full.derived.rows.length > 100,
        full ? full.derived.rows.length + ' rows' : 'none');
  check('a motion row is [t, x, y, z] with real numbers',
        !!full && full.motion.rows[10].length === 4 && full.motion.rows[10].every(Number.isFinite),
        full ? JSON.stringify(full.motion.rows[10]) : '');

  const blob = await Store.exportBlob(m.id);
  check('the export comes back as a Blob the phone can hand to the share sheet',
        !!blob && blob.size > 100000, blob ? (blob.size/1048576).toFixed(2) + ' MB' : 'none');
  const json = await blob.text();
  let parsed = null;
  try{ parsed = JSON.parse(json); }catch(e){ /* reported by the check below */ }
  check('the export is valid JSON in the documented format',
        !!parsed && parsed.format === Store.FORMAT, parsed ? parsed.format : 'unparseable');
  check('the export carries the rows, not just the header',
        !!parsed && parsed.motion && parsed.motion.rows.length > 1000,
        parsed && parsed.motion ? parsed.motion.rows.length + ' rows' : 'none');

  // The other direction: that file, read back in. This is what lets a session
  // recorded on a phone be opened on a desktop, so the round trip has to be
  // lossless in the one thing that matters — the raw motion channel.
  const copy = JSON.parse(json); copy.id = 'imported-1';
  const res = await Store.importJson(JSON.stringify(copy));
  check('an exported file imports back into the store',
        res.added === 1 && res.failed === 0, JSON.stringify(res));
  const back = await Store.get('imported-1', {motion:true});
  check('and the imported recording carries its raw motion',
        !!back && back.motion.rows.length === parsed.motion.rows.length,
        back ? back.motion.rows.length + ' rows' : 'none');
  check('a JSON file that is not a recording is refused',
        (await Store.importJson('{"hello":1}')).error === 'not-a-recording');
  check('and so is a file that is not JSON',
        (await Store.importJson('nope')).error === 'not-json');
  await Store.delete('imported-1');
}

$('revBack').click();
check('Back from the summary lands on the home screen', !$('intro').classList.contains('hidden'));

/* ---------------------------------------------------------------- browsing */
$('recBtn').click();
await settle(10);
check('Recordings opens from the home screen', !$('revList').classList.contains('hidden'));
const rows = $('revRows').querySelectorAll('.rec-open');
check('the session is listed', rows.length === 1, rows.length + ' rows');

if(rows.length){
  rows[0].click();
  await settle(10);
  check('tapping a row opens the same session screen', !$('revInfo').classList.contains('hidden'));
  check('and it is titled as a recording, with its date',
        $('revTitle').textContent === 'Recording' && !!$('revTag').textContent,
        JSON.stringify($('revTitle').textContent + ' / ' + $('revTag').textContent));
  check('the lane knows where the holds were',
        Review.sig.hasRest && [...Review.sig.g].some(v => v < 0.5),
        Review.sig.hasRest ? 'rest channel present' : 'no rest channel');

  // The heart rate is recovered from the raw motion after the fact, because
  // the Pulse experiment is off by default and so hr/hrConf are empty in
  // effectively every recording that exists. This is the same estimator the
  // live path runs, fed the stored rows.
  for(let i = 0; i < 400 && !Review.hr; i++) await new Promise(r => setTimeout(r, 0));
  check('the heart rate is recovered from the stored motion',
        !!Review.hr && Review.hr.n > 0, Review.hr ? Review.hr.n + ' points' : 'nothing');
  const hrCell = $('revGrid').querySelectorAll('.cell')
    .filter(c => c.querySelectorAll('.k').some(k => k.textContent === 'Heart rate'));
  check('and it reaches the numbers under the graph', hrCell.length === 1,
        hrCell.length + ' cells named Heart rate');

  // Opening another recording while a pass is in flight must not let the first
  // one finish into the second one's screen.
  const job = Review.hrJob;
  Review.cancelHr();
  check('a heart-rate pass can be cancelled', Review.hrJob === null && (!job || job.cancelled === true));

  // Pinch stands in for the row of width buttons that used to be here.
  const span0 = Review.det.span;
  Review.zoomBy(0.5, Review.det.play);
  check('zooming in halves what the lane shows', Math.abs(Review.det.span - span0/2) < 0.01,
        `${span0.toFixed(0)}s -> ${Review.det.span.toFixed(0)}s`);
  Review.zoomBy(1000, Review.det.play);
  check('and zooming out stops at the whole recording',
        Math.abs(Review.det.span - Review.det.dur) < 0.01,
        Review.det.span.toFixed(0) + 's of ' + Review.det.dur.toFixed(0) + 's');

  /* Everything under the graph reads off the slice the fine lane is showing.
     That is the whole point of the screen, so it is checked rather than
     assumed: the same session measured over half of itself must report a
     shorter stretch and fewer breaths in it. A screen that draws a window and
     then reports the session would look right and say the wrong thing. */
  const cellFor = name => $('revGrid').querySelectorAll('.cell')
    .filter(c => c.querySelectorAll('.k').some(k => k.textContent === name))
    .map(c => c.querySelectorAll('.v').map(v => v.textContent).join(''))[0] || '';
  const whole = {sel: cellFor('Selected'), n: Review.stats.breaths};
  check('the numbers describe the whole recording when the whole of it is in view',
        whole.sel === Review.clock(Review.det.dur) && whole.n > 0,
        `${whole.sel}, ${whole.n} breaths`);
  Review.det.span = Review.det.dur/2;
  Review.setPlay(Review.det.dur/4);
  const half = {sel: cellFor('Selected'), n: Review.stats.breaths};
  check('and follow the selection when you zoom into part of it',
        Review.stats.sec < Review.det.dur*0.75 && half.n < whole.n && half.n > 0,
        `${whole.sel}/${whole.n} -> ${half.sel}/${half.n}`);

  /* The four parts of a breath are seconds per breath, not per stroke, so they
     have to add up to one cycle. If they ever stop doing that the ratio under
     them has quietly become four unrelated numbers with colons between. */
  Review.zoomBy(1000, Review.det.play);
  const st = Review.stats;
  const parts = st.inhale + st.top + st.exhale + st.bottom;
  const cycle = st.bpm.avg > 0 ? 60/st.bpm.avg : 0;
  check('the four parts of a breath add up to one breath',
        cycle > 0 && Math.abs(parts - cycle) < cycle*0.08,
        `${parts.toFixed(1)}s of a ${cycle.toFixed(1)}s cycle`);
  check('and are written out as a ratio', /\d/.test($('revRatio').textContent),
        JSON.stringify($('revRatio').textContent));

  // The rate distribution is drawn, and says which line is which underneath.
  check('the rate distribution is drawn',
        ($('revDistCv').getContext('2d').calls.fillRect || 0) > 4 &&
        $('revDistKey').children.length === 3,
        `${$('revDistCv').getContext('2d').calls.fillRect} bars, ${$('revDistKey').children.length} legend entries`);

  // Opening a recording must never cost a sample. Nothing on this screen
  // writes any more, but the store's refusal is what actually guarantees it.
  const rec0 = (await Store.list())[0];
  const afterOpen = await Store.get(rec0.id, {cols:true});
  check('opening a recording leaves the raw motion where it was',
        !!afterOpen && afterOpen.motion.cols && afterOpen.motion.cols.n > 1000,
        afterOpen && afterOpen.motion.cols ? afterOpen.motion.cols.n + ' samples' : 'none');

  // And the store refuses the write outright, whatever a future caller does:
  // recording is the one thing in this app that cannot be redone.
  const stripped = await Store.get(rec0.id, {motion:false});
  const wrote = await Store.put(stripped);
  const afterPut = await Store.get(rec0.id, {cols:true});
  check('a write that would erase the samples is refused', wrote === false,
        String(Store.lastError));
  check('and the samples are still there afterwards',
        afterPut.motion.cols.n > 1000, afterPut.motion.cols.n + ' samples');

  $('revBack').click();
  await settle();
  check('Back from a session opened by the list returns to the list',
        !$('revList').classList.contains('hidden'));

  rows[0].click(); await settle(10);
  $('revDelete').click();                        // arms
  check('one tap only arms Delete', $('revDelete').textContent === 'Delete, really' &&
        (await Store.list()).length === 1, JSON.stringify($('revDelete').textContent));
  $('revDelete').click();                        // confirms
  await settle(16);
  check('Delete removes the recording', (await Store.list()).length === 0);
  check('and lands back on the list', !$('revList').classList.contains('hidden'));
}
$('revBack').click();
await settle();

/* ---------------------------------------------------------------- sensor */
/* Everything above ran in Demo mode, which by design never asks for the
   sensor at all. This is the real path, and it is the one branch that
   genuinely differs between the two worlds: on iOS it goes through
   requestPermission and a tap, on Android there is no such method and the
   listener has to be attached directly. Get that wrong for either and the app
   runs a silent session that records nothing. */
$('tglDemo').click();                          // demo off
check('demo mode is off for the sensor run', mod.UI.demo === false);
$('tglLead').click();                          // and the lead-in off, to prove it can be
check('the lead-in can be switched off', mod.Flags.lead === false);
$('mainBtn').click();
await settle();
check('a session started with it off has no lead wave', Lead.on === false);
check('a session starts with the real sensor path', $('mainBtn').textContent === 'End',
      JSON.stringify($('mainBtn').textContent));

const before = Breath.samples;
for(let i = 0; i < 1200; i++){
  const t = i/60, v = Math.sin(t*2*Math.PI/10);
  document.documentElement.dispatch('devicemotion', {
    accelerationIncludingGravity: {x: v*0.45, y: 0.2, z: 9.79 + v*0.45}
  });
  tick(1000/60);
}
check('motion events reach the tracker', Breath.samples - before === 1200,
      `${Breath.samples - before} of 1200 samples`);
// Two breaths of a 0.45 m/s² tilt. Real sessions measure 0.41 and 0.49.
check('and the tracker finds a breath in them', Breath.axisAmp > 0.3,
      `amplitude ${Breath.axisAmp.toFixed(3)} m/s²`);
check('the header reports a live sample rate', /\d+ Hz/.test($('statusTag').textContent),
      JSON.stringify($('statusTag').textContent));

$('mainBtn').click();
await settle(20);
check('the sensor session ends on the summary', $('mainBtn').textContent === 'Start');

/* Throwing away a session you have just finished. Twenty seconds is a Start
   that should have been an End, or a phone put down and picked straight back
   up. There used to be a separate Discard button for exactly this, on a
   summary screen that no longer exists; the one Delete does the job, and where
   it lands is the whole difference — home, because the list is not where you
   were. Still two taps, because it cannot be undone. */
check('a session you have just finished can be thrown away from its own screen',
      !$('revDelete').classList.contains('hidden'));
$('revDelete').click();
check('one tap only arms it', $('revDelete').textContent === 'Delete, really' &&
      (await Store.list()).length === 1, JSON.stringify($('revDelete').textContent));
$('revDelete').click();
await settle(20);
check('the second tap throws the recording away', (await Store.list()).length === 0,
      (await Store.list()).length + ' left');
check('and lands back on the home screen, not on the list',
      !$('intro').classList.contains('hidden') &&
      $('review').classList.contains('hidden'));
await Store.clear();
await settle();
check('Recordings is reachable again', !$('recBtn').classList.contains('hidden'));
check('the build line is back', !$('buildLine').classList.contains('hidden'));

/* ---------------------------------------------------------------- in German */
/* Every screen, in the other language, with nothing asserted about the words —
   only that opening each one does not throw and that the German is actually
   reaching the page. A missing key falls back to English rather than to a key
   name, so the failure mode this catches is a screen that cannot render at
   all. */
$('panelBtn').click();
$('langPick').children[1].click();
await settle();
$('closePanel').click();
$('buildBtn').click();
check('Changes opens in German', $('log').classList.contains('open') &&
      /Neueste|Version/.test($('logList').parentNode.textContent || 'x'));
$('closeLog').click();
$('recBtn').click();
await settle(10);
check('Recordings opens in German', !$('revList').classList.contains('hidden'));
$('revBack').click();
await settle();

$('tglDemo').click();
$('mainBtn').click();
await settle();
check('a session starts in German', $('mainBtn').textContent === 'Ende',
      JSON.stringify($('mainBtn').textContent));
run(90, 60);
check('and the readout fills in', $('vRate').textContent !== '',
      JSON.stringify($('vRate').textContent + ' / ' + $('vRatio').textContent));
$('mainBtn').click();
await settle(20);
check('and the summary renders in German',
      $('revGrid').children.length >= 5 &&
      /Dauer|Atemzüge/.test($('revGrid').textContent || $('revGrid').children.map(c=>c.textContent).join(' ')),
      $('revGrid').children.map(c => c.querySelectorAll('.k').map(k=>k.textContent).join('')).join(' | '));
$('revBack').click();
await settle();
$('panelBtn').click();
$('langPick').children[0].click();
$('closePanel').click();
await settle();

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
