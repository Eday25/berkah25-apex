// battle.training Armor Season 3 (s3.0.1) controller v4 — cheap Dial fields (hello budget), centre concentration,
// sticky missile standoff, defensive hello (a ladder-interrupted hello must not freeze the bot).
// Pure logic over the observation. Positions Q16.16 tiles, angles 4096/turn, all orders integers.
const FP = 65536, FULL = 4096;
const DRAFT = ["mbt", "mbt", "mbt"];

let R, M, SIDE, W, H, PASS, TILECOST, HEIGHT, GROUND, SPAWN, ESPAWN, OBJS, FIELDS, SPAWN_FIELD;
let memory = new Map();      // enemy id -> {x,y,vx,vy,kind,hpFrac,last,heading}
let unitState = new Map();   // own id -> {blockedUntil, mineCd, smokeCd, slot}
let lastSeenTick = -9999;
let stickyTarget = null; // missile lock target id (switching resets the 50-tick lock)

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
const angleTo = (ax, ay, bx, by) => Math.round(Math.atan2(by - ay, bx - ax) / (2 * Math.PI) * FULL) & (FULL - 1);
const angDiff = (a, b) => { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; };
const tiles = v => v / FP;
const isCentre = o => o.x === (W << 15) && o.y === (H << 15) || o.weight >= 3;

