// `node smoke.js` -- runs the page's own script against a stub DOM, checks what
// it draws, and times each interaction. The algebra and the router have their
// own check (`node redstoner.js --check`); this one covers the page.
//
// It reads redstoner.html and runs its inline script, so it cannot drift from
// what ships. The script and the assertions share one function scope, which is
// how the assertions can see the page's own state (n, on, lev, draw, flip).
const fs = require("fs"), path = require("path");
const lib = require("./redstoner.js");
for (const k of Object.keys(lib)) globalThis[k] = lib[k];

const el = () => ({ innerHTML: "", textContent: "", children: [], dataset: {},
  classList: { add() {} }, style: {}, append(c) { this.children.push(c); },
  setAttribute() {}, onclick: null, addEventListener() {}, getAttribute: () => null });
const nodes = {};
globalThis.document = { getElementById: (id) => (nodes[id] = nodes[id] || el()),
                        createElement: el };
globalThis.requestAnimationFrame = (f) => (f(), 1);
globalThis.cancelAnimationFrame = () => {};
globalThis.location = { hash: "" };
globalThis.navigator = { clipboard: { writeText() {} } };
globalThis.window = globalThis;
globalThis.nodes = nodes;

const page = fs.readFileSync(path.join(__dirname, "redstoner.html"), "utf8");
const tail = page.split('<script src="redstoner.js"></script>')[1];
const script = tail.slice(tail.indexOf("<script>") + 8, tail.lastIndexOf("</script>"));

const assertions = [
  'const ms = (t) => (performance.now() - t).toFixed(1);',
  'if (!nodes.out.innerHTML.includes("never on")) throw new Error("empty table should say so");',
  'if (selfCheck) throw new Error("startup self-check failed: " + selfCheck);',
  'console.log("empty table + startup self-check: ok");',
  'const must = ["<svg", "OUT =", String.fromCharCode(99,108,97,115,115,61,34) + "case", "OUT</text>"];',
  'for (const N of [2, 3, 4, 5]) {',
  '  n = N;',
  '  on = new Set([1, 7, 8, 14].filter((m) => m < 2 ** N));',
  '  lev = new Set(["A"]);',
  '  let t = performance.now();',
  '  draw();',
  '  const first = ms(t);',
  '  const html = nodes.out.innerHTML;',
  '  for (const m of must) if (!html.includes(m)) throw new Error("missing " + m + " at n=" + N);',
  '  const wide = route(build([...on], N), N).gates.some((g) => g.pipe);',
  '  const has = (c) => html.includes(String.fromCharCode(99,108,97,115,115,61,34) + c);',
  '  if (wide && !has("bar")) throw new Error("wide gate drew no bar, n=" + N);',
  '  if (wide && !has("rep")) throw new Error("wide gate drew no repeater, n=" + N);',
  '  t = performance.now();',
  '  flip("A");',
  '  console.log("n=" + N + ": first draw " + first + " ms, lever flip " + ms(t) + " ms");',
  '}',
  // the nastiest thing the UI can be asked for: 5 inputs, 16 terms
  'n = 5; on = new Set([0,3,5,6,9,10,12,15,17,18,20,23,24,27,29,30]);',
  'let t = performance.now(); draw(); const worst = ms(t);',
  't = performance.now(); flip("C"); const lever = ms(t);',
  't = performance.now(); on.add(1); draw(); const edit = ms(t);',
  'console.log("worst (5 vars, 16 terms): first " + worst + " ms, lever " + lever',
  '  + " ms, edit " + edit + " ms");',
  'console.log("smoke ok");',
].join("\n");

new Function(script + "\n" + assertions)();
