/* Headless exercise of the UI: boots app.js against a minimal DOM and drives every mode.
   Catches runtime errors that a syntax check cannot. */
const fs = require("fs");
const path = require("path");
const dir = path.join(__dirname, "..");

function mkEl(id, tag) {
  const listeners = {};
  const el = {
    id, tagName: (tag || "div").toUpperCase(), _html: "", _text: "",
    get innerHTML() { return this._html + this.children.map(c => c.outerText()).join(""); },
    set innerHTML(v) { this._html = String(v); this.children = []; },
    outerText() { return "<" + this.tagName.toLowerCase() + " class=\"" + (this.className || "") + "\">"
                  + this._html + this.children.map(c => c.outerText()).join("")
                  + "</" + this.tagName.toLowerCase() + ">"; },
    hidden: false, value: "", dataset: {}, style: {}, children: [],
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
                 toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); },
                 contains(c) { return this._s.has(c); } },
    className: "", appendChild(n) { this.children.push(n); n.parent = this; return n; },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener() {}, focus() {}, scrollTop: 0,
    setAttribute(k, v) { this.dataset[k] = v; }, getAttribute(k) { return this.dataset[k] ?? null; },
    closest() { return null; },
    fire(t, ev) { (listeners[t] || []).forEach(fn => fn(ev)); },
    get textContent() { return this._text; },
    set textContent(v) {
      this._text = String(v);
      this.innerHTML = this._text.replace(/&/g, "&amp;").replace(/</g, "&lt;")
                                 .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }
  };
  return el;
}

let askHandleFn = null;
const askHandle = () => { if (!askHandleFn) throw new Error("no ask handler registered"); askHandleFn(); };
const ids = ["q", "results", "answer", "stat", "panes", "topics", "drillview", "searchbar", "tabs", "mic", "clear"];
const store = {};
ids.forEach(i => { store[i] = mkEl(i, i === "q" ? "input" : "div"); });
store.tabs.children = ["live", "topics", "drill"].map(m => {
  const b = mkEl("tab-" + m, "button"); b.dataset.mode = m; return b;
});

const docListeners = {};
global.document = {
  getElementById: id => {
    if (store[id]) return store[id];
    const tmp = mkEl(id, "div");
    if (id === "askc") Object.defineProperty(tmp, "onclick", { set(fn) { askHandleFn = fn; }, get() { return askHandleFn; } });
    return tmp;
  },
  createElement: t => mkEl("tmp", t),
  addEventListener: (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); },
  activeElement: null,
  fire: (t, ev) => (docListeners[t] || []).forEach(fn => fn(ev))
};
const winListeners = {};
global.window = {
  addEventListener: (t, fn) => { (winListeners[t] = winListeners[t] || []).push(fn); },
  performance: { now: () => Number(process.hrtime.bigint()) / 1e6 }
};
global.addEventListener = global.window.addEventListener;
global.performance = global.window.performance;
global.navigator = { clipboard: { writeText: () => Promise.resolve() } };
global.setTimeout = setTimeout;
global.clearTimeout = clearTimeout;
global.AbortController = AbortController;

/* Mock of the sample capability: scripted so the fallback path is exercised for real. */
const sampleCalls = [];
let sampleMode = "ok";
function fakeSample(prompt, opts) {
  sampleCalls.push({ prompt, opts });
  if (sampleMode === "denied") return Promise.reject({ code: "not_granted", message: "no" });
  if (sampleMode === "limited") return Promise.reject({ code: "rate_limited", message: "slow down" });
  if (sampleMode === "error") return Promise.reject({ code: "server", message: "boom" });
  if (sampleMode === "slow") {
    return new Promise(res => {
      setTimeout(() => { if (opts && opts.onText) opts.onText({ text: "STALE ANSWER from the old question", delta: "" }); }, 120);
      setTimeout(() => res({ text: "STALE ANSWER from the old question", truncated: false }), 220);
    });
  }
  const full = "A shmoo of Vdd against frequency maps the operating window.\n\n"
             + "- Low-Vdd wall is a speed limit\n- High-Vdd wall suggests hold or leakage\n\n"
             + "Follow-up: how temperature moves the wall.";
  if (opts && opts.onText) { opts.onText({ text: "A shmoo of Vdd", delta: "A shmoo of Vdd" }); opts.onText({ text: full, delta: "" }); }
  return Promise.resolve({ text: full, truncated: false });
}
let sampleResolver = null;
global.window.claude = {
  use: name => new Promise(res => {
    if (name === "sample") { sampleResolver = res; return; }   // resolved on demand by the test
    res(null);
  })
};

/* load the real scripts in page order */
const read = f => fs.readFileSync(path.join(dir, f), "utf8");
const load = f => (0, eval)(read(f));
load("search.js");
(0, eval)(read("kb.js") + "\n" + read("kb2.js") + "\n;window.KB = KB;");

