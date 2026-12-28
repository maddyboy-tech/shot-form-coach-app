// app.js: reads the video, runs the body tracker, and shows the results.
import { PoseLandmarker, ObjectDetector } from './vendor/vision_bundle.js';
import { findShots, guessHand, analyseShot, judge, priorities, combine, madeVsMissed, steadiness, show } from './analysis.js';
import { trackBall, ROUND } from './ball.js';
import { bounceBar } from './bounce.js';
import { followPlayers, sameBody, ballInHands } from './players.js';

const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto' });
const small = document.createElement('canvas'); // a reduced copy of each frame, for the tracker

let tracker, ballFinder, clock = 0;        // clock: the tracker needs times that only ever go up
let clips = [], balls = [], shots = [], current = 0, playing = false, run = 0;
let players = [], chosen = null, sureOfPlayer = true; // everyone in the video, and who the results are for
let picked = null, zoomed = true;          // picked: the measurement being shown on the video

// ---------- Progress and errors ----------
// The ball makes one trip along the bar for the whole job. Each stage gets its own stretch of it.
const bar = bounceBar($('bar'));
let stretch = [0, 1];
function step(name, done, note = '') { $('stepName').textContent = name; bar.set(stretch[0] + (stretch[1] - stretch[0]) * done); $('stepNote').textContent = note; }
// Let the ball land at the end before the results replace it.
async function land() {
  step('Done', 1);
  for (let i = 0; i < 20 && !bar.landed(); i++) await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 200));
}
function fail(message) { $('error').textContent = message; $('error').hidden = false; $('working').hidden = true; $('drop').scrollIntoView({ block: 'center' }); }

// ---------- Loading the tracker ----------
// It starts when the page opens, so it is often ready before a video is chosen.
let loading = null;
const loadTracker = () => loading ||= fetchTracker().catch(e => { loading = null; throw e; });
async function fetchTracker() {
  const files = ['vendor/pose_landmarker_full.bin', 'vendor/ball_detector.bin'], total = 14000993, models = [];
  let got = 0;
  for (const file of files) {
    const res = await fetch(file), parts = [];
    if (!res.ok) throw new Error(file + ' ' + res.status);
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); got += value.length;
      step('Loading the body tracker', Math.min(got / total, 1) * 0.9, `${(got / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB. Only slow the first time.`);
  }
    models.push(new Uint8Array(await new Blob(parts).arrayBuffer()));
  }
  const engine = { wasmLoaderPath: new URL('vendor/vision_wasm_internal.js', location.href).href, wasmBinaryPath: new URL('vendor/vision_wasm_internal.wasm', location.href).href };
  ballFinder = await ObjectDetector.createFromOptions(engine,
    { baseOptions: { modelAssetBuffer: models[1], delegate: 'CPU' }, runningMode: 'IMAGE', scoreThreshold: 0.05, maxResults: 12, categoryAllowlist: ROUND });
  tracker = await PoseLandmarker.createFromOptions(
    engine,
    { baseOptions: { modelAssetBuffer: models[0], delegate: 'CPU' }, runningMode: 'VIDEO', numPoses: 1 });
}

// ---------- Reading the video ----------
const once = (name, ms) => new Promise((ok, no) => {
  const timer = setTimeout(() => no(new Error('timeout ' + name)), ms);
  video.addEventListener(name, () => { clearTimeout(timer); ok(); }, { once: true });
  video.addEventListener('error', () => { clearTimeout(timer); no(new Error('decode')); }, { once: true });
});
async function goTo(t) {
  if (Math.abs(video.currentTime - t) < 0.001 && video.readyState >= 2) return;
  const ready = once('seeked', 8000);
  video.currentTime = t;
  await ready;
}
async function open(file) {
  if (video.src) URL.revokeObjectURL(video.src);
  const ready = once('loadeddata', 15000);
  video.src = URL.createObjectURL(file);
  await ready;
  if (!Number.isFinite(video.duration)) { // some recordings do not store their length
    const known = once('seeked', 8000); video.currentTime = 1e7; await known;
  }
  const k = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
  small.width = Math.round(video.videoWidth * k); small.height = Math.round(video.videoHeight * k);
}

