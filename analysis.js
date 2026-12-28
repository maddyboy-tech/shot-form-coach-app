import { ballFlight } from './ball.js';

// analysis.js: turns body points into angles, and angles into feedback.
// A "frame" is { t: seconds, p: [33 points] } and a point is { x, y, v }.
// x and y are in pixels (y grows DOWNWARDS). v is how sure the model is, 0 to 1.

// ---------- 1. Geometry ----------

// Angle at point b, between the arrows b->a and b->c, in degrees (dot product).
export function angle(a, b, c) {
  const ux = a.x - b.x, uy = a.y - b.y;
  const wx = c.x - b.x, wy = c.y - b.y;
  const cos = (ux * wx + uy * wy) / (Math.hypot(ux, uy) * Math.hypot(wx, wy) || 1);
  return Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
}
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const clampAngle = d => ((d + 540) % 360) - 180;

// MediaPipe's numbering of the points we use.
const JOINTS = {
  right: { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28 },
  left: { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27 },
};

// Average each point with its neighbours in time, so one shaky guess matters less.
export function smooth(frames) {
  return frames.map((f, i) => {
    const near = [frames[i - 1], f, f, frames[i + 1]]
      .filter(g => g && Math.abs(g.t - f.t) < 0.08);
    const avg = (k, key) => near.reduce((s, g) => s + g.p[k][key], 0) / near.length;
    return { t: f.t, p: f.p.map((_, k) => ({ x: avg(k, 'x'), y: avg(k, 'y'), v: avg(k, 'v') })) };
  });
}

// All the numbers we need from one frame, for one shooting hand.
export function measure(frame, hand) {
  const p = frame.p, j = JOINTS[hand];
  const at = name => p[j[name]];
  const shoulders = mid(p[11], p[12]), hips = mid(p[23], p[24]);
  return {
    t: frame.t,
    elbow: angle(at('shoulder'), at('elbow'), at('wrist')),
    knee: angle(at('hip'), at('knee'), at('ankle')),
    // Lean of the back away from straight up. 0 = upright.
    lean: Math.abs(Math.atan2(shoulders.x - hips.x, hips.y - shoulders.y)) * 180 / Math.PI,
    // Lean of the forearm away from straight up. Seen from the front this is elbow flare.
    forearm: Math.abs(Math.atan2(at('wrist').x - at('elbow').x, at('elbow').y - at('wrist').y)) * 180 / Math.PI,
    // Whole arm compared with the ground. 90 = straight up.
    arm: Math.asin(Math.max(-1, Math.min(1,
      (at('shoulder').y - at('wrist').y) / (dist(at('shoulder'), at('wrist')) || 1)))) * 180 / Math.PI,
    wristY: at('wrist').y, shoulderY: at('shoulder').y, noseY: p[0].y,
    reach: at('shoulder').y - at('wrist').y, // how far the hand is above the shoulder
    hipX: hips.x, hipY: hips.y,
    torso: dist(shoulders, hips),
    shoulderWidth: Math.abs(p[11].x - p[12].x),
    stance: Math.abs(p[27].x - p[28].x),
    tilt: Math.abs(clampAngle(2 * Math.atan2(p[11].y - p[12].y, p[11].x - p[12].x) * 180 / Math.PI)) / 2,
    armSure: Math.min(at('shoulder').v, at('elbow').v, at('wrist').v),
    legSure: Math.min(at('hip').v, at('knee').v, at('ankle').v),
  };
}

// ---------- 2. Finding the shot ----------

