// Truth table -> minimal SOP -> redstone torch netlist.
//
// Redstone has one primitive: a torch on a block, which outputs 0 when the dust
// line feeding that block is powered. One input = NOT, several = NOR. So
//     A AND B = NOR(NOT A, NOT B)   3 torches
//     A OR  B = merge the dust        0 torches   (OR is free)
// Minimal sum-of-products therefore maps straight onto hardware.
//
// Single source of truth for the algebra: the overlay renders this, `node
// redstoner.js --check` tests it.

const NAMES = "ABCDE";

const bits = (m, n) => m.toString(2).padStart(n, "0");

function combine(a, b) {
  const d = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d.push(i);
  if (d.length === 1 && a[d[0]] !== "-" && b[d[0]] !== "-")
    return a.slice(0, d[0]) + "-" + a.slice(d[0] + 1);
  return null;
}

function primeImplicants(mins, n) {
  let terms = new Set(mins.map((m) => bits(m, n)));
  const out = new Set();
  while (terms.size) {
    const nxt = new Set(), used = new Set(), tl = [...terms].sort();
    for (let i = 0; i < tl.length; i++)
      for (let j = i + 1; j < tl.length; j++) {
        const c = combine(tl[i], tl[j]);
        if (c) { nxt.add(c); used.add(tl[i]); used.add(tl[j]); }
      }
    for (const t of terms) if (!used.has(t)) out.add(t);
    terms = nxt;
  }
  return [...out];
}

const covers = (p, m, n) => [...p].every((c, i) => c === "-" || c === bits(m, n)[i]);

function minimalSop(mins, n) {
  if (!mins.length) return [];
  const P = primeImplicants(mins, n);
  const cov = new Map(P.map((p) => [p, new Set(mins.filter((m) => covers(p, m, n)))]));
  const chosen = [];
  for (const m of [...mins].sort((a, b) => a - b)) {     // essential implicants
    const own = P.filter((p) => cov.get(p).has(m));
    if (own.length === 1 && !chosen.includes(own[0])) chosen.push(own[0]);
  }
  const left = new Set(mins);
  for (const p of chosen) for (const m of cov.get(p)) left.delete(m);
  while (left.size) {                    // ponytail: greedy cover, not Petrick.
    let best = null, bn = -1;            // off-optimal only for >=5 vars, rarely.
    for (const p of P) {
      if (chosen.includes(p)) continue;
      let k = 0;
      for (const m of cov.get(p)) if (left.has(m)) k++;
      if (k > bn) { bn = k; best = p; }
    }
    chosen.push(best);
    for (const m of cov.get(best)) left.delete(m);
  }
  const dashes = (t) => [...t].filter((c) => c === "-").length;
  return chosen.sort((a, b) => dashes(a) - dashes(b) || a.localeCompare(b));
}

const expr = (t) =>
  [...t].map((b, i) => (b === "-" ? null : (b === "1" ? "" : "!") + NAMES[i]))
        .filter(Boolean).join(" & ") || "1";

function build(mins, n) {
  const terms = minimalSop(mins, n);
  if (!terms.length) return { kind: "zero" };
  if (terms.length === 1 && ![...terms[0]].some((c) => c !== "-")) return { kind: "one" };

  const inv = new Set(), outs = [], rows = [];
  let depth = 0;
  terms.forEach((t, k) => {
    const lits = [...t].map((b, i) => [i, b]).filter(([, b]) => b !== "-");
    if (lits.length === 1) {
      const [i, b] = lits[0];
      if (b === "1") outs.push(NAMES[i]);            // already the signal we want
      else { inv.add(i); outs.push("n" + NAMES[i]); depth = Math.max(depth, 1); }
      return;                                        // the shared inverter IS the term
    }
    const norIn = lits.map(([i, b]) => {
      if (b === "1") { inv.add(i); return "n" + NAMES[i]; }
      return NAMES[i];
    });
    rows.push({ name: "t" + (k + 1), norIn, expr: expr(t) });
    outs.push("t" + (k + 1));
    depth = Math.max(depth, 1 + (norIn.some((s) => s[0] === "n") ? 1 : 0));
  });

  return {
    kind: "sop", terms, expr: terms.map(expr).join("  |  "),
    inv: [...inv].sort((a, b) => a - b).map((i) => NAMES[i]),
    rows, outs, torches: inv.size + rows.length, depth,
  };
}