// Look at the video from one time to another, `fps` pictures a second. Gives everyone it sees.
async function track(from, to, fps, id, onStep) {
  const frames = [], g = small.getContext('2d', { willReadFrequently: true });
  // Aim at the middle of each frame. Aiming at the edge can give the same frame twice.
  for (let t = (Math.floor(from * fps) + 0.5) / fps; t <= to; t += 1 / fps) {
    if (id !== run) throw new Error('cancelled');
    await goTo(t);
    g.drawImage(video, 0, 0, small.width, small.height);
    clock += 1000 / fps;
    const found = tracker.detectForVideo(small, clock).landmarks;
    // Points come as 0 to 1 of the picture, so turn them back into pixels.
    frames.push({ t, people: found.map(body => body.map(q => ({ x: q.x * small.width, y: q.y * small.height, v: q.visibility }))) });
    onStep((t - from) / (to - from || 1));
    await new Promise(r => setTimeout(r)); // let the page breathe
  }
  return frames;
}

// Cut a square out of the video at time t and look for round things in it.
// Positions go in and come out in the same pixels as the body points.
const square = Object.assign(document.createElement('canvas'), { width: 320, height: 320 });
async function look(t, x, y, size) {
  await goTo(t);
  const g = square.getContext('2d', { willReadFrequently: true }), k = video.videoWidth / small.width, z = size / 320;
  const left = x - size / 2, top = y - size / 2;
  g.fillStyle = '#777'; g.fillRect(0, 0, 320, 320);
  g.drawImage(video, left * k, top * k, size * k, size * k, 0, 0, 320, 320);
  const found = ballFinder.detect(square).detections;
  await new Promise(r => setTimeout(r)); // let the page breathe
  return found.map(({ boundingBox: b, categories }) => ({ x: left + (b.originX + b.width / 2) * z, y: top + (b.originY + b.height / 2) * z, w: b.width * z, h: b.height * z, score: categories[0].score }));
}

const videoEnd = () => Math.min(video.duration, 60) - 0.02;
// The same as look, but it stops if the person pressed Cancel or chose something else.
const careful = id => (...where) => { if (id !== run) throw new Error('cancelled'); return look(...where); };

// Pass 2: a careful look at each of one player's shots, 30 pictures a second.
// Returns false, and changes nothing, if the shots cannot be measured.
async function measurePlayer(player, id) {
  const { times, hand } = player, newClips = [], newBalls = [];
  await tracker.setOptions({ numPoses: players.length > 1 ? 4 : 1 });
  for (let i = 0; i < times.length; i++) {
    const a = Math.max(0, times[i] - 1.7), b = Math.min(videoEnd(), times[i] + 1.2);
    const name = `shot ${i + 1} of ${times.length}`;
    const looks = await track(a, b, 30, id, d => step(`Measuring ${name}`, (i + d * 0.6) / times.length));
    const frames = looks.map(({ t, people }) => ({ t, p: sameBody(people, player.frames, t) })).filter(f => f.p);
    if (!frames.length) continue;
    const t = findShots(frames, hand)[0] ?? times[i];
    newBalls.push(await trackBall(frames, t, careful(id), d => step(`Following the ball in ${name}`, (i + 0.6 + d * 0.4) / times.length)));
    newClips.push(frames);
  }
  if (!newClips.some((frames, i) => analyseShot(frames, hand, newBalls[i])?.values)) return false;
  clips = newClips; balls = newBalls; chosen = player; $('hand').value = hand;
  work(); drawPlayers();
  return true;
}

