// ball.js: follows the ball from the hands into the air, and measures how it leaves.
// All positions are in the same pixels as the body points (y grows DOWNWARDS).

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const torsoOf = p => dist(mid(p[11], p[12]), mid(p[23], p[24]));
export const BALL_WIDTH = 0.24; // metres, a full-size basketball

// ---------- 1. Following the ball ----------

// The detector was trained on everyday things, not basketball. It nearly always finds
// the ball's outline, but in a small square it often calls it an apple or a stop sign.
// So we let it answer with any round thing on this list, and check the box ourselves:
// is it round, is it ball-sized, and is it where the ball should be?
export const ROUND = ['sports ball', 'apple', 'orange', 'donut', 'bowl', 'stop sign', 'frisbee', 'clock', 'pizza', 'cake', 'baseball glove', 'traffic light'];

// The ball is small in the full picture, so we cut out a square where it should be
// and only search there: around the hands first, then where the ball is heading.
// look(t, x, y, size) searches one square and gives back [{ x, y, w, h, score }].
export async function trackBall(frames, releaseT, look, onStep = () => {}) {
  const torso = median(frames.map(f => torsoOf(f.p)));
  const span = frames.filter(f => f.t > releaseT - 0.5 && f.t < releaseT + 1.2);
  let seen = [], best = [], missed = 0;
  const average = list => list.reduce((sum, b) => sum + b.score, 0) / list.length;
  // The part of the track that matters is around the release and after it.
  const worth = list => list.reduce((sum, b) => sum + (b.t > releaseT - 0.3 ? b.score : 0), 0);
  for (let i = 0; i < span.length; i++) {
    const f = span[i], hands = [f.p[15], f.p[16]];
    const last = seen[seen.length - 1], prev = seen[Math.max(0, seen.length - 4)];
    const flying = last && last.free; // was it away from both hands when we last saw it?
    if (missed > 6 && (flying || f.t > releaseT + 0.45)) break; // lost it for good
    if (missed > 6) seen = []; // lost it near the hands: start again
    const known = seen.length > 0;

    // Where should it be? At the hands, or carrying on the way it was going.
    let guess = { x: mid(...hands).x, y: mid(...hands).y - 0.25 * torso };
    if (known && (flying || missed < 2)) {
      // Speed over the last few points, because one jump between two frames can mislead.
      const k = last.t > prev.t && last.t - prev.t < 0.25 ? (f.t - last.t) / (last.t - prev.t) : 0;
      guess = { x: last.x + (k && (last.x - prev.x) * k), y: last.y + (k && (last.y - prev.y) * k) };
    }
    const usual = known ? median(seen.map(b => b.w)) : 0.42 * torso;
    const reach = known ? usual * (1.6 + 0.4 * missed) : torso; // how far from the guess we accept
    const hit = (guess.y < 0 ? [] : await look(f.t, guess.x, guess.y, 2.6 * torso)) // y below 0 is out of the picture
      .map(b => ({ t: f.t, x: b.x, y: b.y, w: (b.w + b.h) / 2, shape: b.w / b.h, score: b.score, off: dist(b, guess) / reach }))
      .filter(b => b.shape > 0.65 && b.shape < 1.55 && b.off < 1)
      .filter(b => known ? b.w > 0.65 * usual && b.w < 1.45 * usual : b.w > 0.2 * torso && b.w < 0.75 * torso)
      .filter(b => known || b.score > 0.18) // be surer about the first sighting
      .sort((a, b) => (b.score - 0.4 * b.off) - (a.score - 0.4 * a.off))[0];
    if (hit) { hit.free = Math.min(...hands.map(h => dist(hit, h))) > 0.7 * torso; seen.push(hit); missed = 0; } else missed++;
    if (worth(seen) >= worth(best)) best = [...seen];
    onStep((i + 1) / span.length);
  }
  // Low scores all the way mean we were probably following an elbow or a face.
  return best.length >= 4 && average(best) > 0.14 ? best : [];
}

// ---------- 2. How the ball leaves ----------