// Power of every signal for one input word. A torch is lit when its block is
// unpowered, so !v is lit while v is down, and each NOR follows from there.
function power(c, on) {
  const pw = { OUT: c.kind === "one" };
  if (c.kind !== "sop") return pw;
  for (const v of NAMES) { pw[v] = on.has(v); pw["n" + v] = !on.has(v); }
  c.rows.forEach((r) => { pw[r.name] = !r.norIn.some((s) => pw[s]); });
  pw.OUT = c.outs.some((o) => pw[o]);
  return pw;
}

// Column and row order that crosses least.
//
// A row runs from its leftmost tap east to its torch, so it crosses every bus
// that is (a) right of that tap, (b) not one it reads, and (c) still alive --
// a bus stops at its last tap, so a row below that point crosses nothing.
// Both orders are therefore free variables: v and !v stay paired (an inverter
// reads its own bus, and a split pair would drag that feed line across others),
// so with <=5 inputs the column order is just a permutation of <=5 units --
// small enough to try them all -- and rows get sorted rightmost-first, then
// hill-climbed on swaps.
function plan(c, n) {
  const want = new Set();
  c.rows.forEach((r) => r.norIn.forEach((sig) => want.add(sig)));
  c.outs.forEach((o) => { if (!/^t\d+$/.test(o)) want.add(o); });
  const unit = NAMES.slice(0, n).split("").map((v) =>
    want.has("n" + v) ? [{ id: v, label: v, lever: true },
                         { id: "n" + v, label: "!" + v, src: v }]
                      : [{ id: v, label: v, lever: true }]);
  const tapsOf = (o) => {
    const r = c.rows.find((x) => x.name === o);
    return r ? r.norIn : [o];
  };

  const hopsOf = (bus, order) => {
    const col = new Map(bus.map((b, i) => [b.id, i]));
    const last = new Map();                       // last row index that reads a bus
    order.forEach((o, j) => tapsOf(o).forEach((sig) => last.set(sig, j)));
    let hops = 0;
    order.forEach((o, j) => {
      const taps = tapsOf(o), cols = taps.map((t) => col.get(t));
      const from = Math.min(...cols);
      for (const b of bus)
        if (col.get(b.id) > from && !taps.includes(b.id) && last.get(b.id) > j) hops++;
    });
    return hops;
  };

  const climb = c.outs.length <= 8;               // a big circuit pays more than this wins
  const rowOrder = (bus) => {                     // rightmost rows first, then climb
    const col = new Map(bus.map((b, i) => [b.id, i]));
    const key = (o) => Math.max(...tapsOf(o).map((t) => col.get(t)));
    const order = [...c.outs].sort((a, b) => key(b) - key(a));
    for (let pass = 0; climb && pass < 4; pass++)
      for (let i = 0; i < order.length - 1; i++) {
        const swap = order.slice();
        [swap[i], swap[i + 1]] = [swap[i + 1], swap[i]];
        if (hopsOf(bus, swap) < hopsOf(bus, order)) order.splice(0, order.length, ...swap);
      }
    return order;
  };

  const perms = (xs) => xs.length <= 1 ? [xs]
    : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r]));

  let best = null;
  for (const u of perms(unit)) {
    const bus = u.flat(), order = rowOrder(bus), hops = hopsOf(bus, order);
    if (!best || hops < best.hops) best = { bus, order, hops };
  }
  return best;
}

