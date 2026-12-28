// players.js: keeps several people in one video apart, and works out who is shooting.
// A "look" is { t: seconds, people: [33 points each] }. Positions are in the same pixels
// as everywhere else (y grows DOWNWARDS).

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const shoulders = p => mid(p[11], p[12]), hips = p => mid(p[23], p[24]);
const torsoOf = p => dist(shoulders(p), hips(p)) || 1;

// How far apart are two bodies? Measured in body sizes, so it works near and far from the camera.
const apart = (p, q) => (dist(shoulders(p), shoulders(q)) + dist(hips(p), hips(q))) / 2 / Math.max(torsoOf(p), torsoOf(q));

// ---------- 1. Which body is the same person as before? ----------

// The tracker gives a list of bodies for each picture, in no fixed order. A person cannot move
// far in a tenth of a second, so each body joins the player who was closest to that spot.
// Returns one list of frames ({ t, p }) for each player.
export function followPlayers(looks) {
  const players = [];
  for (const { t, people } of looks) {
    // The tracker sometimes finds one person twice. Keep the first.
    const bodies = people.filter((p, i) => !people.slice(0, i).some(q => apart(p, q) < 0.2));
    const pairs = [];
    for (const player of players) {
      const last = player[player.length - 1], gap = t - last.t;
      if (gap < 1) for (const p of bodies) pairs.push({ player, p, far: apart(last.p, p), limit: 0.6 + 1.5 * gap });
    }
    // Join the closest pairs first. Each player and each body can be used only once.
    const used = new Set();
    for (const { player, p, far, limit } of pairs.sort((a, b) => a.far - b.far)) {
      if (far > limit || used.has(player) || used.has(p)) continue;
      player.push({ t, p }); used.add(player); used.add(p);
    }
    for (const p of bodies) if (!used.has(p)) players.push([{ t, p }]);
  }
  return players.filter(f => f.length >= 8); // shorter than about a second is usually a mistake
}

// In the careful second pass, pick the body nearest to where this player was in the first pass.
export function sameBody(people, player, t) {
  const was = player.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a);
  if (Math.abs(was.t - t) > 0.5) return null;
  const best = people.map(p => ({ p, far: apart(p, was.p) })).sort((a, b) => a.far - b.far)[0];
  return best && best.far < 0.8 ? best.p : null;
}

// ---------- 2. Who has the ball? ----------

// Just before a release the ball is in the shooter's hands. So look around this player's hands
// at a few moments before the shot, and score how surely there is a ball and how close it is.
export async function ballInHands(player, shotT, look) {
  const before = player.filter(f => f.t > shotT - 0.55 && f.t < shotT + 0.05);
  let total = 0;
  for (const { t, p } of before) {
    const torso = torsoOf(p), hands = [p[15], p[16]], middle = mid(...hands);
    const found = (await look(t, middle.x, middle.y - 0.25 * torso, 2.6 * torso)).filter(b => {
      const shape = b.w / b.h, size = (b.w + b.h) / 2 / torso;
      return shape > 0.65 && shape < 1.55 && size > 0.2 && size < 0.75; // round, and the size of a ball
    });
    total += Math.max(0, ...found.map(b => b.score * (1 - Math.min(...hands.map(h => dist(b, h))) / torso)));
  }
  return before.length ? total / before.length : 0;
}