// ---------- Choosing a different player ----------
// A small picture of each player, taken at their shot if they have one.
async function takePictures() {
  for (const p of players) {
    const t = p.times[0] ?? p.frames[p.frames.length >> 1].t, f = p.frames.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a);
    const xs = f.p.map(q => q.x), ys = f.p.map(q => q.y), k = video.videoWidth / small.width;
    const size = 1.15 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    p.picture = Object.assign(document.createElement('canvas'), { width: 180, height: 180 });
    await goTo(f.t);
    p.picture.getContext('2d').drawImage(video, ((Math.max(...xs) + Math.min(...xs)) / 2 - size / 2) * k, ((Math.max(...ys) + Math.min(...ys)) / 2 - size / 2) * k, size * k, size * k, 0, 0, 180, 180);
  }
}

function drawPlayers(note) {
  $('players').hidden = players.length < 2;
  $('playerNote').textContent = note || (sureOfPlayer ? 'These results are for the marked player. If that is the wrong one, tap the shooter.'
    : 'The ball was hard to see, so this is a guess. If the marked player is not the shooter, tap the right one.');
  $('playerList').replaceChildren(...players.map((p, i) => {
    const b = el('button', '', 'player');
    b.append(p.picture, el('span', p.times.length ? `Player ${i + 1}` : 'No shot seen'));
    b.setAttribute('aria-pressed', p === chosen); b.disabled = !p.times.length;
    b.onclick = () => { if (p !== chosen) changePlayer(p); };
    return b;
  }));
}

async function changePlayer(player) {
  const id = ++run;
  playing = false; $('results').hidden = true; $('working').hidden = false; stretch = [0, 1]; bar.set(0); step('Measuring this player', 0);
  while (painting) await new Promise(r => setTimeout(r, 20)); // two things must not move the video at once
  let note = '';
  try {
    if (await measurePlayer(player, id)) sureOfPlayer = true;
    else note = 'That player\'s shot could not be measured, so these are still the results for the marked player.';
  } catch (e) {
    if (id !== run) return;
    console.error(e); note = 'Something went wrong with that player, so these are still the results for the marked player.';
  }
  if (id !== run) return;
  if (!note) await land();
  if (id !== run) return;
  drawPlayers(note); $('working').hidden = true; $('results').hidden = false; scrollTo(0, 0);
  if (note) paint(shots[current].moments.release);
}

async function start(file) {
  const id = ++run;
  shots = []; players = []; chosen = null;
  playing = false; $('error').hidden = true; $('results').hidden = true; $('working').hidden = false; document.body.classList.remove('done');
  stretch = [0, tracker ? 0 : 0.15]; bar.set(0);
  if (tracker) step('Opening your video', 0); else step('Loading the body tracker', 0); $('working').scrollIntoView({ block: 'center' });
  try {
    try { await open(file); } catch { return id === run && fail('This browser cannot open that video. Try an MP4 file, or open this page in Safari if it came from an iPhone.'); }
    await loadTracker();
    if (id !== run) return;
    stretch = [stretch[1], 0.55];
    // Pass 1: a quick look, 10 pictures a second, to find the players and their shots.
    await tracker.setOptions({ numPoses: 4 });
    const looks = await track(0, videoEnd(), 10, id, d => step('Finding the players', d));
    players = followPlayers(looks).map(frames => { const hand = guessHand(frames); return { frames, hand, times: findShots(frames, hand).slice(0, 10) }; });
    if (!players.length) return fail('No person was found in this video. Film your whole body, with good light and the phone standing still.');
    const shooters = players.filter(p => p.times.length);
    if (!shooters.length) return fail('No shot was found. Keep your hands in the picture above your head, and leave a second before and after the shot.');
    stretch = [0.55, 0.65];
    // With several possible shooters, the one with the ball in their hands wins.
    if (shooters.length > 1) for (const [i, p] of shooters.entries()) {
      step('Finding who has the ball', i / shooters.length);
      for (const t of p.times.slice(0, 3)) p.ball = Math.max(p.ball || 0, await ballInHands(p.frames, t, careful(id)));
    }
    const player = shooters.reduce((a, b) => (b.ball || 0) > (a.ball || 0) ? b : a);
    // Sure means the ball was seen, and seen much better with this player than with anyone else.
    sureOfPlayer = shooters.every(p => p === player || player.ball > 0.04 && player.ball > 2 * p.ball);
    await takePictures();
    stretch = [shooters.length > 1 ? 0.65 : 0.55, 1];
    if (!await measurePlayer(player, id)) return fail('The shot was too blurry, in slow motion, or partly out of the picture. Try again at normal speed, with more light and your whole body in view.');
    await land();
    if (id !== run) return;
    $('working').hidden = true; $('results').hidden = false; document.body.classList.add('done');
    scrollTo(0, 0);
  } catch (e) {
    if (id !== run) return;
    console.error(e);
    fail('Something went wrong while reading the video. Reload the page and try again, or try a shorter clip.');
  }
}