// Place and route the circuit on a block grid.
//
// Dust is bidirectional: two signals that touch become ONE wire. So a gate's
// inputs may NOT share a collector line -- that would short the buses feeding
// it, and every other gate reading one of them would see the others too. Each
// input therefore gets its own wire terminating against the gate block (dust
// pointing into a block powers it), and no two different signals may ever be
// orthogonally adjacent. Diagonals are safe: dust does not connect diagonally.
//
// One row per input variable, gates stacked on their left edge:
//
//     A  ------------------------|>|
//       '-[#T]- !A ---------------|>|-- t1 -O---- OUT
//     B  ------------------------|>|
//       '-[#T]- !B ---------------|>|
//
// A runs the length of its own line; !A starts under it, east of the inverter
// that makes it, and runs the rest of the way. Two lines, never one wire -- the
// block and torch between them are what separate them. Both run full length, so
// every gate taps the signal it wants by going straight east: that is what keeps
// the wires readable, and what stops them fighting over lanes.
//
// A term takes its inputs on its own left edge: each arrives through a
// repeater into one shared bar, and the bar powers the block whose torch is the
// single output. The repeaters are what make that legal: dust touching dust is
// one wire, so without them the bar would short every input together and
// back-drive the buses. They cost a tick, and buy a gate with any number of
// inputs instead of the three faces a bare block has. A 1-input term skips it --
// nothing to short against.
//
// Wires are routed by Dijkstra over the cells: a step costs 1, a turn 2, and
// crossing another wire 10. So a wire prefers to go round, takes a crossing when
// going round is worse, and comes out mostly straight -- which is the point,
// since a diagram is only useful if the eye can follow a wire from end to end.
// A crossing is drawn as a hop and counted: in game it needs a crossover gadget
// on a second layer, which is also why it is priced so far above a turn.
//
// ponytail: the crossing model is a footprint of three cells -- ramp, cross,
// ramp -- with the crossed cell exempt from the touching rule. Good
// enough to place and count them; the gadget itself is the builder's business.
let memo = null;                                    // one entry: the circuit on screen

function route(c, n) {
  if (c.kind !== "sop") return null;
  const key = n + "|" + c.terms.join(",");          // levers never change the layout
  if (memo && memo.key === key) return memo.val;
  memo = { key, val: routeAll(c, n) };
  return memo.val;
}

function routeAll(c, n) {
  const p = plan(c, n);
  let best = null;
  for (const order of [p.order, [...p.order].reverse()])
    for (const rgap of [6, 8])            // line spacing: !A sits 3 under A, so 6 is the floor
      for (const band of [7, 5])          // width of each gate's band
        for (const outFirst of [true, false]) {
          const m = routeOnce(c, n, p.bus, order, rgap, band, outFirst);
          if (!best || m.hops < best.hops) best = m;   // ties keep the roomier layout
          if (best.hops === 0) return best;
        }
  return best;
}

