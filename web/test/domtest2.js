/* Boot test: the page restores saved state after a republish. Feeds it deliberately
   corrupt state (card indexes that no longer exist, an out-of-range position) and
   checks it comes up working instead of throwing or showing a blank drill. */
const fs = require("fs");
const path = require("path");
const dir = path.join(__dirname, "..");

function mkEl(id, tag) {
  const L = {};
  return {
    id, tagName: (tag || "div").toUpperCase(), _html: "", _text: "", children: [],
    hidden: false, value: "", dataset: {}, style: {}, scrollTop: 0, className: "",
    get innerHTML() { return this._html + this.children.map(c => c.outerText()).join(""); },
    set innerHTML(v) { this._html = String(v); this.children = []; },
    outerText() { return this._html + this.children.map(c => c.outerText()).join(""); },
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v); this.innerHTML = this._text.replace(/</g, "&lt;"); },
    classList: { _s: new Set(), add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild(n) { this.children.push(n); return n; },
    addEventListener(t, fn) { (L[t] = L[t] || []).push(fn); },
    fire(t, ev) { (L[t] || []).forEach(fn => fn(ev)); },
    focus() {}, setAttribute(k, v) { this.dataset[k] = v; }, getAttribute(k) { return this.dataset[k] ?? null; },
    closest() { return null; }
  };
}
const ids = ["q", "results", "answer", "stat", "panes", "topics", "drillview", "searchbar", "tabs", "mic", "clear"];
const store = {}; ids.forEach(i => { store[i] = mkEl(i, i === "q" ? "input" : "div"); });
store.tabs.children = ["live", "topics", "drill"].map(m => { const b = mkEl("tab-" + m, "button"); b.dataset.mode = m; return b; });

global.document = {
  getElementById: id => store[id] || mkEl(id, "div"),
  createElement: t => mkEl("tmp", t),
  addEventListener: () => {}, activeElement: null
};
global.window = { addEventListener: () => {}, performance: { now: () => Date.now() } };
global.addEventListener = () => {};
global.performance = global.window.performance;
global.navigator = { clipboard: { writeText: () => Promise.resolve() } };
global.AbortController = AbortController;

/* saved state from an older version of the page: stale indexes, bad position, junk */
const SAVED = {
  mode: "drill",
  q: "sense amplifier",
  sel: 99,
  cat: "DRAM",
  drill: { order: [999999, -4, 3, "x", 7], pos: 41, shown: true, seen: 5, got: 3, cat: null }
};
global.window.claude = {
  use: () => Promise.resolve(null),
  hot: { ready: cb => cb(SAVED), snapshot: () => {} }
};

const read = f => fs.readFileSync(path.join(dir, f), "utf8");
(0, eval)(read("search.js"));
(0, eval)(read("kb.js") + "\n" + read("kb2.js") + "\n;window.KB = KB;");

let failed = [];
try { (0, eval)(read("app.js")); } catch (e) { failed.push("boot threw: " + e.message); }

const drill = store.drillview.innerHTML;
if (!failed.length) {
  if (!/card <b>1<\/b>/.test(drill)) failed.push("drill did not reset to a valid position (got: " + drill.slice(0, 120) + ")");
  if (/undefined/.test(drill)) failed.push("undefined leaked into the drill view");
  const validTitles = window.KB.map(c => c.t.replace(/&/g, "&amp;"));
  if (!validTitles.some(t => drill.indexOf(t.slice(0, 25)) !== -1)) failed.push("no real card rendered after restore");
  if (store.q.value !== "sense amplifier") failed.push("saved query not restored");
}

if (failed.length) { console.log("BOOT FAILURES:"); failed.forEach(f => console.log("  - " + f)); process.exit(1); }
console.log("boot harness: corrupt saved state recovered, drill restarted at a real card, query restored");