function tilePass(tx, ty) {
  return tx >= 0 && ty >= 0 && tx < W && ty < H && PASS[ty * W + tx];
}
function pointPass(x, y) { return tilePass(Math.floor(x / FP), Math.floor(y / FP)); }
// corridor check: centre line + two shoulders, so a 0.6-tile hull does not scrape corners/buildings
function corridorClear(ax, ay, bx, by, shoulder) {
  const d = dist(ax, ay, bx, by), steps = Math.max(1, Math.ceil(d / (FP * 0.45)));
  const px = d > 0 ? -(by - ay) / d * shoulder : 0, py = d > 0 ? (bx - ax) / d * shoulder : 0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
    if (!pointPass(x, y)) return false;
    if (shoulder > 0 && i < steps && (!pointPass(x + px, y + py) || !pointPass(x - px, y - py))) return false;
  }
  return true;
}
// Distance field via Dial's algorithm (integer costs, bucket queue): ~10x cheaper than a
// binary-heap Dijkstra in QuickJS. v3 hello() took 85-111 ms on city/bridge maps, over the
// ladder hello budget; the interrupted hello left FIELDS undefined and the bot frozen all game.
function makeField(gx, gy) {
  const field = new Int32Array(W * H).fill(1000000000);
  let sx = clamp(Math.floor(gx / FP), 0, W - 1), sy = clamp(Math.floor(gy / FP), 0, H - 1);
  if (!tilePass(sx, sy)) {
    let found = false;
    for (let r = 1; r < 8 && !found; r++)
      for (let dy = -r; dy <= r && !found; dy++) for (let dx = -r; dx <= r; dx++)
        if (tilePass(sx + dx, sy + dy)) { sx += dx; sy += dy; found = true; break; }
  }
  const B = 128, buckets = [];
  for (let i = 0; i < B; i++) buckets.push([]);
  let cur = 0, remaining = 1;
  field[sy * W + sx] = 0; buckets[0].push(sy * W + sx);
  while (remaining > 0) {
    const b = buckets[cur % B];
    if (!b.length) { cur++; continue; }
    const c = b.pop(); remaining--;
    if (field[c] < cur) continue;
    const cx = c % W, cy = (c / W) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      if (!PASS[ni]) continue;
      if (dx && dy && (!PASS[cy * W + nx] || !PASS[ny * W + cx])) continue;
      const nd = cur + (((dx && dy ? 6 : 4) * TILECOST[ni]) >> 2);
      if (nd < field[ni]) { field[ni] = nd; buckets[nd % B].push(ni); remaining++; }
    }
  }
  return field;
}
// waypoint toward a goal: straight if corridor clear, else follow the goal's distance-field gradient with lookahead
function waypoint(u, gx, gy, field) {
  if (dist(u.x, u.y, gx, gy) < FP * 1.2) return [gx, gy];
  if (corridorClear(u.x, u.y, gx, gy, FP * 0.42)) return [gx, gy];
  if (field) {
    let cx = clamp(Math.floor(u.x / FP), 0, W - 1), cy = clamp(Math.floor(u.y / FP), 0, H - 1);
    if (field[cy * W + cx] >= 1000000000) { /* fall through to fan steering */ }
    else {
      const pts = [];
      for (let step = 0; step < 10; step++) {
        let best = null, bestV = field[cy * W + cx];
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = cx + dx, ny = cy + dy;
          if (!tilePass(nx, ny)) continue;
          if (dx && dy && (!tilePass(cx + dx, cy) || !tilePass(cx, cy + dy))) continue;
          const v = field[ny * W + nx] + Math.hypot(dx, dy) * 0.01;
          if (v < bestV - 1e-6) { bestV = v; best = [nx, ny]; }
        }
        if (!best) break;
        cx = best[0]; cy = best[1];
        pts.push([cx * FP + FP / 2, cy * FP + FP / 2]);
        if (dist(cx * FP, cy * FP, gx, gy) < FP * 1.5) break;
      }
      for (let i = pts.length - 1; i >= 0; i--)
        if (corridorClear(u.x, u.y, pts[i][0], pts[i][1], FP * 0.34)) return pts[i];
      if (pts.length) return pts[0];
    }
  }
  // local fan steering around whatever is in front (dynamic goals with no field)
  const want = angleTo(u.x, u.y, gx, gy);
  for (const off of [0, 256, -256, 512, -512, 768, -768, 1024, -1024, 1280, -1280]) {
    const a = (want + off) / FULL * 2 * Math.PI;
    const px = u.x + Math.cos(a) * FP * 2.6, py = u.y + Math.sin(a) * FP * 2.6;
    if (pointPass(px, py) && corridorClear(u.x, u.y, px, py, FP * 0.3)) return [px, py];
  }
  return [gx, gy];
}
// approximate line of sight / shell path: ruins & buildings block, height blocks, >=4 forest tiles stop a shell, smoke blocks
function losClear(u, tx, ty, smokes) {
  const d = dist(u.x, u.y, tx, ty), steps = Math.max(1, Math.ceil(d / (FP * 0.5)));
  const eye = (GROUND ? GROUND[clamp(Math.floor(u.y / FP), 0, H - 1) * W + clamp(Math.floor(u.x / FP), 0, W - 1)] : HEIGHT[clamp(Math.floor(u.y / FP), 0, H - 1) * W + clamp(Math.floor(u.x / FP), 0, W - 1)]) + (R.units[u.kind].eyeHeight || 5);
  const tTile = clamp(Math.floor(ty / FP), 0, H - 1) * W + clamp(Math.floor(tx / FP), 0, W - 1);
  const tGround = GROUND ? GROUND[tTile] : HEIGHT[tTile];
  let forest = 0, lastForest = -1;
  for (let i = 1; i < steps; i++) {
    const t = i / steps, x = u.x + (tx - u.x) * t, y = u.y + (ty - u.y) * t;
    const txI = Math.floor(x / FP), tyI = Math.floor(y / FP);
    if (txI < 0 || tyI < 0 || txI >= W || tyI >= H) return false;
    const idx = tyI * W + txI, cls = M.terrain[idx];
    if (cls === 6 || cls === 8) return false;
    if (cls === 1 && idx !== lastForest) { forest++; lastForest = idx; if (forest >= 4) return false; }
    const z = eye + (tGround + 3 - eye) * t;
    if (HEIGHT[idx] > z + 2) return false;
  }
  for (const s of smokes || []) {
    // distance from smoke centre to segment
    const vx = tx - u.x, vy = ty - u.y, L2 = vx * vx + vy * vy || 1;
    const t = clamp(((s.x - u.x) * vx + (s.y - u.y) * vy) / L2, 0, 1);
    if (dist(s.x, s.y, u.x + vx * t, u.y + vy * t) < s.radius * 0.92) return false;
  }
  return true;
}
function laneBlockedByAlly(u, tx, ty, allies) {
  const vx = tx - u.x, vy = ty - u.y, L2 = vx * vx + vy * vy || 1;
  for (const a of allies) {
    if (a.id === u.id || !a.alive || R.units[a.kind].air) continue;
    const t = ((a.x - u.x) * vx + (a.y - u.y) * vy) / L2;
    if (t > 0.04 && t < 0.97 && dist(a.x, a.y, u.x + vx * t, u.y + vy * t) < FP * 0.95) return true;
  }
  return false;
}
function drive(order, u, gx, gy, opts) {
  // opts: {field, reverse (back toward goal facing threat), faceAngle, speedFrac, arrive}
  const spec = R.units[u.kind];
  const [wx, wy] = opts.direct ? [gx, gy] : waypoint(u, gx, gy, opts.field);
  const dGoal = dist(u.x, u.y, gx, gy);
  let want = angleTo(u.x, u.y, wx, wy);
  if (opts.faceAngle !== undefined && opts.faceAngle !== null) want = opts.faceAngle;
  const diff = angDiff(u.heading, want);
  order.steer = clamp(Math.round(diff / Math.max(1, spec.turnRate) * FP), -FP, FP);
  let thr;
  if (opts.reverse) thr = -Math.round(FP * (opts.speedFrac ?? 0.95));
  else {
    thr = Math.round(FP * (opts.speedFrac ?? 1));
    const ad = Math.abs(angDiff(u.heading, angleTo(u.x, u.y, wx, wy)));
    if (ad > 700) thr = Math.round(thr * 0.15); else if (ad > 380) thr = Math.round(thr * 0.55);
    if (opts.arrive !== false && dGoal < FP * 3) thr = Math.round(thr * clamp(dGoal / (FP * 3), 0.18, 1));
  }
  order.throttle = thr;
  return dGoal;
}