let errors = [];
let steps = 0;
function step(name, fn) { steps++; try { fn(); } catch (e) { errors.push(name + ": " + e.message); } }

step("boot app.js", () => load("app.js"));

const q = store.q;
step("empty state rendered", () => {
  if (!/Start typing/.test(store.results.innerHTML)) throw new Error("no empty-state prompt");
});

step("typed query renders answer", () => {
  q.value = "why does dram need refresh";
  q.fire("input", {});
  if (!/refresh/i.test(store.answer.innerHTML)) throw new Error("answer pane empty");
  if (!/Say this/.test(store.answer.innerHTML)) throw new Error("no spoken answer block");
  if (!/answered in/.test(store.stat.innerHTML)) throw new Error("no latency readout");
});

step("arrow keys move selection", () => {
  document.activeElement = q;
  document.fire("keydown", { key: "ArrowDown", preventDefault() {} });
  document.fire("keydown", { key: "ArrowUp", preventDefault() {} });
});

step("result click selects", () => {
  q.value = "retention";                            // several rows to click between
  q.fire("input", {});
  store.results.fire("click", { target: { closest: s => (s === ".row" ? { getAttribute: () => "1" } : null) } });
  if (!/Say this/.test(store.answer.innerHTML)) throw new Error("click did not paint");
});

step("click on a row that does not exist is ignored", () => {
  store.results.fire("click", { target: { closest: s => (s === ".row" ? { getAttribute: () => "42" } : null) } });
});

step("no-match query handled", () => {
  q.value = "zzzzqqqq";
  q.fire("input", {});
  if (!/Not in the card set/.test(store.results.innerHTML)) throw new Error("no empty-result message");
});

step("clear button", () => { store.clear.onclick(); });

step("topics grid", () => {
  document.activeElement = null;
  document.fire("keydown", { key: "2" });
  if (!/Yield &amp; quality|Yield & quality/.test(store.topics.innerHTML)) throw new Error("categories missing");
  store.topics.fire("click", { target: { closest: s => (s === "[data-cat]" ? { getAttribute: () => "DRAM" } : null) } });
  if (!/DRAM fundamentals/.test(store.topics.innerHTML)) throw new Error("category drill-in failed");
});