// A shot is a stretch where the wrist is above the head and the arm gets straight,
// after the wrist was lower down. We cannot see the ball leave, so we call it the
// release when the arm is nearly at its straightest AND the hand is nearly at its
// highest. The second part matters from the front, where a bent elbow can look straight.
// Returns the time of release for each shot.
export function findShots(frames, hand) {
  const m = smooth(frames).map(f => measure(f, hand));
  if (m.length < 5) return [];
  const torso = median(m.map(x => x.torso));
  const shots = [];
  let i = 0;
  while (i < m.length) {
    if (m[i].wristY > m[i].noseY - 0.15 * torso) { i++; continue; }
    let end = i;
    while (end + 1 < m.length && m[end + 1].wristY < m[end + 1].noseY - 0.15 * torso) end++;
    const up = m.slice(i, end + 1);
    const straightest = Math.max(...up.map(x => x.elbow));
    const cameUp = m.some(x => x.t < m[i].t && x.t > m[i].t - 1.6 && x.wristY > x.shoulderY - 0.1 * torso);
    const highest = Math.max(...up.map(x => x.reach));
    if (straightest > 130 && highest > 0.4 * torso && cameUp) {
      const release = up.find(x => x.reach >= 0.9 * highest && x.elbow >= straightest - 10)
        || up.find(x => x.elbow >= straightest - 8);
      if (!shots.length || release.t - shots[shots.length - 1] > 1.2) shots.push(release.t);
    }
    i = end + 1;
  }
  return shots;
}

// Which hand is shooting? The one whose arm finishes higher and straighter.
export function guessHand(frames) {
  const score = hand => Math.max(0, ...smooth(frames).map(f => {
    const m = measure(f, hand);
    return (m.noseY - m.wristY) / (m.torso || 1) * (m.elbow / 180) * (0.5 + m.armSure / 2);
  }));
  return score('right') >= score('left') ? 'right' : 'left';
}

// ---------- 3. Key moments and measurements ----------

// ball: the points from trackBall, or an empty list if the ball was not found.
export function analyseShot(rawFrames, hand, ball = []) {
  const frames = smooth(rawFrames);
  const m = frames.map(f => measure(f, hand));
  const bodyT = findShots(rawFrames, hand)[0];
  if (bodyT === undefined) return null;
  // If we saw the ball leave the hand, that is the real release. If not, use the arm.
  const flight = ballFlight(ball, frames, bodyT);
  const wanted = flight ? flight.release : bodyT;
  const r = m.reduce((a, x, i) => Math.abs(x.t - wanted) < Math.abs(m[a].t - wanted) ? i : a, 0);
  const release = m[r], releaseT = release.t;
  const torso = median(m.map(x => x.torso));

  const before = m.slice(0, r + 1).filter(x => x.t > releaseT - 1.5);
  // Dip: the hips are at their lowest. The knee may be most bent a moment either side.
  const dip = before.filter(x => x.t > releaseT - 1.2).reduce((a, b) => b.hipY > a.hipY ? b : a);
  const kneeAtDip = Math.min(...before.filter(x => Math.abs(x.t - dip.t) < 0.15).map(x => x.knee));
  // Set point: the elbow is most bent while the ball is already above the shoulder.
  const loaded = before.filter(x => x.wristY < x.shoulderY && x.t > releaseT - 0.8 && x.t < releaseT);
  const set = loaded.length ? loaded.reduce((a, b) => b.elbow < a.elbow ? b : a) : null;
  // Follow-through: how long the hand stays above the head with a fairly straight arm.
  let last = r;
  while (last + 1 < m.length && m[last + 1].wristY < m[last + 1].noseY && m[last + 1].elbow > 110) last++;
  const holdSeen = m[m.length - 1].t - releaseT >= 0.4; // did the clip run long enough to judge it?
  const after = m.filter(x => x.t > releaseT && x.t < releaseT + 0.9);
  const landed = after[after.length - 1];

  // Camera view: seen from the side, the two shoulders almost line up.
  const spread = median(before.map(x => x.shoulderWidth / (x.torso || 1)));
  const view = spread > 0.5 ? 'front' : spread < 0.32 ? 'side' : 'angled';
  // From behind, your left shoulder is on the left of the picture. From the front it is on the right.
  const behind = median(frames.map(f => f.p[11].x - f.p[12].x)) < 0;
  // From the front or behind the ball changes size as it travels, so be stricter there.
  const slowMotion = !!flight && flight.pace !== null && flight.pace < (view === 'side' ? 0.7 : 0.6);
  const legs = median(before.map(x => x.legSure)) > 0.5;
  // The model still guesses where a hand is when it leaves the top of the picture (y below 0).
  const cutOff = m.some(x => Math.abs(x.t - releaseT) < 0.1 && x.wristY < 0);
  const arms = !cutOff && median(before.filter(x => x.t > releaseT - 0.6).map(x => x.armSure)) > 0.4;

  // Is the lean towards the basket or away from it? The shooting arm shows the way.
  const s = frames[r].p, side = JOINTS[hand];
  const toBasket = Math.sign(s[side.wrist].x - s[side.shoulder].x);
  const leaning = Math.sign((s[11].x + s[12].x) - (s[23].x + s[24].x)) === toBasket ? 'forward' : 'back';

  const v = {};
  if (view === 'side' && legs) v.knee = kneeAtDip;
  if (view === 'side' && arms && set) v.elbowSet = set.elbow;
  if (view === 'side') v.lean = release.lean;
  if (view === 'side' && arms) v.elbowRelease = Math.max(...m.slice(r, r + 5).filter(x => x.t < releaseT + 0.15).map(x => x.elbow));
  if (view === 'side' && arms) v.arm = release.arm;
  if (arms && holdSeen && !slowMotion) v.hold = m[last].t - releaseT;
  if (legs && arms && dip.t < releaseT && !slowMotion) v.rhythm = releaseT - dip.t;
  if (view === 'side' && flight) v.launch = flight.angle;
  if (view === 'front' && arms) v.flare = release.forearm;
  if (view === 'front') v.tilt = release.tilt;
  if (view === 'front' && legs) v.stance = dip.stance / (dip.shoulderWidth || 1);
  if (landed && landed.t - releaseT > 0.5) v.drift = Math.abs(landed.hipX - dip.hipX) / torso;

  return {
    hand, view, behind, leaning, armHidden: !arms, slowMotion, ball, flight, values: v,
    moments: { dip: dip.t, set: set && set.t, release: releaseT, finish: m[last].t },
    series: m.map(x => ({ t: x.t, elbow: x.elbow, knee: x.knee })),
  };
}