// ---------- Results ----------
function work() {
  const hand = $('hand').value;
  shots = clips.map((frames, i) => ({ frames, ...analyseShot(frames, hand, balls[i]) })).filter(s => s.values);
  $('caption').textContent = '';
  if (!shots.length) { $('score').hidden = true; $('found').textContent = 'No shot found with this hand'; $('first').replaceChildren(); $('tips').replaceChildren(); $('checks').replaceChildren(); $('compare').replaceChildren(); $('shotList').replaceChildren(); return; }
  drawAdvice(); pickShot(0);
}

function pickShot(i) {
  current = i; picked = null; $('caption').textContent = ''; playing = false; $('play').textContent = 'Play slowly';
  const s = shots[i], f = s.frames;
  $('scrub').min = f[0].t; $('scrub').max = f[f.length - 1].t;
  const names = [['dip', 'Dip'], ['set', 'Set point'], ['release', 'Release'], ['finish', 'Follow-through']];
  $('moments').replaceChildren(...names.filter(([k]) => s.moments[k] != null).map(([k, label]) => {
    const b = el('button', label); b.dataset.t = s.moments[k];
    b.onclick = () => { stopAt(s.moments[k]); }; return b;
  }));
  drawShotList(); paint(s.moments.release);
}

// Stop playing and go to one moment, with nothing picked out on the body.
function stopAt(t) { playing = false; picked = null; $('play').textContent = 'Play slowly'; $('caption').textContent = ''; paint(t); }

// The target in words. A check with no "too high" tip has no upper limit, and the other way round.
const target = c => !c.high ? show(c, c.good[0]) + ' or more' : !c.low ? 'up to ' + show(c, c.good[1]) : `${show(c, c.good[0])} to ${show(c, c.good[1])}`;

// Jump to the moment a measurement was taken and pick out that part of the body.
function showCheck(c) {
  const s = shots[current], mine = s.values[c.id];
  stopAt(s.moments[c.moment] ?? s.moments.release);
  picked = c.id;
  $('caption').textContent = `${c.name}: ${Number.isFinite(mine) ? show(c, mine) : 'not measured in this shot'}. Target: ${target(c)}.`;
  $('view').scrollIntoView({ block: 'center' });
}

// The form score out of 10. Every check in range earns 10 points. Outside it, a check loses
// 2.5 points for each step it is off, down to 0 at 4 steps. The score is the average, where the
// checks that matter more count for more. Checks that could not be measured are left out.
function formScore(results) {
  if (results.length < 4) return null;
  const total = results.reduce((n, r) => n + r.weight, 0);
  const points = results.reduce((n, r) => n + r.weight * (10 - 2.5 * Math.min(r.off, 4)), 0) / total;
  return results.every(r => !r.off) ? 10 : Math.floor(points * 10 + 1e-6) / 10; // only a perfect set shows 10
}

function drawScore() {
  const results = judge(shots[current].values), score = formScore(results), words = el('div');
  words.append(el('b', shots.length > 1 ? `Shot ${current + 1} score` : 'Form score'),
    el('span', score == null ? 'Too few checks to score' : `from ${results.length} checks`));
  $('score').replaceChildren(words);
  if (score != null) { const n = el('strong', score === 10 ? '10' : score.toFixed(1)); n.append(el('small', ' / 10')); $('score').append(n); }
  $('score').hidden = false;
}