step("drill mode", () => {
  document.fire("keydown", { key: "3" });
  if (!/card <b>1<\/b>/.test(store.drillview.innerHTML)) throw new Error("drill did not start");
  document.fire("keydown", { key: " ", preventDefault() {} });
  if (!/Say this|say"/.test(store.drillview.innerHTML)) throw new Error("reveal failed");
  document.fire("keydown", { key: "j" });
  document.fire("keydown", { key: " ", preventDefault() {} });
  document.fire("keydown", { key: "k" });
  if (!/answered <b>2<\/b>/.test(store.drillview.innerHTML)) throw new Error("grading not counted");
  store.drillview.fire("click", { target: { closest: s => (s === "[data-dcat]" ? { getAttribute: () => "TEST" } : null) } });
  if (!/card <b>1<\/b>/.test(store.drillview.innerHTML)) throw new Error("category filter failed");
});

step("back to live", () => {
  document.fire("keydown", { key: "1" });
  q.value = "sense amplifier";
  q.fire("input", {});
  if (!/purposes of a sense amplifier/i.test(store.answer.innerHTML)) throw new Error("wrong answer after mode switch");
});

step("markdown export rows", () => {
  let rows = null;
  (winListeners["claude:export"] || []).forEach(fn => fn({ detail: { setRows: (sel, r) => { rows = r; } } }));
  if (!rows || !rows.length || !rows[0].Question) throw new Error("export rows empty");
});

step("every card renders without error", () => {
  for (const c of window.KB) {
    q.value = c.t; q.fire("input", {});
    if (!store.answer.innerHTML.length) throw new Error("blank answer for: " + c.t);
  }
});

/* ---- tier 2: loose matching, so a near-miss still shows something ---- */
step("near-miss shows closest cards", () => {
  q.value = "dram capasitor leekage mechanisim";
  q.fire("input", {});
  if (!/closest matches/i.test(store.results.innerHTML)) throw new Error("no closest-match header");
});

/* ---- tier 3: Claude fallback ---- */
const tick = () => new Promise(r => setTimeout(r, 30));

(async function () {
  await step2("capability resolves", async () => {
    if (!sampleResolver) throw new Error("page never asked for sample");
    sampleResolver(fakeSample);
    await tick();
  });

  await step2("off-script question streams a Claude answer", async () => {
    q.value = "describe the CAP theorem for distributed databases";
    q.fire("input", {});
    await new Promise(r => setTimeout(r, 600));          // past the 420 ms settle
    await tick();
    const h = store.answer.innerHTML;
    if (!/outside the card set/.test(h)) throw new Error("no Claude pill");
    if (!/shmoo of Vdd/.test(h)) throw new Error("streamed text not rendered");
    if (!/Low-Vdd wall/.test(h)) throw new Error("bullets not rendered");
    if (!/Follow-up/.test(h)) throw new Error("follow-up not rendered");
    if (!sampleCalls.length) throw new Error("sample never called");
    if (!/live interview copilot/.test(sampleCalls[0].prompt)) throw new Error("prompt lost its framing");
    if (sampleCalls[0].opts.modelTier !== "quick") throw new Error("not using the quick tier");
  });

  await step2("strict hit never calls Claude", async () => {
    const before = sampleCalls.length;
    q.value = "why does dram require refresh";
    q.fire("input", {});
    await new Promise(r => setTimeout(r, 600));
    if (sampleCalls.length !== before) throw new Error("Claude called for a covered question");
    if (!/Say this/.test(store.answer.innerHTML)) throw new Error("local answer missing");
  });

  await step2("manual Ask Claude button works on a covered card", async () => {
    const before = sampleCalls.length;
    q.value = "why does dram require refresh";
    q.fire("input", {});
    await tick();
    const btn = store.answer._byId ? null : null;   // button lives in innerHTML; call the handler directly
    if (!/Ask Claude instead/.test(store.answer.innerHTML)) throw new Error("no Ask Claude button on card answers");
    askHandle();
    await new Promise(r => setTimeout(r, 200));
    if (sampleCalls.length !== before + 1) throw new Error("manual ask did not call Claude");
    if (!/outside the card set/.test(store.answer.innerHTML)) throw new Error("manual ask did not render");
  });

  await step2("slow answer cannot overwrite a newer card answer", async () => {
    sampleMode = "slow";
    q.value = "explain how extreme ultraviolet lithography works";
    q.fire("input", {});
    await new Promise(r => setTimeout(r, 450));        // the ask is now in flight
    q.value = "why does dram require refresh";          // viewer moves on to a covered question
    q.fire("input", {});
    await new Promise(r => setTimeout(r, 400));        // the old call now resolves
    const h = store.answer.innerHTML;
    if (/STALE ANSWER/.test(h)) throw new Error("stale Claude answer painted over the card");
    if (!/Say this/.test(h)) throw new Error("card answer lost");
    sampleMode = "ok";
  });

  await step2("closest card stays visible while Claude is still answering", async () => {
    sampleMode = "slow";
    q.value = "dram capasitor leekage mechanisim";
    q.fire("input", {});
    await new Promise(r => setTimeout(r, 200));        // before the 420 ms ask fires
    if (!/Closest card/.test(store.answer.innerHTML)) throw new Error("pane blank while waiting");
    await new Promise(r => setTimeout(r, 800));        // ask fires, slow answer lands
    if (!/STALE ANSWER/.test(store.answer.innerHTML)) throw new Error("Claude answer never replaced the card");
    sampleMode = "ok";
  });

  await step2("rate limiting backs off instead of looping", async () => {
    sampleMode = "limited";
    const before = sampleCalls.length;
    q.value = "explain extreme ultraviolet lithography source power";
    q.fire("input", {});
    await new Promise(r => setTimeout(r, 600));
    await tick();
    if (!/rate limited/i.test(store.answer.innerHTML)) throw new Error("rate limit not surfaced");
    q.value = "explain chemical mechanical planarisation dishing";
    q.fire("input", {});
    await new Promise(r => setTimeout(r, 600));
    if (sampleCalls.length !== before + 1) throw new Error("kept calling while rate limited");
    sampleMode = "ok";
  });

  await step2("refusal is handled without breaking the page", async () => {
    /* the page is still backing off from the rate limit, so use the manual button,
       which is allowed to bypass the back-off */
    sampleMode = "denied";
    q.value = "why does dram require refresh";
    q.fire("input", {});
    await tick();
    askHandle();
    await new Promise(r => setTimeout(r, 200));
    if (!/not allowed on this page/.test(store.answer.innerHTML)) throw new Error("refusal not surfaced");
    q.value = "how do you negotiate a salary offer";
    q.fire("input", {});
    await new Promise(r => setTimeout(r, 600));
    if (!/Claude is unavailable here/.test(store.results.innerHTML)) throw new Error("fallback not disabled after refusal");
  });

  await step2("no Claude: closest card is shown and marked", async () => {
    q.value = "dram capasitor leekage mechanisim";
    q.fire("input", {});
    await tick();
    const h = store.answer.innerHTML;
    if (!/Closest card/.test(h)) throw new Error("closest card not shown with Claude unavailable");
    if (!/not an exact match/.test(h)) throw new Error("closest card not marked as inexact");
  });

  if (errors.length) { console.log("UI FAILURES:"); errors.forEach(e => console.log("  - " + e)); process.exit(1); }
  console.log("UI harness: " + steps + " interaction paths OK, " + window.KB.length + " cards rendered, "
              + sampleCalls.length + " Claude fallback calls exercised");
})();

async function step2(name, fn) { steps++; try { await fn(); } catch (e) { errors.push(name + ": " + e.message); } }