function routeOnce(c, n, planBus, order, rgap, band, outFirst) {
  const vars = planBus.filter((b) => !b.src).map((b, i) => ({
    v: b.id, inv: planBus.some((o) => o.src === b.id),
    row: 1 + rgap * i, nrow: 4 + rgap * i,            // A's line, and !A's under it
  }));
  const IB = 4, BE = 9;                               // inverter column, where the lines start east
  const rowOf = {};
  vars.forEach((v) => { rowOf[v.v] = v.row; rowOf["n" + v.v] = v.inv ? v.nrow : v.row; });

  const tapsOf = (o) => { const r = c.rows.find((x) => x.name === o); return r ? r.norIn : [o]; };
  const BAND = Math.max(...vars.map((v) => v.nrow)) + 3;   // the output line, below every bus
  const gates = order.map((o, j) => {
    const sigs = tapsOf(o);
    const row = c.rows.find((r) => r.name === o);
    const rp = BE + 3 + j * band;
    // A repeater sits one row below the bus it reads, so the bus itself runs on
    // east unbroken -- nothing to jog around, which is what keeps wires straight.
    const feeds = sigs.map((sg) => ({ sig: sg, row: rowOf[sg] + 1 }));
    return { name: o, label: "t" + (j + 1), sigs, feeds, inputs: [], nor: row,
             expr: row ? row.expr : o, rp, bar: rp + 1, blk: rp + 1, y: BAND,
             top: Math.min(...feeds.map((f) => f.row)), pipe: sigs.length > 1 };
  });
  const CX = BE + 3 + gates.length * band + 1;
  const W = CX + 5, H = BAND + 4;

  // Cells are keyed as one number: the search runs thousands of lookups per wire,
  // and string keys cost more than the search itself.
  const occ = new Map();
  const over = new Set();                             // cells some wire hops across
  const key = (x, y) => x * 1000 + y;
  const get = (x, y) => occ.get(x * 1000 + y);
  const put = (x, y, net) => occ.set(x * 1000 + y, net);
  const nb = (x, y) => [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]];
  const inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H;

  for (const v of vars) {                             // A full length, !A on the line below
    for (let x = 0; x <= BE; x++) put(x, v.row, v.v);
    if (!v.inv) continue;
    for (let y = v.row + 1; y <= v.nrow; y++) put(IB - 1, y, v.v);   // A drops into its inverter
    put(IB, v.nrow, "#");
    for (let x = IB + 1; x <= BE; x++) put(x, v.nrow, "n" + v.v);
  }

  for (const g of gates) {                            // repeaters, bar, block, torch
    if (g.pipe) {
      g.feeds.forEach((f) => put(g.rp, f.row, "#r"));
      for (let y = g.top; y < BAND; y++) put(g.bar, y, "bar:" + g.name);
      g.goals = g.feeds.map((f) => [[g.rp - 1, f.row]]);
      g.skips = new Set(g.feeds.map((f) => key(g.rp, f.row)).concat(key(g.blk, BAND)));
    } else {                                          // a 1-input term: no bar to short
      g.goals = [[[g.bar, BAND - 1]]];
      g.skips = new Set([key(g.blk, BAND)]);
    }
    put(g.blk, BAND, g.nor ? "#" : "#r");
    put(g.bar, BAND + 1, "OUT");                      // its torch, already on the output line
  }
  const first = gates[0].bar;
  for (let x = first; x <= CX + 3; x++) put(x, BAND + 1, "OUT");   // one line, west to east

  const solid = (net) => net === "#" || net === "#r";
  // Only dust merges dust: a block is not a conductor, and diagonals do not
  // connect. `exempt` is the key of the cell being hopped over -- the hop is on
  // another layer there, so touching it is fine. Only that cell: the crossed wire
  // may bend right beside a ramp, and touching it there is a short.
  const open = (x, y, sig, exempt, skips) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    const here = occ.get(x * 1000 + y);
    if (here !== undefined && here !== sig) return false;
    for (let d = 0; d < 4; d++) {
      const nx = x + (d === 0 ? 1 : d === 1 ? -1 : 0), ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
      const o = occ.get(nx * 1000 + ny);
      if (o === undefined || o === sig || nx * 1000 + ny === exempt || o === "#" || o === "#r") continue;
      if (skips.has(nx * 1000 + ny)) continue;
      return false;
    }
    return true;
  };
  const endOk = (x, y, skips) =>                      // a wire's end powers what it faces
    nb(x, y).every(([nx, ny]) => !solid(get(nx, ny)) || skips.has(key(nx, ny)));

  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]], BACK = [1, 0, 3, 2];
  const crossable = (x, y, di) => {                   // a wire we may hop, running across us
    const o = get(x, y);
    if (o === undefined || solid(o) || over.has(key(x, y))) return false;
    const [dx, dy] = DIRS[di];
    if (get(x + dx, y + dy) === o || get(x - dx, y - dy) === o) return false;   // parallel
    return get(x + dy, y + dx) === o || get(x - dy, y - dx) === o;              // across
  };

  // Cheapest wire, crossings priced in. A* with Manhattan distance to the nearest
  // goal: a step costs at least 1, so it never overestimates, and it keeps the
  // search from spilling across the whole grid on every wire.
  const dig = (sig, goals, skips) => {
    const goal = new Set(goals.map(([x, y]) => key(x, y)));
    const h = (x, y) => {
      let best = Infinity;
      for (const [gx, gy] of goals) best = Math.min(best, Math.abs(gx - x) + Math.abs(gy - y));
      return best;
    };
    const dist = new Map(), from = new Map(), added = new Map();
    const heap = [];
    const push = (p, v) => {                          // binary heap, small grids
      heap.push([p, v]);
      for (let i = heap.length - 1; i > 0;) {
        const j = (i - 1) >> 1;
        if (heap[j][0] <= heap[i][0]) break;
        [heap[i], heap[j]] = [heap[j], heap[i]]; i = j;
      }
    };
    const pop = () => {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        for (let i = 0;;) {
          const l = 2 * i + 1, r = l + 1; let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[i], heap[m]] = [heap[m], heap[i]]; i = m;
        }
      }
      return top;
    };
    for (const [k0, net] of occ) {                    // every cell of the net is a start
      if (net !== sig) continue;
      const st = k0 * 8 + 4;
      dist.set(st, 0);
      push(h(Math.floor(k0 / 1000), k0 % 1000), st);
    }
    while (heap.length) {
      const [, st] = pop();
      const d0 = dist.get(st);
      const di = st % 8, cell = (st - di) / 8, x = Math.floor(cell / 1000), y = cell % 1000;
      if (goal.has(cell) && di !== 4) {               // walk the path back
        const cells = [];
        for (let at = st; at !== undefined; at = from.get(at)) {
          const add = added.get(at);
          if (add) cells.unshift(...add);
          else {
            const k = (at - (at % 8)) / 8;
            cells.unshift([Math.floor(k / 1000), k % 1000]);
          }
        }
        return cells;
      }
      for (let dj = 0; dj < 4; dj++) {
        if (di !== 4 && dj === BACK[di]) continue;
        const turn = di === 4 || dj === di ? 0 : 2;
        const [dx, dy] = DIRS[dj];
        const step = [[1, [[x + dx, y + dy]]]];        // plain step
        if (crossable(x + 2 * dx, y + 2 * dy, dj)) {   // or ramp, hop, ramp
          const ex = key(x + 2 * dx, y + 2 * dy);
          if (open(x + dx, y + dy, sig, ex, skips) && open(x + 3 * dx, y + 3 * dy, sig, ex, skips))
            step.push([13, [[x + dx, y + dy], [x + 2 * dx, y + 2 * dy, 1],
                            [x + 3 * dx, y + 3 * dy]]]);
        }
        for (const [cost, cells] of step) {
          const last = cells[cells.length - 1];
          if (cells.length === 1 && !open(last[0], last[1], sig, null, skips)) continue;
          const ns = (last[0] * 1000 + last[1]) * 8 + dj;
          const nd = d0 + cost + turn;
          if (nd >= (dist.get(ns) ?? Infinity)) continue;
          dist.set(ns, nd); from.set(ns, st); added.set(ns, cells);
          push(nd + h(last[0], last[1]), ns);
        }
      }
    }
    return null;
  };

  const lay = (cells, sig) => {                       // commit a routed wire
    let crosses = 0;
    for (const [x, y, cross] of cells) {
      if (cross) { over.add(key(x, y)); crosses++; }
      else put(x, y, sig);
    }
    return crosses;
  };

  let hops = 0;
  const wireIn = (g) => {                             // one wire per input, straight where it can
    g.sigs.forEach((sig, i) => {
      const want = g.goals[i].filter(([x, y]) =>
        open(x, y, sig, null, g.skips) && endOk(x, y, g.skips));
      const cells = want.length ? dig(sig, want, g.skips) : null;
      if (cells) { hops += lay(cells, sig); g.inputs.push({ sig, path: cells }); }
      else { g.inputs.push({ sig, bridged: true }); hops++; }
    });
  };

  const busy = [...gates].sort((a, b) => (b.sigs.length - a.sigs.length) * (outFirst ? 1 : -1));
  busy.forEach(wireIn);

  return { cell: 12, W, H, vars, gates, rowOf, hops, rgap, band, CX,
           cols: { IB, BE, BAND, first },
           // one repeater per input of a wide gate, plus the lone one a direct term needs
           reps: gates.reduce((a, g) => a + (g.pipe ? g.sigs.length : 0) + (g.nor ? 0 : 1), 0),
           occ: [...occ].map(([k, v]) => [Math.floor(k / 1000) + "," + (k % 1000), v]),
           over: [...over].map((k) => Math.floor(k / 1000) + "," + (k % 1000)) };
}