globalThis.controller = {
  draft(h) {
    const d = h.draft; if (!d) return undefined;
    const cost = DRAFT.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && DRAFT.length >= d.min && DRAFT.length <= d.max && DRAFT.every(k => d.roster.includes(k)) ? DRAFT.slice() : undefined;
  },
  hello(h) {
    R = h.rules; M = h.map; SIDE = h.side; W = M.width; H = M.height;
    HEIGHT = M.heights; GROUND = M.ground || null;
    // essentials first, fields last: if the ladder interrupts hello(), tick() must still work
    SPAWN = [M.spawns[SIDE][0] * FP + FP / 2, M.spawns[SIDE][1] * FP + FP / 2];
    ESPAWN = [M.spawns[1 - SIDE][0] * FP + FP / 2, M.spawns[1 - SIDE][1] * FP + FP / 2];
    OBJS = h.objectives || []; FIELDS = []; SPAWN_FIELD = null;
    memory = new Map(); unitState = new Map(); lastSeenTick = -9999; stickyTarget = null;
    PASS = new Uint8Array(W * H); TILECOST = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) PASS[i] = (R.terrainSpeed[M.terrain[i]] ?? 0) > 0 ? 1 : 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, sp = (R.terrainSpeed[M.terrain[i]] ?? 0) / FP;
      const hug = !tilePass(x + 1, y) || !tilePass(x - 1, y) || !tilePass(x, y + 1) || !tilePass(x, y - 1);
      TILECOST[i] = Math.max(2, Math.round(4 / Math.max(0.25, sp))) + (hug ? 2 : 0);
    }
    for (const o of OBJS) FIELDS.push(makeField(o.x, o.y));
    SPAWN_FIELD = makeField(SPAWN[0], SPAWN[1]);
  },
  tick(o) {
    if (!R || !PASS) return { units: [] };
    const tick = o.tick, allies = o.units.filter(u => u.alive);
    const ground = allies.filter(u => !R.units[u.kind].air);
    // --- contact memory + velocity ---
    const seenIds = new Set();
    for (const c of o.contacts) {
      seenIds.add(c.id); lastSeenTick = tick;
      const rad = c.heading / FULL * 2 * Math.PI;
      const vx = Math.cos(rad) * c.speed, vy = Math.sin(rad) * c.speed;
      const prev = memory.get(c.id);
      memory.set(c.id, { id: c.id, x: c.x, y: c.y, kind: c.kind, hpFrac: c.hpFrac, heading: c.heading,
        vx: prev ? prev.vx * 0.4 + vx * 0.6 : vx, vy: prev ? prev.vy * 0.4 + vy * 0.6 : vy, last: tick });
    }
    for (const [id, m] of memory) if (tick - m.last > 400) memory.delete(id);
    const contacts = o.contacts;
    const centroid = ground.length ? [ground.reduce((s, u) => s + u.x, 0) / ground.length, ground.reduce((s, u) => s + u.y, 0) / ground.length] : SPAWN;
    // --- squad focus target: weakest valuable enemy near the squad (drones only for AA-capable squads) ---
    const kindValue = { artillery: 30, missile: 30, mbt: 26, apc: 16, engineer: 16, scout: 12, drone: 10 };
    let primary = null, primaryScore = -1e9;
    for (const c of contacts) {
      const d = tiles(dist(centroid[0], centroid[1], c.x, c.y));
      let s = (kindValue[c.kind] ?? 10) + (1 - c.hpFrac / FP) * 55 - d * 0.55;
      if (c.hpFrac <= FP / 4) s += 25; // finish kills
      if (s > primaryScore) { primaryScore = s; primary = c; }
    }
    // --- objective assignment ---
    const objs = o.objectives || OBJS;
    const centreIdx = objs.findIndex(isCentre);
    const flankIdx = objs.map((_, i) => i).filter(i => i !== centreIdx)
      .sort((a, b) => dist(SPAWN[0], SPAWN[1], objs[a].x, objs[a].y) - dist(SPAWN[0], SPAWN[1], objs[b].x, objs[b].y));
    const nearFlank = flankIdx.length ? flankIdx[0] : -1, farFlank = flankIdx.length > 1 ? flankIdx[1] : -1;
    const centre = centreIdx >= 0 ? objs[centreIdx] : null;
    const centreOpens = (R.objectives && R.objectives.centreOpensAt) || 500;
    const enemyNearCentre = centre ? contacts.some(c => !R.units[c.kind].air && dist(c.x, c.y, centre.x, centre.y) < centre.radius + FP * 14) : false;
    const weHoldCentre = centre && centre.owner === SIDE && centre.state === "held";
    const scoreLead = o.score[SIDE] - o.score[1 - SIDE];
    const remaining = Math.max(0, R.maxTicks - tick);
    const totalWeight = objs.reduce((s, x) => s + x.weight, 0) || 1;
    const safeLead = scoreLead > remaining * totalWeight * 0.75 && tick > 1200;
    const desperate = scoreLead < -remaining * totalWeight * 0.45 && tick > 1200;
    // who goes where (ground units, heaviest first for centre, fastest for flank)
    const bySpeed = ground.slice().sort((a, b) => R.units[b.kind].maxSpeed - R.units[a.kind].maxSpeed);
    const assign = new Map(); // unit id -> objective index
    const fighters = ground.filter(u => u.kind !== "artillery" && u.kind !== "missile");
    const flankUnit = bySpeed.find(u => fighters.includes(u) && u.kind !== "mbt") || (fighters.length >= 3 ? fighters[fighters.length - 1] : null);
    for (const u of ground) {
      if (u.kind === "artillery" || u.kind === "missile") continue;
      let idx = centreIdx;
      if (flankUnit && u.id === flankUnit.id && nearFlank >= 0) {
        const nf = objs[nearFlank];
        const flankHeldByUs = nf.owner === SIDE && nf.state === "held";
        // v4: concentrate on centre first. v3 split 2v3 at centre in mirror matches and lost
        // the centre fight before the flank unit arrived. Take the flank only once centre is
        // held and uncontested, the enemy ground force is broken, or we are safely ahead.
        const enemyGround = contacts.filter(c => !R.units[c.kind].air).length;
        const centreSecure = weHoldCentre && !enemyNearCentre && tick > centreOpens + 300;
        const takeFlank = centreSecure || safeLead || (tick > 900 && enemyGround === 0 && weHoldCentre) ||
          (u.kind === "apc" && centreSecure);
        idx = takeFlank ? nearFlank : centreIdx;
        if (flankHeldByUs && tick > centreOpens + 600 && weHoldCentre && !contacts.length && farFlank >= 0 && nf.weight <= 1) idx = farFlank;
      }
      if (idx < 0) idx = nearFlank;
      assign.set(u.id, idx);
    }
    // slot offsets inside an objective: spread laterally, slightly toward our spawn
    const slotFor = (u, idx) => {
      const ob = objs[idx]; if (!ob) return [W * FP / 2, H * FP / 2];
      const mates = ground.filter(x => assign.get(x.id) === idx);
      const k = Math.max(0, mates.findIndex(x => x.id === u.id)), n = Math.max(1, mates.length);
      const toEnemy = angleTo(ob.x, ob.y, ESPAWN[0], ESPAWN[1]) / FULL * 2 * Math.PI;
      const back = u.kind === "apc" ? 0 : FP * 1.6;
      const lat = (k - (n - 1) / 2) * FP * 3.6;
      let x = ob.x - Math.cos(toEnemy) * back - Math.sin(toEnemy) * lat;
      let y = ob.y - Math.sin(toEnemy) * back + Math.cos(toEnemy) * lat;
      const d = dist(ob.x, ob.y, x, y), maxR = Math.max(FP, ob.radius - FP * 1.2);
      if (d > maxR) { x = ob.x + (x - ob.x) / d * maxR; y = ob.y + (y - ob.y) / d * maxR; }
      if (!pointPass(x, y)) { x = ob.x; y = ob.y; }
      return [Math.round(x), Math.round(y)];
    };

    const orders = [];
    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = R.units[u.kind], gun = spec.gun;
      const order = { id: u.id, throttle: 0, steer: 0 };
      let st = unitState.get(u.id);
      if (!st) { st = { blockedUntil: 0, mineCd: 0, smokeCd: 0 }; unitState.set(u.id, st); }
      if (u.blocked && o.canMove) st.blockedUntil = Math.max(st.blockedUntil, tick + 10);
      const hpFrac = u.hp / u.maxHp;
      // nearest threats
      let nearest = null, nearestD = Infinity, nearestHeavy = null, nearestHeavyD = Infinity;
      for (const c of contacts) {
        const d = dist(u.x, u.y, c.x, c.y);
        if (d < nearestD) { nearestD = d; nearest = c; }
        if ((c.kind === "mbt" || c.kind === "missile" || c.kind === "artillery") && d < nearestHeavyD) { nearestHeavyD = d; nearestHeavy = c; }
      }
      // incoming artillery dodge
      let dodge = null;
      for (const inc of o.incoming || []) if (dist(u.x, u.y, inc.x, inc.y) < FP * 5) dodge = inc;
      // ---------- desired position ----------
      let goal = null, field = null, reverse = false, faceAngle = null, speedFrac = 1, arrive = true, holdPosition = false;
      const myObjIdx = assign.get(u.id);
      const retreatHp = desperate ? 0.10 : 0.22;
      const mustRetreat = hpFrac < retreatHp && nearest && nearestD < FP * 26 && !safeLead;
      // v3: resupply before the gun is dry — an empty MBT that can see an enemy used to stay
      // in place forever (ammoOut required no contact at all). Retreat when empty unless the
      // enemy is close enough that turning away is worse, or when nearly dry with no contact.
      const ammoOut = (u.kind === "mbt" || u.kind === "artillery" || u.kind === "missile") &&
        ((u.ammo === 0 && (!nearest || nearestD > FP * 18)) || (u.ammo > 0 && u.ammo <= 2 && !nearest));
      if (u.kind === "drone") {
        // spotter: hover toward enemy side of centre / last contact, stay out of AA range
        let ax = centre ? centre.x : ESPAWN[0], ay = centre ? centre.y : ESPAWN[1];
        if (primary) { ax = primary.x; ay = primary.y; }
        else if (tick - lastSeenTick > 300) { ax = ESPAWN[0] * 0.55 + (centre ? centre.x : 0) * 0.45; ay = ESPAWN[1] * 0.55 + (centre ? centre.y : 0) * 0.45; }
        const d = dist(u.x, u.y, ax, ay), want = FP * 24;
        const ang = angleTo(ax, ay, u.x, u.y) / FULL * 2 * Math.PI;
        const orbit = tick / 240 + u.id;
        goal = [Math.round(ax + Math.cos(ang + Math.sin(orbit) * 0.5) * want), Math.round(ay + Math.sin(ang + Math.sin(orbit) * 0.5) * want)];
        if (nearest && nearestD < FP * 21 && R.units[nearest.kind].gun && R.units[nearest.kind].gun.antiAir) goal = [u.x * 2 - nearest.x, u.y * 2 - nearest.y];
        arrive = false;
      } else if (mustRetreat || ammoOut) {
        goal = SPAWN; field = SPAWN_FIELD; speedFrac = 1;
        if (nearest && nearestD < FP * 14) { reverse = true; faceAngle = angleTo(u.x, u.y, nearest.x, nearest.y); goal = [u.x - Math.cos(faceAngle / FULL * 2 * Math.PI) * FP * 8, u.y - Math.sin(faceAngle / FULL * 2 * Math.PI) * FP * 8]; field = null; }
      } else if (u.kind === "artillery" || u.kind === "missile") {
        // back-line: behind the centre objective toward spawn, inside weapon range of the fight
        const anchor = centre || objs[nearFlank] || { x: W * FP / 2, y: H * FP / 2 };
        const backDist = u.kind === "artillery" ? FP * 26 : FP * 20;
        const ang = angleTo(anchor.x, anchor.y, SPAWN[0], SPAWN[1]) / FULL * 2 * Math.PI;
        goal = [Math.round(anchor.x + Math.cos(ang) * backDist), Math.round(anchor.y + Math.sin(ang) * backDist)];
        if (!pointPass(goal[0], goal[1])) goal = SPAWN;
        field = centreIdx >= 0 ? (FIELDS[centreIdx] || null) : SPAWN_FIELD;
        if (nearest && nearestD < FP * (u.kind === "artillery" ? 17 : 21)) {
          goal = [u.x * 2 - nearest.x, u.y * 2 - nearest.y]; field = null; reverse = nearestD < FP * 10;
          faceAngle = angleTo(u.x, u.y, nearest.x, nearest.y);
        } else if (primary && u.kind === "missile") {
          // standoff band 30-38 tiles: inside missile range (40), outside MBT range (30)
          const pd = dist(u.x, u.y, primary.x, primary.y);
          if (pd > FP * 38) { goal = [primary.x, primary.y]; field = null; arrive = false; }
          else if (pd < FP * 29) {
            const ang = angleTo(primary.x, primary.y, u.x, u.y) / FULL * 2 * Math.PI;
            goal = [Math.round(primary.x + Math.cos(ang) * FP * 34), Math.round(primary.y + Math.sin(ang) * FP * 34)];
            field = null; reverse = pd < FP * 16; faceAngle = angleTo(u.x, u.y, primary.x, primary.y);
          } else { goal = [u.x, u.y]; field = null; holdPosition = true; faceAngle = angleTo(u.x, u.y, primary.x, primary.y); }
        }
      } else {
        // frontline / capture unit
        const idx = myObjIdx >= 0 ? myObjIdx : centreIdx;
        if (idx >= 0 && objs[idx]) { goal = slotFor(u, idx); field = FIELDS[idx] || null; }
        else { goal = [W * FP / 2, H * FP / 2]; }
        // combat positioning around the focus target, without abandoning a contested objective we must contest
        const ob = idx >= 0 ? objs[idx] : null;
        const mustContest = ob && dist(u.x, u.y, ob.x, ob.y) < ob.radius + FP * 3 && ob.owner !== SIDE;
        if (primary && !R.units[primary.kind].air) {
          const pd = dist(u.x, u.y, primary.x, primary.y);
          const ideal = u.kind === "mbt" ? FP * 23 : u.kind === "apc" ? FP * 11.5 : u.kind === "scout" ? FP * 15 : FP * 9;
          if (pd < ideal - FP * 4 && !mustContest) {
            // back off facing the threat (front armour), reverse if close
            const ang = angleTo(primary.x, primary.y, u.x, u.y) / FULL * 2 * Math.PI;
            goal = [Math.round(primary.x + Math.cos(ang) * ideal), Math.round(primary.y + Math.sin(ang) * ideal)];
            field = null; reverse = pd < FP * 13; faceAngle = angleTo(u.x, u.y, primary.x, primary.y);
          } else if (pd > (gun.maxRange || FP * 18) * 0.95 && pd < FP * 42 && (desperate || !ob || ob.owner === SIDE || tick > centreOpens)) {
            // close to firing range, but not suicidally into multiple heavies alone
            const heaviesNear = contacts.filter(c => c.kind === "mbt" && dist(c.x, c.y, primary.x, primary.y) < FP * 16).length;
            const alliesNear = ground.filter(a => dist(a.x, a.y, u.x, u.y) < FP * 18).length;
            if (heaviesNear <= alliesNear || desperate) { goal = [primary.x, primary.y]; field = null; arrive = false; }
          } else if (pd <= (gun.maxRange || FP * 18) && losClear(u, primary.x, primary.y, o.smokes)) {
            holdPosition = true; // in range with a shot: stay, face threat, halt-fire cycle below
            faceAngle = angleTo(u.x, u.y, nearestHeavy ? nearestHeavy.x : primary.x, nearestHeavy ? nearestHeavy.y : primary.y);
            goal = [u.x, u.y];
          }
        }
        if (u.kind === "scout" && nearestHeavy && nearestHeavyD < FP * 15) {
          goal = [u.x * 2 - nearestHeavy.x, u.y * 2 - nearestHeavy.y]; field = null; arrive = false;
        }
      }
      // separation from allies (avoid deadlock / friendly-fire lanes)
      if (goal && !R.units[u.kind].air) {
        for (const a of ground) {
          if (a.id === u.id) continue;
          const d = dist(u.x, u.y, a.x, a.y);
          if (d > 0 && d < FP * 2.4) { goal = [goal[0] + (u.x - a.x) / d * FP * 1.6, goal[1] + (u.y - a.y) / d * FP * 1.6]; }
        }
      }
      // ---------- weapons ----------
      let firing = false, wantHalt = false;
      const pickTarget = () => {
        // primary if shootable, else best shootable contact
        const cands = contacts.slice().sort((a, b) => (b === primary) - (a === primary));
        for (const c of cands) {
          const d = dist(u.x, u.y, c.x, c.y);
          if (gun.mode === "direct") {
            if (R.units[c.kind].air && !gun.antiAir) continue;
            if (d > gun.maxRange * 0.99) continue;
            if (u.kind === "scout" || u.kind === "apc") {
              // light guns barely scratch MBT front armour: only side/rear, or a nearly-dead MBT, or nothing else
              if (c.kind === "mbt" && c.hpFrac > FP / 5) {
                const facing = Math.abs(angDiff(c.heading, angleTo(c.x, c.y, u.x, u.y)));
                if (facing < 700) continue;
              }
            }
            if (!losClear(u, c.x, c.y, o.smokes)) continue;
            if (laneBlockedByAlly(u, c.x, c.y, allies)) continue;
            return c;
          } else if (gun.mode === "indirect") {
            if (d < gun.minRange * 1.05 || d > gun.maxRange * 0.97) continue;
            return c;
          }
        }
        return null;
      };
      const target = (gun.mode === "direct" || gun.mode === "indirect") ? pickTarget() : null;
      if (u.kind === "missile") {
        // sticky target: switching targets resets the 50-tick lock, so keep the locked one
        let mt = contacts.find(c => c.id === stickyTarget && !R.units[c.kind].air) || null;
        if (!mt || (primary && primary.hpFrac <= FP / 5 && primary.id !== mt.id)) mt = primary && !R.units[primary.kind].air ? primary : contacts.find(c => !R.units[c.kind].air) || primary;
        if (mt) stickyTarget = mt.id;
        if (mt) {
          order.target = mt.id;
          order.aimAt = [mt.x, mt.y];
          const d = dist(u.x, u.y, mt.x, mt.y);
          if (u.reload === 0 && u.ammo !== 0 && (u.lockTicks || 0) >= (gun.lockTicks || 50) && d >= gun.minRange && d <= gun.maxRange) { order.fire = true; firing = true; }
        }
      } else if (target && gun.mode === "direct") {
        const m = memory.get(target.id);
        const d = dist(u.x, u.y, target.x, target.y);
        const flight = gun.shellSpeed > 0 ? d / gun.shellSpeed : 0;
        let ax = target.x + (m ? m.vx * flight : 0), ay = target.y + (m ? m.vy * flight : 0);
        ax = Math.round(ax); ay = Math.round(ay);
        order.aimAt = [ax, ay];
        const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, ax, ay))) <= Math.max(4, gun.aimTolerance * 0.95);
        const speedFracNow = Math.abs(u.speed) / Math.max(1, spec.maxSpeed);
        const dispersionRisk = (gun.moveDispersion || 0) * speedFracNow * tiles(d) / 4096 * 2 * Math.PI; // tiles of spread
        if (u.reload === 0 && u.ammo !== 0 && aimed) {
          if (dispersionRisk > 1.0 && d > FP * 13 && !dodge) wantHalt = true; // brake first, shoot straight
          else { order.fire = [ax, ay]; firing = true; }
        }
        // no pre-braking: mirror tests showed holding position already gives dispersion-free shots,
        // and braking early only surrendered position. wantHalt above covers full-speed long shots.
        if (holdPosition) faceAngle = angleTo(u.x, u.y, nearestHeavy ? nearestHeavy.x : target.x, nearestHeavy ? nearestHeavy.y : target.y);
      } else if (target && gun.mode === "indirect") {
        const m = memory.get(target.id);
        const d = dist(u.x, u.y, target.x, target.y);
        const flightTicks = 40 + tiles(d); // 2 s + 0.05 s/tile
        let ax = Math.round(target.x + (m ? m.vx * flightTicks : 0)), ay = Math.round(target.y + (m ? m.vy * flightTicks : 0));
        order.aimAt = [ax, ay];
        const allyNearAim = allies.some(a => a.id !== u.id && dist(a.x, a.y, ax, ay) < FP * 4.2);
        const worthwhile = target.kind === "mbt" || target.kind === "artillery" || target.kind === "missile" || target.hpFrac < FP * 0.6 ||
          contacts.filter(c => dist(c.x, c.y, ax, ay) < FP * 3).length >= 2;
        if (u.reload === 0 && u.ammo !== 0 && !allyNearAim && worthwhile) { order.fire = [ax, ay]; firing = true; }
      }
      // secondary MG (engineer / artillery): anti-air + close light targets
      if (!firing && spec.secondary && u.reload2 === 0) {
        let best = null, bd = Infinity;
        for (const c of contacts) {
          const d = dist(u.x, u.y, c.x, c.y);
          if (d <= spec.secondary.maxRange * 0.98 && d < bd && losClear(u, c.x, c.y, o.smokes) && !laneBlockedByAlly(u, c.x, c.y, allies)) { bd = d; best = c; }
        }
        if (best) {
          if (u.kind === "engineer") {
            faceAngle = angleTo(u.x, u.y, best.x, best.y);
            if (Math.abs(angDiff(u.heading, faceAngle)) <= 90) { order.fire = true; firing = true; }
          } else {
            order.aimAt = [best.x, best.y];
            if (Math.abs(angDiff(u.turret, angleTo(u.x, u.y, best.x, best.y))) <= spec.secondary.aimTolerance) { order.fire = true; firing = true; }
          }
        }
      }
      // engineer abilities: mine objective approaches, smoke when hurt & seen
      if (u.kind === "engineer" && o.canMove) {
        const ob = myObjIdx >= 0 ? objs[myObjIdx] : centre;
        if (u.charges && u.charges.mine > 0 && tick > st.mineCd && ob && dist(u.x, u.y, ob.x, ob.y) < ob.radius + FP * 2 && (!nearest || nearestD > FP * 13)) {
          order.ability = "mine"; st.mineCd = tick + 160;
        } else if (u.charges && u.charges.smoke > 0 && tick > st.smokeCd && nearest && nearestD < FP * 20 && (hpFrac < 0.45 || ground.some(a => a.hp / a.maxHp < 0.35 && dist(a.x, a.y, u.x, u.y) < FP * 7))) {
          order.ability = "smoke"; st.smokeCd = tick + 320;
        }
      }
      // ---------- movement execution ----------
      if (!o.canMove) { delete order.throttle; delete order.steer; } // any move order during startup is refused
      else if (dodge && !R.units[u.kind].air) {
        const ang = angleTo(dodge.x, dodge.y, u.x, u.y) / FULL * 2 * Math.PI + Math.PI / 2;
        drive(order, u, u.x + Math.cos(ang) * FP * 7, u.y + Math.sin(ang) * FP * 7, { direct: true, arrive: false });
      } else if (tick < st.blockedUntil && !R.units[u.kind].air) {
        order.throttle = -FP; order.steer = (u.id % 2 ? FP : -FP);
      } else if (firing || wantHalt) {
        order.throttle = 0; order.steer = 0; // zero steer on the firing tick: steering adds dispersion
      } else if (holdPosition) {
        // stay put, hull facing the threat (front armour); creep only if badly out of slot
        if (faceAngle !== null) {
          const diff = angDiff(u.heading, faceAngle);
          order.steer = Math.abs(diff) > 60 ? clamp(Math.round(diff / Math.max(1, spec.turnRate) * FP), -FP, FP) : 0;
        }
        order.throttle = 0;
      } else if (goal) {
        const dGoal = dist(u.x, u.y, goal[0], goal[1]);
        if (dGoal < FP * 0.9 && arrive) {
          order.throttle = 0;
          if (faceAngle !== null) { const diff = angDiff(u.heading, faceAngle); order.steer = Math.abs(diff) > 60 ? clamp(Math.round(diff / Math.max(1, spec.turnRate) * FP), -FP, FP) : 0; }
          else if (centre && myObjIdx === centreIdx) { const diff = angDiff(u.heading, angleTo(u.x, u.y, ESPAWN[0], ESPAWN[1])); order.steer = Math.abs(diff) > 60 ? clamp(Math.round(diff / Math.max(1, spec.turnRate) * FP), -FP, FP) : 0; }
        } else {
          drive(order, u, goal[0], goal[1], { field, reverse, faceAngle: reverse ? faceAngle : null, speedFrac, arrive, direct: R.units[u.kind].air });
        }
      }
      if (order.throttle !== undefined) order.throttle = clamp(Math.round(order.throttle || 0), -FP, FP);
      if (order.steer !== undefined) order.steer = clamp(Math.round(order.steer || 0), -FP, FP);
      orders.push(order);
    }
    return { units: orders };
  },
};
