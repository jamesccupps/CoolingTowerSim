// Engine regression test: no dependencies, runs on the simulator page itself.
//
//   node engine_test.js [page.html]      (default: index.html next to this file's parent)
//
// 1. The default plant, both sequences, for a simulated day: the faceplate numbers stay finite and in loose bounds.
// 2. Every slider at its minimum and at its maximum, both sequences: set it, reset the controllers (what the
//    Reset button does to them), run on, and the plant state must stay finite.
// The engine is the code between the "state" and "render" markers, run on its own (it never touches the DOM).
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const page = path.resolve(process.argv[2] || path.join(__dirname, '..', 'index.html'));
const html = fs.readFileSync(page, 'utf8');
const a = html.indexOf('// ================= state =================');
const b = html.indexOf('// ================= render =================');
if (a < 0 || b < a) { console.error(`${page}: engine markers not found`); process.exit(2); }
// The whole page script has to compile, not just the engine (a stray quote in a slider description breaks the page).
// It ends at the first </script> after it, as in a browser (the analytics beacon's tag follows it).
const script_start = html.indexOf('<script>') + 8;
const page_script = html.slice(script_start, html.indexOf('</script>', script_start));
try { new vm.Script(page_script, {filename: 'page'}); } catch (e) { console.error(`FAIL the page script does not compile: ${e.message}`); process.exit(1); }
// The engine code runs verbatim inside a function, its variables plain locals: much faster than a vm context, where every
// global lookup is intercepted. One throwaway context run lists the top-level names; fresh() exposes each of them live.
const code = html.slice(a, b);
const names = vm.createContext({});
new vm.Script(code, {filename: 'engine'}).runInContext(names);
const live = Object.keys(names).map(n => `get ${n}(){return ${n};},set ${n}(v){${n}=v;}`).join(',');
const fresh = new vm.Script(`(function(){${code}\nreturn {${live}};})`, {filename: 'engine'}).runInThisContext();

// Slider definitions: one object literal per line inside the *_SPECS arrays; the engine value is slider x factor.
const specs = [];
for (const m of html.matchAll(/var (\w+_SPECS)=\[([\s\S]*?)\n\];/g)) {
  for (const line of m[2].split('\n')) {
    const t = line.trim().replace(/,$/, '');
    if (!t.startsWith('{key:')) continue;
    const s = Function(`return (${t});`)();
    specs.push({group: m[1], key: s.key, lo: s.min * (s.factor || 1), hi: s.max * (s.factor || 1)});
  }
}

const probe = fresh();
// the default sequence, and the design sequence (whatever its control function is called: soo...Control)
const seqs = [probe.CFG.seq, Object.keys(probe).find(k => /^soo\w*Control$/.test(k)).replace(/Control$/, '')];
const faceplate = E => ({
  supply: E.S.Tcws, return: E.S.Tcwr, approach: E.S.Tcws - E.CFG.wb, flow: E.S.q, rejection: E.S.tons,
  power: E.S.fankW + (E.S.bhp || 0) * 0.746,
});
const BOUNDS = {supply: [33, 130], return: [33, 160], approach: [-5, 80], flow: [0, 2600], rejection: [-50, 1500], power: [0, 120]};
const run = (E, minutes) => { for (let i = 0, n = Math.round(minutes / E.DT); i < n; i++) E.step(); };
const resetLoops = E => { for (const v of Object.values(E.C)) if (v && typeof v.reset === 'function') v.reset(); };
const finiteState = E => {
  const bad = [];
  for (const [k, v] of Object.entries(faceplate(E))) if (!Number.isFinite(v)) bad.push(k);
  for (const k of ['pumpSpeed', 'bypass', 'fanLoop', 'dpLoop', 'hdrSP']) if (k in E.C && !Number.isFinite(E.C[k])) bad.push(`C.${k}`);
  for (const [i, f] of (E.C.fanCell || []).entries()) if (!Number.isFinite(f)) bad.push(`fan${i + 1}`);
  for (const [i, l] of E.S.level.entries()) if (!Number.isFinite(l)) bad.push(`level${i + 1}`);
  return bad;
};

let failures = 0;
const fail = msg => { failures++; console.log(`FAIL ${msg}`); };

for (const seq of seqs) {
  const E = fresh(); E.CFG.seq = seq;
  run(E, 24 * 60);
  const fp = faceplate(E);
  for (const [k, [lo, hi]] of Object.entries(BOUNDS)) {
    if (!Number.isFinite(fp[k]) || fp[k] < lo || fp[k] > hi) fail(`default plant, ${seq}: ${k} = ${fp[k]} (expected ${lo}..${hi})`);
  }
  console.log(`default plant, ${seq}, one day: ` + Object.entries(fp).map(([k, v]) => `${k} ${Number(v).toFixed(1)}`).join(', '));
}

let cases = 0;
for (const seq of seqs) {
  for (const s of specs) {
    for (const [end, v] of [['min', s.lo], ['max', s.hi]]) {
      const E = fresh(); E.CFG.seq = seq;
      if (!(s.key in E.CFG)) continue;
      if (s.key.startsWith('lone')) E.CFG.mode = 'single';   // these only act with one cell in service
      run(E, 20);
      E.CFG[s.key] = v;
      run(E, 10);
      resetLoops(E);
      run(E, 30);
      cases++;
      const bad = finiteState(E);
      if (bad.length) fail(`${seq}: ${s.group} ${s.key} at its ${end} (${v}), then Reset: not finite: ${bad.join(', ')}`);
    }
  }
}
console.log(`${specs.length} sliders, ${cases} slider cases over ${seqs.length} sequences: ${failures ? failures + ' failure(s)' : 'all finite'}`);
process.exit(failures ? 1 : 0);