function toText(c) {
  if (c.kind === "zero") return "OUT = never on. No circuit: leave the line unpowered.";
  if (c.kind === "one") return "OUT = always on. No gates: one torch on a block, or a lever.";
  const L = ["OUT = " + c.expr, ""];
  if (c.inv.length) L.push("inverters (shared):", ...c.inv.map((v) => `  n${v} = NOT(${v})`), "");
  if (c.rows.length)
    L.push("term torches:", ...c.rows.map((r) => `  ${r.name} = NOR(${r.norIn.join(", ")})   # ${r.expr}`), "");
  L.push(c.outs.length > 1
    ? `OUT = merge ${c.outs.join(" + ")} into one dust line (OR is free)`
    : `OUT = ${c.outs[0]} straight to the dust line`);
  L.push("", `${c.torches} torches, ${c.terms.length} terms, ${c.depth} redstone ticks`);
  return L.join("\n");
}

function check() {
  const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(m + ": " + JSON.stringify(a)); };
  eq(minimalSop([3], 2), ["11"], "AND");
  eq(minimalSop([1, 2, 3], 2).sort(), ["-1", "1-"], "OR");
  eq(minimalSop([1, 2], 2).sort(), ["01", "10"], "XOR");
  eq(minimalSop([0, 1, 2, 3], 2), ["--"], "constant 1");
  eq(minimalSop([], 2), [], "constant 0");
  eq(minimalSop([3, 5, 6, 7], 3).sort(), ["-11", "1-1", "11-"], "majority");
  // 8 minterms collapse to 2 cubes -- the whole point of minimizing first.
  eq(minimalSop([0, 1, 2, 3, 4, 5, 10, 11], 4).sort(), ["-01-", "0-0-"], "4-var");

  eq(build([3], 2).torches, 3, "AND = 3 torches");
  eq(build([1, 2, 3], 2).torches, 0, "OR is free");
  eq(build([1, 2], 2).torches, 4, "XOR = 4 torches");
  eq(build([], 3).kind, "zero", "zero");
  eq(build([...Array(8).keys()], 3).kind, "one", "one");

  // The circuit must answer the table it came from, for every input word.
  for (const [mins, n] of [[[1, 2], 2], [[1, 2, 3], 2], [[3, 5, 6, 7], 3],
                           [[0, 1, 2, 3, 4, 5, 10, 11], 4], [[0, 7, 9, 14, 15], 4]]) {
    const c = build(mins, n);
    for (let w = 0; w < 2 ** n; w++) {
      const on = new Set([...bits(w, n)].flatMap((b, i) => (b === "1" ? [NAMES[i]] : [])));
      eq(power(c, on).OUT, mins.includes(w), `sim n=${n} word=${bits(w, n)}`);
    }
  }
  // Reordering may never cross more than the natural left-to-right order does.
  for (const [mins, n] of [[[1, 2], 2], [[3, 5, 6, 7], 3], [[1, 7, 8, 14], 4],
                           [[0, 1, 2, 3, 4, 5, 10, 11], 4], [[0, 7, 9, 14, 15], 4]]) {
    const c = build(mins, n), p = plan(c, n);
    eq(p.order.slice().sort(), c.outs.slice().sort(), `plan keeps every term n=${n}`);
    if (p.hops > natural(c, n)) throw new Error(`plan crosses more than natural: n=${n}`);
  }
  // Routing must be electrically legal: no two different signals touching.
  for (const [mins, n] of [[[1, 2], 2], [[1, 2, 3], 2], [[3, 5, 6, 7], 3],
                           [[1, 7, 8, 14], 4], [[0, 7, 9, 14, 15], 4],
                           // these bend a wire right beside the spot where it is hopped
                           [[0, 1, 2, 7, 8, 11, 13, 14], 4], [[1, 2, 5, 6, 7, 8, 9, 11, 14], 4],
                           [[0, 3, 4, 5, 7, 8, 11, 12, 13, 14, 16, 17, 18, 20, 21, 25, 26, 27, 28, 31], 5]]) {
    const m = route(build(mins, n), n), cells = new Map(m.occ);
    const at = (x, y) => cells.get(x + "," + y);
    const over = new Set(m.over);            // a hop: those two wires are on different layers
    for (const [k, net] of m.occ) {
      if (net === "#" || net === "#r" || over.has(k)) continue;
      const [x, y] = k.split(",").map(Number);
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        const o = at(nx, ny);
        if (o === undefined || o === net || o === "#" || o === "#r") continue;
        if (over.has(nx + "," + ny)) continue;
        throw new Error(`short: ${net} touches ${o} at ${nx},${ny} (n=${n})`);
      }
    }
    for (const g of m.gates) {
      eq(g.inputs.length, g.sigs.length, `every input placed n=${n} ${g.name}`);
      // a wide gate feeds repeaters on its edge; a 1-input gate feeds the block itself
      const targets = g.pipe ? g.feeds.map((f) => [g.rp, f.row]) : [[g.blk, m.cols.BAND]];
      for (const i of g.inputs) {
        if (i.bridged) continue;
        const [ex, ey] = i.path[i.path.length - 1];
        if (!targets.some(([tx, ty]) => Math.abs(ex - tx) + Math.abs(ey - ty) === 1))
          throw new Error(`${g.name} input ${i.sig} reaches nothing (n=${n})`);
      }
      if (g.pipe && at(g.bar, m.cols.BAND - 1) !== "bar:" + g.name)
        throw new Error(`${g.name} bar does not reach its block (n=${n})`);
    }
  }
  return "ok";
}

// Hops with columns A,!A,B,!B,... and rows in term order: the baseline to beat.
function natural(c, n) {
  const want = new Set();
  c.rows.forEach((r) => r.norIn.forEach((sig) => want.add(sig)));
  c.outs.forEach((o) => { if (!/^t\d+$/.test(o)) want.add(o); });
  const ids = [];
  for (const v of NAMES.slice(0, n)) { ids.push(v); if (want.has("n" + v)) ids.push("n" + v); }
  const col = new Map(ids.map((id, i) => [id, i]));
  const taps = (o) => { const r = c.rows.find((x) => x.name === o); return r ? r.norIn : [o]; };
  const last = new Map();
  c.outs.forEach((o, j) => taps(o).forEach((sig) => last.set(sig, j)));
  let hops = 0;
  c.outs.forEach((o, j) => {
    const from = Math.min(...taps(o).map((t) => col.get(t)));
    for (const id of ids)
      if (col.get(id) > from && !taps(o).includes(id) && last.get(id) > j) hops++;
  });
  return hops;
}

if (typeof module !== "undefined") module.exports = { build, minimalSop, power, plan, natural, route, toText, check, NAMES, bits };
if (typeof process !== "undefined" && process.argv && process.argv.includes("--check"))
  console.log(check());