function drawShotList() {
  drawScore();
  $('found').textContent = shots.length === 1 ? 'Found 1 shot' : `Found ${shots.length} shots`;
  const seen = { side: 'Filmed from the side. Elbow flare, shoulder tilt and foot width need a front view.', front: 'Filmed from the front. Knee bend, elbow bend, arm height and back lean need a side view.', angled: 'Filmed at an angle, so fewer things can be measured well. A straight side or front view gives you more.' };
  const where = shots[current].view === 'front' && shots[current].behind ? seen.front.replace('from the front', 'from behind') : seen[shots[current].view];
  $('viewNote').textContent = where + (shots[current].armHidden ? ' Your shooting arm was hidden or out of the picture for part of this shot, so the arm checks are left out.' : '') + ballNote(shots[current]);
  $('shotList').replaceChildren(...(shots.length < 2 ? [] : shots.map((s, i) => {
    const row = el('div', '', 'row'), pick = el('button', `Shot ${i + 1}`);
    pick.setAttribute('aria-pressed', i === current); pick.onclick = () => pickShot(i); row.append(pick);
    for (const [label, val] of [['Made', true], ['Missed', false]]) {
      const b = el('button', label); b.setAttribute('aria-pressed', s.made === val); b.setAttribute('aria-label', `Shot ${i + 1} ${label}`);
      b.onclick = () => { s.made = s.made === val ? undefined : val; drawShotList(); drawCompare(); }; row.append(b);
    }
    return row;
  })));
}

function ballNote(s) {
  if (s.slowMotion) return ' The ball falls too slowly for normal speed, so this looks like slow motion and the timing checks are left out.';
  if (s.flight) return s.view === 'side' ? ' The release is the moment the ball left your hand.' : ' The release is the moment the ball left your hand. Its launch angle needs a side view.';
  if (s.ball.length) return ' The ball was seen in your hands but not long enough in the air, so there is no launch angle. Leave more room above you.';
  return ' The ball could not be followed in this shot, so the release is judged from your arm.';
}

