// bounce.js: the loading bar. A basketball hops along a floor line; how far it got is the progress.
// The floor behind it turns red.

const TALL = 90, FLOOR = 76, R = 14, HOP = 44; // pixels: bar height, floor line, ball radius, hop height
const PAD = R + 3;        // the ball stays this far from both ends, so it is never cut off
const FASTEST = 4;        // hops per second when catching up
const DRIBBLE = 0.62;     // seconds for one bounce on the spot
const between = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const arc = u => 4 * HOP * u * (1 - u); // one hop, a true parabola. u goes from 0 to 1

export function bounceBar(host) {
  const canvas = document.createElement('canvas'), probe = document.createElement('i');
  canvas.style.cssText = `display:block;width:100%;height:${TALL}px`;
  // Canvas cannot read light-dark() colours. This hidden element can, so the browser works them out.
  probe.style.cssText = 'display:none;color:var(--red);background-color:var(--soft);';
  host.replaceChildren(canvas, probe);
  const label = { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0, 'aria-label': 'Measuring progress' };
  for (const name in label) host.setAttribute(name, label[name]);

  const g = canvas.getContext('2d');
  const calm = matchMedia('(prefers-reduced-motion: reduce)'), dark = matchMedia('(prefers-color-scheme: dark)');
  let target = 0, shown = 0;    // real progress, and where the ball is now (both 0..1)
  let pace = 0;                 // speed of the ball in hops per second, smoothed
  let onSpot = 1, beat = 0;     // how much it bounces on the spot (0..1), and where in that bounce it is
  let frame = 0, last = 0, awake = false;

  // A whole number of hops, each about 100 pixels wide, so the last one lands at the right end.
  const layout = () => {
    const wide = Math.max(1, host.clientWidth - 2 * PAD), hops = Math.max(1, Math.round(wide / 100));
    return { wide, hops };
  };

  function move(dt, hops) {
    const left = (target - shown) * hops;
    // Slow down near the target, but fly through the last hop so the ball does not float.
    const speed = between(left / 0.35, target === 1 ? 1.6 : 0, FASTEST), go = Math.min(left, speed * dt);
    shown = go === left ? target : shown + go / hops;
    pace += ((dt ? go / dt : 0) - pace) * (1 - Math.exp(-dt / 0.12));
    const waiting = target === 1 ? 0 : between(1.3 - pace, 0, 1);
    onSpot += (waiting - onSpot) * (1 - Math.exp(-dt / 0.15));
    // While travelling, keep both bounces in step, so a stop carries on from the same height.
    beat = onSpot < 0.02 ? shown * hops % 1 : (beat + dt / DRIBBLE) % 1;
  }

  function draw({ wide, hops }) {
    const sharp = devicePixelRatio || 1, W = Math.round((wide + 2 * PAD) * sharp), H = Math.round(TALL * sharp);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    g.setTransform(sharp, 0, 0, sharp, 0, 0);
    g.clearRect(0, 0, wide + 2 * PAD, TALL);
    const { color: red, backgroundColor: soft } = getComputedStyle(probe);
    const x = PAD + shown * wide, along = shown * hops;
    const up = arc(shown === 1 ? 0 : along % 1) * (1 - onSpot) + arc(beat) * onSpot;
    const oval = (cx, cy, w, h, fill) => { g.fillStyle = fill; g.beginPath(); g.ellipse(cx, cy, w, h, 0, 0, 7); g.fill(); };
    const line = (to, colour) => { g.strokeStyle = colour; g.beginPath(); g.moveTo(PAD, FLOOR); g.lineTo(to, FLOOR); g.stroke(); };

    g.lineCap = 'round'; g.lineWidth = 5;
    line(PAD + wide, soft);
    if (shown > 0) line(x, red);

    // The ball. Low down it gets a stronger shadow, and it is a little flat when it hits the floor.
    const high = up / HOP, flat = 0.13 * between(1 - up / 7, 0, 1) * between(Math.max(onSpot, pace), 0, 1);
    for (const s of [1, 0.75, 0.5]) oval(x, FLOOR + 3, R * (1 - 0.35 * high) * s, 4 * s, `rgba(0,0,0,${0.2 - 0.13 * high})`);
    g.save();
    g.translate(x, FLOOR - 1 - up - R * (1 - flat));
    g.scale(1 + flat, 1 - flat);
    g.rotate(shown * wide / 45 - 0.35);
    oval(0, 0, R, R, '#d9702a');
    g.clip();
    g.strokeStyle = '#23120a'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(-R, 0); g.lineTo(R, 0); g.moveTo(0, -R); g.lineTo(0, R);
    for (const side of [-1, 1]) { g.moveTo(side * 0.45 * R, 0); g.ellipse(side * 1.5 * R, 0, 1.05 * R, 1.05 * R, 0, side < 0 ? 0 : Math.PI, side < 0 ? 7 : Math.PI + 7); }
    g.stroke();
    g.lineWidth = 2.4; g.beginPath(); g.arc(0, 0, R, 0, 7); g.stroke();
    g.restore();
  }

  // Draw now. Then keep going only while someone can see it and there is something to move.
  function tick(now) {
    frame = 0;
    if (!awake || host.offsetParent === null) { last = 0; return; }
    const size = layout();
    if (calm.matches) { shown = target; onSpot = pace = 0; } // no movement: just sit at the progress
    else move(last ? between((now - last) / 1000, 0, 0.15) : 0, size.hops);
    draw(size);
    const resting = calm.matches || (shown === 1 && onSpot < 0.005 && pace < 0.01);
    last = resting ? 0 : now;
    if (!resting) frame = requestAnimationFrame(tick);
  }
  const wake = () => { if (awake && !frame) frame = requestAnimationFrame(tick); };
  const watcher = new ResizeObserver(wake); // also notices when a hidden host is shown again

  return {
    // done: 0..1. A lower number than before means a new run, so the ball goes back at once.
    set(done) {
      target = between(+done || 0, 0, 1);
      if (target < shown) { shown = target; pace = beat = 0; onSpot = 1; }
      host.setAttribute('aria-valuenow', Math.round(target * 100));
      if (!awake) { awake = true; watcher.observe(host); for (const m of [calm, dark]) m.addEventListener('change', wake); }
      wake();
    },
    // True once the ball has reached the end.
    landed: () => shown === 1 || host.offsetParent === null,
    // Stops all work and leaves the last picture. A later set() starts it again.
    stop() {
      awake = false; cancelAnimationFrame(frame); frame = last = 0;
      watcher.disconnect(); for (const m of [calm, dark]) m.removeEventListener('change', wake);
    },
  };
}