// ---------- 4. Turning numbers into feedback ----------

// good: [low, high] is the range we call fine. scale: the ends of the drawn bar.
// weight: how much it matters when we choose what to fix first.
// The ranges come from averages for good shooters in small studies, plus room for
// normal variation and tracking error. cueOnly marks the ones that no study backs:
// those cut-offs are only common coaching advice. Sources and reasons:
// ranges.html
export const CHECKS = [
  { id: 'knee', name: 'Knee bend at the dip', unit: '°', good: [85, 130], scale: [60, 180], weight: 1.2, step: 10, moment: 'dip',
    ok: 'Your legs are loading well, so the power can come from the floor.',
    low: { title: 'Dip less deep', why: 'You sink very low, which slows the shot and makes it harder to repeat.', cue: 'Quick, shallow dip. Down and straight back up.', drill: '10 shots from close range where you start already slightly bent and only go down a little more.' },
    high: { title: 'Use more legs', why: 'Your knees stay fairly straight, so your arm has to supply the power. That gets worse when you are tired or far out.', cue: 'Sit a little, then push the floor away.', drill: '3 sets of 8 close shots, pausing for one second in your knee bend before you go up.' } },
  { id: 'elbowSet', name: 'Elbow bend at the set point', unit: '°', good: [40, 105], scale: [20, 160], weight: 1.1, step: 10, moment: 'set',
    ok: 'Your arm is loaded nicely before you push the ball up.',
    low: { title: 'Do not let the ball drop behind you', why: 'Your arm folds up very tightly, so the ball travels a long way and is harder to control.', cue: 'Ball above your eyebrow, wrist under the ball.', drill: '20 one-handed shots from a metre away, stopping at the set point first.' },
    high: { title: 'Load your elbow more', why: 'Your arm is already quite open before the shot starts, so there is little left to push with and the ball gets shoved.', cue: 'Make an L with your arm before you extend.', drill: '20 one-handed form shots from a metre away. Check for the L each time.' } },
  { id: 'elbowRelease', name: 'Arm straightness at release', unit: '°', good: [150, 180], scale: [100, 180], weight: 0.9, step: 10, moment: 'release',
    ok: 'You finish the shot with a full arm.',
    low: { title: 'Finish with a straight arm', why: 'Your elbow is still bent as the ball leaves, so the shot is short and changes from one try to the next.', cue: 'Reach up into the rim and lock it out.', drill: '15 close shots where you freeze at the end and check that your elbow is straight.' } },
  { id: 'arm', name: 'Arm height at release', unit: '°', good: [40, 80], scale: [10, 90], weight: 1.2, step: 8, moment: 'release',
    ok: 'You release upwards, which gives the ball a good arc.',
    low: { title: 'Release higher', why: 'Your arm points more forward than up, which gives a flat shot and a smaller target at the rim.', cue: 'Elbow finishes level with your eyes.', drill: 'Shoot 15 balls over a friend holding a broom up, a metre and a half in front of you.' },
    high: { title: 'Aim slightly more forward', why: 'Your arm goes almost straight up, so the ball climbs a lot and tends to fall short.', cue: 'Up and out, over the front of the rim.', drill: '15 close shots aiming to drop the ball just over the front rim.' } },
  // 52 is the best free-throw angle in a simulation study (Tran and Silverberg, 2008) and 60
  // in another (Hamilton and Reinschmidt, 1997). 45 leaves room for longer shots and error.
  { id: 'launch', name: 'Ball launch angle', unit: '°', good: [45, 60], scale: [15, 80], weight: 1.2, step: 6, moment: 'release',
    ok: 'The ball leaves at a good angle, so it drops into the rim from above.',
    low: { title: 'Put more arc on the ball', why: 'The ball leaves on a flat path, so the rim looks narrower to it as it arrives.', cue: 'Shoot up, over a tall defender.', drill: '15 close shots over a friend holding a broom up, a metre and a half in front of you.' },
    high: { title: 'Bring the arc down a little', why: 'The ball leaves very steeply, so it needs more speed and small errors grow.', cue: 'Up and out, not straight up.', drill: '15 close shots with the top of the arc just above the backboard square.' } },
  { id: 'lean', name: 'Back lean at release', unit: '°', good: [0, 10], scale: [0, 45], weight: 0.9, step: 7, moment: 'release',
    ok: 'You are upright and balanced as you shoot.',
    high: { title: 'Stay upright', why: 'Your upper body is tilted as you release, so your aim moves with it.', cue: 'Chest tall, shoulders over your hips.', drill: '10 close shots, landing where you took off and holding still for two seconds.' } },
  { id: 'hold', cueOnly: true, name: 'Follow-through hold', unit: ' s', good: [0.4, 9], scale: [0, 1.2], weight: 0.8, step: 0.15, digits: 2, moment: 'finish',
    ok: 'You hold your finish, which helps you repeat it.',
    low: { title: 'Hold your follow-through', why: 'Your hand drops soon after release, which often means you are pulling the shot back.', cue: 'Reach into the basket until the ball gets there.', drill: '20 shots where your arm stays up until the ball lands.' } },
  { id: 'rhythm', name: 'Time from dip to release', unit: ' s', good: [0.25, 0.75], scale: [0, 1.5], weight: 0.6, step: 0.15, digits: 2, moment: 'release',
    ok: 'Legs and arm flow together in one motion.',
    low: { title: 'Let your legs finish first', why: 'Your arm fires almost as soon as you dip, so the push from your legs is not used.', cue: 'Legs, then arm.', drill: '15 slow close shots, saying "legs, arm" out loud.' },
    high: { title: 'Take out the pause', why: 'There is a long gap between your dip and your release, so the power from your legs fades before the ball goes.', cue: 'One motion. The ball keeps moving up.', drill: '3 sets of 8 close shots without stopping the ball at any point.' } },
  { id: 'flare', name: 'Elbow flare at release', unit: '°', good: [0, 23], scale: [0, 60], weight: 0.8, step: 8, moment: 'release',
    ok: 'Your forearm is close to straight up, so the ball goes straight.',
    high: { title: 'Tuck your elbow in', why: 'Your elbow points out to the side, which pushes the ball left or right.', cue: 'Elbow under the ball, over your knee.', drill: '20 one-handed shots standing beside a wall, close enough that your elbow cannot flare.' } },
  { id: 'tilt', cueOnly: true, name: 'Shoulder tilt at release', unit: '°', good: [0, 14], scale: [0, 45], weight: 0.7, step: 8, moment: 'release',
    ok: 'Your shoulders stay close to level.',
    high: { title: 'Keep your shoulders level', why: 'One shoulder is much higher than the other, so your body is leaning sideways.', cue: 'Grow tall through both shoulders.', drill: '10 close shots filmed from the front. Check your shoulder line in each.' } },
  { id: 'stance', cueOnly: true, name: 'Feet compared with shoulders', unit: '×', good: [0.6, 1.5], scale: [0, 2.5], weight: 0.7, step: 0.25, digits: 1, moment: 'dip',
    ok: 'Your base is a good width.',
    low: { title: 'Widen your feet', why: 'Your feet are very close together, which makes balance harder.', cue: 'Feet under your shoulders.', drill: '10 shots where you look down and check your feet first.' },
    high: { title: 'Bring your feet in', why: 'Your feet are very wide, which makes it hard to push straight up.', cue: 'Feet under your shoulders.', drill: '10 shots where you look down and check your feet first.' } },
  { id: 'drift', name: 'Drift, in torso lengths', unit: '', good: [0, 0.7], scale: [0, 1.5], weight: 0.7, step: 0.2, digits: 2, moment: 'finish',
    ok: 'You land close to where you took off.',
    high: { title: 'Land where you took off', why: 'Your body travels a long way during the shot, so your aim is moving too.', cue: 'Straight up, straight down.', drill: '10 close shots with a line on the floor. Land on the same side of it every time.' } },
];