// Fit y = a + b*s + c*s*s to points by least squares (solving three equations).
function fitCurve(points) {
  const S = [0, 0, 0, 0, 0], T = [0, 0, 0];
  for (const { s, y } of points) { for (let k = 0; k < 5; k++) S[k] += s ** k; for (let k = 0; k < 3; k++) T[k] += y * s ** k; }
  const m = [[S[0], S[1], S[2], T[0]], [S[1], S[2], S[3], T[1]], [S[2], S[3], S[4], T[2]]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (i !== j) {
    const k = m[j][i] / m[i][i]; for (let c = i; c < 4; c++) m[j][c] -= k * m[i][c];
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}
function fitLine(points) {
  const n = points.length, ms = points.reduce((a, p) => a + p.s, 0) / n, my = points.reduce((a, p) => a + p.y, 0) / n;
  const slope = points.reduce((a, p) => a + (p.s - ms) * (p.y - my), 0) / points.reduce((a, p) => a + (p.s - ms) ** 2, 0);
  return [my - slope * ms, slope];
}

export function ballFlight(ball, frames, bodyReleaseT) {
  if (ball.length < 5) return null;
  const torso = median(frames.map(f => torsoOf(f.p)));
  // How far is the ball from the nearest hand? In the hands this stays small.
  const gaps = ball.map(b => {
    const f = frames.reduce((a, c) => Math.abs(c.t - b.t) < Math.abs(a.t - b.t) ? c : a);
    return { ...b, gap: Math.min(dist(b, f.p[15]), dist(b, f.p[16])) / torso };
  });
  // The first moment it is clearly away from both hands, and keeps going away.
  let away = gaps.findIndex((b, i) => b.gap > 0.7 && b.t > bodyReleaseT - 0.3
    && gaps.slice(i, i + 3).length === 3 && gaps[i + 2].gap > b.gap + 0.1);
  if (away < 0) return null;
  const flight = gaps.slice(away).filter(b => b.t - gaps[away].t < 0.5);
  if (flight.length < 4) return null;
  const release = Math.max(gaps[0].t, gaps[away].t - 1 / 30);

  const t0 = flight[0].t, end = flight[flight.length - 1].t;
  const width = median(flight.map(b => b.w)), perMetre = width / BALL_WIDTH;
  const [x0, vx] = fitLine(flight.map(b => ({ s: b.t - t0, y: b.x })));
  // Gravity bends the path. We know how strong it is, 9.81 m/s2, and the ball is our ruler.
  // So with enough points we can measure the bend and check it: too weak means the video
  // is in slow motion, and too strong means the camera moved or we followed the wrong thing.
  let gravity = 9.81 * perMetre, y0, vy, pace = null; // pace: 1 = normal speed, 0.25 = 4x slow motion
  if (flight.length >= 8 && end - t0 >= 0.28) {
    const c = fitCurve(flight.map(b => ({ s: b.t - t0, y: b.y })));
    pace = Math.sqrt(Math.max(0, 2 * c[2]) / gravity);
    [y0, vy] = c; gravity = 2 * c[2];
  } else [y0, vy] = fitLine(flight.map(b => ({ s: b.t - t0, y: b.y - gravity * (b.t - t0) ** 2 / 2 })));
  // Later points count only while they stay on that curve, so not after the rim or a bounce.
  const path = [];
  let strays = 0;
  for (const b of gaps.slice(away)) {
    const s = b.t - t0, onCurve = Math.hypot(b.x - x0 - vx * s, b.y - y0 - vy * s - gravity * s * s / 2) < 0.9 * width;
    if (onCurve) { path.push(b); strays = 0; } else if (++strays > 1) break;
  }
  if (path.length < 4 || (pace !== null && (pace < 0.1 || pace > 1.4))) return null;
  const upwards = vy - gravity * (t0 - release); // back from the first free frame to the release
  return { release, path, pace, angle: Math.atan2(-upwards, Math.abs(vx)) * 180 / Math.PI };
}