// The red box slides between pages (swipe, arrows or dots). The box under it shows the tips for the page in view.
function drawPages(pages) {
  const track = el('div', '', 'pages'), many = pages.length > 1;
  track.append(...pages.map(p => {
    const page = el('div', '', 'stack');
    page.append(el('b', p.head || 'Your result'), el('h2', p.title), el('p', p.text));
    if (p.check) { const look = el('button', 'See it in the video'); look.onclick = () => showCheck(p.check); page.append(look); }
    return page;
  }));
  const tips = pages.filter(p => p.cue).map(p => {
    const list = el('dl');
    list.append(el('dt', 'Think'), el('dd', p.cue), el('dt', 'Drill'), el('dd', p.drill));
    return list;
  });
  const stack = el('div', '', 'swap'); stack.append(...tips);
  const back = el('button', '‹'), next = el('button', '›'), count = el('span', '', 'small'), nav = el('div', '', 'turn');
  const dots = pages.map((p, i) => { const d = el('button', '', 'dot'); d.setAttribute('aria-label', `${i + 1}: ${p.title}`); d.onclick = () => go(i); return d; });
  let now = -1;
  const mark = i => {
    if (i === now) return;
    now = i; count.textContent = `${i + 1} of ${pages.length}`; back.disabled = !i; next.disabled = i === pages.length - 1;
    dots.forEach((d, n) => d.setAttribute('aria-current', n === i));
    [...track.children].forEach((p, n) => { p.inert = n !== i; });
    tips.forEach((t, n) => { t.style.visibility = n === i ? '' : 'hidden'; });
  };
  const step = () => many ? track.children[1].offsetLeft - track.children[0].offsetLeft : 1;
  const go = i => track.scrollTo({ left: i * step(), behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
  track.onscroll = () => mark(Math.max(0, Math.min(pages.length - 1, Math.round(track.scrollLeft / step()))));
  back.setAttribute('aria-label', 'Previous fix'); next.setAttribute('aria-label', 'Next fix'); count.setAttribute('aria-live', 'polite');
  back.onclick = () => go(now - 1); next.onclick = () => go(now + 1);
  nav.append(back, ...dots, next, count); mark(0);
  $('first').replaceChildren(track, ...(many ? [nav] : []));
  $('tips').replaceChildren(...(tips.length ? [el('h3', 'How to fix it'), stack] : []));
}

function drawAdvice() {
  const { values, spread } = combine(shots), results = judge(values), todo = priorities(results);
  // One page for each thing to fix, biggest problem first. When nothing is off there is a single page.
  const pages = todo.map((r, i) => ({ head: i ? 'Fix this next' : 'Fix this first', title: r.tip.title, text: `${r.name}: ${show(r, r.value)}. ${r.tip.why}`, cue: r.tip.cue, drill: r.tip.drill, check: r }));
  if (todo.length) {
    // The pages above are all there is to say.
  } else if (results.length < 4) {
    pages.push({ title: 'Not enough in view to judge', text: `Only ${results.length} of the checks could be measured, so this is not a clean bill of health. Film again with your feet, and your hands at full reach, inside the picture.` });
  } else if (steadiness(shots).some(c => c.jumpy)) {
    const c = steadiness(shots)[0];
    pages.push({ title: 'Make every shot the same', text: `Your typical shot is in range, but it changes from one to the next. The biggest change is in ${c.name.toLowerCase()}, which varies by ${show(c, c.spread)}.`, cue: 'Same start, same finish, every time.', drill: '3 sets of 5 close shots. Only count a set if all five felt the same.' });
  } else {
    pages.push({ title: 'Nothing stands out to fix', text: `All ${results.length} things measured are in range. Film from another side to check the rest, or upload several shots to see how steady you are.` });
  }
  drawPages(pages);
  const row = r => {
    const row = el('div', '', 'check ' + r.status), bar = el('div', '', 'bar'), zone = el('i'), mark = el('u'), look = el('button', 'See it');
    const [a, b] = r.scale, at = x => Math.max(0, Math.min(100, (x - a) / (b - a) * 100));
    zone.style.left = at(r.good[0]) + '%'; zone.style.width = at(r.good[1]) - at(r.good[0]) + '%'; mark.style.left = at(r.value) + '%';
    bar.append(zone, mark);
    look.setAttribute('aria-label', `See ${r.name.toLowerCase()} in the video`); look.onclick = () => showCheck(r);
    const state = { good: '', close: 'Close. ', fix: 'Needs work. ' }[r.status];
    const cue = r.cueOnly ? ' This range is coaching advice, not from a study.' : '';
    const way = r.id === 'lean' && r.off ? ` You lean ${shots[0].leaning}.` : '';
    const vary = spread[r.id] != null ? ` Varies by ${show(r, spread[r.id])} between your shots.` : '';
    row.append(el('b', r.name), bar, el('span', show(r, r.value), 'num'),
      el('span', `Target: ${target(r)}. ` + state + (r.tip ? `${r.tip.why} Try: ${r.tip.cue}` : r.ok) + way + vary + cue, 'small'), look);
    return row;
  };
  // The biggest problem comes first. What is already in range goes in a shorter list below.
  const good = results.filter(r => !r.off), list = [];
  if (todo.length) list.push(el('h3', `Work on these (${todo.length})`, 'group'), ...todo.map(row));
  if (good.length) { const ok = el('div', '', 'ok'); ok.append(...good.map(row)); list.push(el('h3', `Already in range (${good.length})`, 'group'), ok); }
  $('checks').replaceChildren(...list);
  drawCompare();
}

function drawCompare() {
  const box = $('compare'), diff = madeVsMissed(shots).slice(0, 3);
  box.replaceChildren();
  if (shots.length < 2) return;
  const all = steadiness(shots), jumpy = all.filter(c => c.jumpy);
  box.append(el('h2', 'How repeatable your shot is'));
  if (jumpy.length) box.append(el('p', `${all.length - jumpy.length} of ${all.length} measurements stay steady. What changes most from shot to shot: ${jumpy.slice(0, 2).map(c => `${c.name.toLowerCase()} (by ${show(c, c.spread)})`).join(' and ')}.`));
  else box.append(el('p', `All ${all.length} measurements stay steady from shot to shot, within what the tracker can tell.`));
  if (shots.length < 5) box.append(el('p', 'Film 5 or more shots in one video for a fairer picture.', 'small'));
  box.append(el('h2', 'Your makes against your misses'));
  const marked = shots.some(s => s.made === true) && shots.some(s => s.made === false);
  if (!marked) box.append(el('p', 'Mark each shot as made or missed next to the video to see what changed between them.'));
  else if (!diff.length) box.append(el('p', 'Your made and missed shots look alike in these measurements.'));
  else { diff.forEach(d => box.append(el('p', `${d.name}: ${show(d, d.made)} when you made it, ${show(d, d.missed)} when you missed.`)));
    box.append(el('p', 'With only a few shots this can be chance. Look for the same pattern in more videos.', 'small')); }
}

// ---------- Drawing the skeleton on the video ----------
const BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32]];
// Which joints each measurement uses, given the shooting side's joints.
const armLine = (shoulder, elbow, wrist) => [shoulder, elbow, wrist];
const PARTS = {
  elbowSet: armLine, elbowRelease: armLine, arm: armLine, hold: armLine,
  knee: (s, e, w, hip, knee, ankle) => [hip, knee, ankle], lean: (s, e, w, hip) => [s, hip], flare: (s, e, w) => [e, w],
  tilt: () => [11, 12], stance: () => [27, 28],
};
// The part of the picture around the player at time t. It is upright, like a person, so a wide
// video does not waste space at the sides. It keeps one size for the whole shot and follows the player.
function closeUp(s, t) {
  const W = small.width, H = small.height, shape = Math.min(W / H, 0.8); // width compared with height
  const box = f => {
    const xs = f.p.map(q => q.x), ys = f.p.map(q => q.y);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    return { x: (left + right) / 2, y: (top + bottom) / 2, w: right - left, h: bottom - top };
  };
  const all = s.boxes ||= s.frames.map(f => ({ t: f.t, ...box(f) }));
  const h = Math.min(H, 1.35 * Math.max(...all.map(b => Math.max(b.h, b.w / shape)))), w = h * shape; // 1.35 leaves room for the ball
  // Aim at the average place over half a second, so small tracking errors do not shake the picture.
  const near = all.filter(b => Math.abs(b.t - t) <= 0.25), use = near.length ? near : all;
  const mean = k => use.reduce((sum, b) => sum + b[k], 0) / use.length, keep = (v, max) => Math.max(0, Math.min(max, v));
  return { x: keep(mean('x') - w / 2, W - w), y: keep(mean('y') - h / 2, H - h), w, h };
}
let painting = false, next = null;
async function paint(t) {
  if (painting) { next = t; return; }
  painting = true;
  try {
    await goTo(t);
    const c = $('view'), g = c.getContext('2d'), s = shots[current];
    // Zooming means drawing only part of the video, so `z` (canvas pixels per tracker pixel) gets bigger.
    const area = zoomed ? closeUp(s, t) : { x: 0, y: 0, w: small.width, h: small.height };
    const k = 1080 / Math.max(area.w, area.h);
    c.width = area.w * k; c.height = area.h * k;
    const z = c.width / area.w, real = video.videoWidth / small.width;
    g.drawImage(video, area.x * real, area.y * real, area.w * real, area.h * real, 0, 0, c.width, c.height);
    g.translate(-area.x * z, -area.y * z);
    const f = s.frames.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a);
    if (Math.abs(f.t - t) < 0.1) {
      const w = Math.max(3, c.height / 160), arm = s.hand === 'right' ? [12, 14, 16, 24, 26, 28] : [11, 13, 15, 23, 25, 27];
      g.lineCap = 'round';
      for (const [a, b] of BONES) {
        const mine = arm.includes(a) && arm.includes(b);
        g.strokeStyle = mine ? '#ff8a34' : 'rgba(255,255,255,.75)'; g.lineWidth = mine ? w * 1.5 : w;
        g.beginPath(); g.moveTo(f.p[a].x * z, f.p[a].y * z); g.lineTo(f.p[b].x * z, f.p[b].y * z); g.stroke();
      }
      const part = (PARTS[picked] || (() => []))(...arm);
      if (part.length) {
        g.beginPath(); part.forEach((j, i) => g[i ? 'lineTo' : 'moveTo'](f.p[j].x * z, f.p[j].y * z));
        g.lineJoin = 'round'; g.lineWidth = w * 4; g.strokeStyle = '#120a06'; g.stroke(); g.lineWidth = w * 2.6; g.strokeStyle = '#4fc3ff'; g.stroke();
      }
      drawBall(g, s, t, z, w);
      const n = s.series.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a);
      if (s.view === 'side') { g.font = `700 ${Math.round(c.height / 26)}px "Barlow Condensed",sans-serif`; g.lineWidth = w * 1.3; g.strokeStyle = '#120a06'; g.fillStyle = '#fff';
        for (const [joint, deg] of [[arm[1], n.elbow], [arm[4], n.knee]]) { const x = f.p[joint].x * z + w * 4, y = f.p[joint].y * z; g.strokeText(Math.round(deg) + '°', x, y); g.fillText(Math.round(deg) + '°', x, y); } }
    }
    $('scrub').value = t;
    for (const b of $('moments').children) b.setAttribute('aria-pressed', Math.abs(b.dataset.t - t) < 0.02);
  } catch (e) { console.error(e); }
  painting = false;
  if (next !== null) { const n = next; next = null; paint(n); }
}
// A dot for every place the ball has been, and a ring around it now.
function drawBall(g, s, t, z, w) {
  const been = (s.flight ? [...s.ball.filter(b => b.t < s.flight.path[0].t), ...s.flight.path] : s.ball).filter(b => b.t < t + 0.02);
  g.fillStyle = '#ffe14d'; g.strokeStyle = '#ffe14d'; g.lineWidth = w;
  for (const b of been) { g.beginPath(); g.arc(b.x * z, b.y * z, w * 0.9, 0, 7); g.fill(); }
  const now = been[been.length - 1];
  if (now && t - now.t < 0.05) { g.beginPath(); g.arc(now.x * z, now.y * z, now.w * z * 0.6, 0, 7); g.stroke(); }
}
async function play() {
  playing = !playing; $('play').textContent = playing ? 'Pause' : 'Play slowly';
  picked = null; $('caption').textContent = '';
  const f = shots[current].frames, end = f[f.length - 1].t;
  let t = +$('scrub').value; if (t > end - 0.05) t = f[0].t;
  while (playing && t <= end) { await Promise.all([paint(t), new Promise(r => setTimeout(r, 90))]); t += 1 / 30; }
  if (t > end) { playing = false; $('play').textContent = 'Play slowly'; }
}

// ---------- Buttons ----------
$('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) start(f); };
for (const n of ['dragover', 'dragleave', 'drop']) $('drop').addEventListener(n, e => {
  e.preventDefault(); $('drop').classList.toggle('over', n === 'dragover');
  if (n === 'drop' && e.dataTransfer.files[0]) start(e.dataTransfer.files[0]);
});
// After cancelling a change of player, the earlier results are still there to show.
$('cancel').onclick = () => { run++; $('working').hidden = true; if (shots.length) { $('results').hidden = false; paint(shots[current].moments.release); } };
$('scrub').oninput = e => stopAt(+e.target.value);
$('zoom').onclick = () => { zoomed = !zoomed; $('zoom').textContent = zoomed ? 'Show whole picture' : 'Zoom in on me'; paint(+$('scrub').value); };
$('play').onclick = play;
$('hand').onchange = work;
loadTracker().then(() => { $('ready').textContent = ''; }, e => { console.error(e); $('ready').textContent = 'The tracker did not load. Please reload.'; });