// Compare every value with its range. "off" is how many steps outside it is.
export function judge(values) {
  return CHECKS.filter(c => Number.isFinite(values[c.id])).map(c => {
    const value = values[c.id], [lo, hi] = c.good;
    const side = value < lo && c.low ? 'low' : value > hi && c.high ? 'high' : 'ok';
    const off = side === 'low' ? (lo - value) / c.step : side === 'high' ? (value - hi) / c.step : 0;
    const status = off === 0 ? 'good' : off <= 1 ? 'close' : 'fix';
    return { ...c, value, side, off, status, tip: side === 'ok' ? null : c[side] };
  });
}

// The biggest problems first: how far off it is, times how much it matters.
export const priorities = results =>
  results.filter(r => r.off > 0).sort((a, b) => Math.min(b.off, 4) * b.weight - Math.min(a.off, 4) * a.weight);

// Several shots in one video: use the middle value of each measurement.
export function combine(shots) {
  const values = {}, spread = {};
  for (const c of CHECKS) {
    const list = shots.map(s => s.values[c.id]).filter(Number.isFinite);
    if (!list.length) continue;
    values[c.id] = median(list);
    if (list.length > 1) spread[c.id] = Math.max(...list) - Math.min(...list);
  }
  return { values, spread };
}

export const show = (c, value) => value.toFixed(c.digits || 0) + c.unit;

// What differed between made and missed shots? Biggest difference first.
export function madeVsMissed(shots) {
  const made = shots.filter(s => s.made === true), missed = shots.filter(s => s.made === false);
  if (!made.length || !missed.length) return [];
  const a = combine(made).values, b = combine(missed).values;
  return CHECKS.filter(c => c.id in a && c.id in b)
    .map(c => ({ ...c, made: a[c.id], missed: b[c.id], gap: Math.abs(a[c.id] - b[c.id]) / c.step }))
    .filter(c => c.gap >= 0.5).sort((x, y) => y.gap - x.gap);
}

// How repeatable is the shot? A change smaller than one step may only be tracking error.
export function steadiness(shots) {
  const { spread } = combine(shots);
  return CHECKS.filter(c => c.id in spread)
    .map(c => ({ ...c, spread: spread[c.id], jumpy: spread[c.id] > c.step }))
    .sort((a, b) => b.spread / b.step - a.spread / a.step);
}
