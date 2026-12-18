/* Self-test: coverage of every listed topic, accuracy on the interview questions, and latency. */
const fs = require("fs");
const path = require("path");
const dir = path.join(__dirname, "..");
const code = fs.readFileSync(path.join(dir, "kb.js"), "utf8") + "\n"
           + fs.readFileSync(path.join(dir, "kb2.js"), "utf8") + "\nreturn KB;";
const KB = new Function(code)();
const S = require(path.join(dir, "search.js"));
const index = S.buildIndex(KB);

let pass = 0, fail = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) pass++; else { fail++; failures.push(name + (detail ? "  -> " + detail : "")); }
}

/* 1. Every topic named in the prep table must be answerable. */
const TOPICS = [
  ["PN junction", "SEMI"], ["MOSFET", "SEMI"], ["threshold voltage", "SEMI"], ["leakage", "SEMI"], ["CMOS", "SEMI"],
  ["1T1C cell", "DRAM"], ["read write", "DRAM"], ["refresh", "DRAM"], ["sense amplifier", "DRAM"], ["retention", "DRAM"],
  ["logic gates", "DIGITAL"], ["flip-flops", "DIGITAL"], ["timing", null], ["setup hold", "DIGITAL"], ["state machines", "DIGITAL"],
  ["wafer probe", "TEST"], ["final test", "TEST"], ["memory test patterns", "TEST"], ["failure bins", "TEST"],
  ["yield calculation", "YIELD"], ["Pareto analysis", "YIELD"], ["defect patterns", "YIELD"], ["root cause analysis", "YIELD"],
  ["pandas", "PYTHON"], ["numpy", "PYTHON"], ["CSV processing", "PYTHON"], ["plotting", "PYTHON"], ["data filtering", "PYTHON"],
  ["mean", "STATS"], ["standard deviation", "STATS"], ["distributions", "STATS"], ["outliers", "STATS"], ["correlation", "STATS"],
  ["prompt engineering", "GENAI"], ["AI-assisted coding", "GENAI"], ["data analysis with AI", "GENAI"], ["automation", null],
  ["hypothesis formulation", "DEBUG"], ["experiments", "DEBUG"], ["measurements", null], ["validation", "DEBUG"],
  ["linux", "LINUX"], ["vim", "LINUX"], ["diff", "LINUX"], ["cron", "LINUX"]
];
for (const [q, cat] of TOPICS) {
  const r = S.search(index, q, 3);
  const ok = r.length > 0 && (!cat || r[0].card.c === cat);
  check("topic: " + q, ok, r.length ? "top=" + r[0].card.c + " / " + r[0].card.t : "NO RESULT");
}

/* 2. The eight listed interview questions must land on the right card. */
const QUESTIONS = [
  ["Explain how a MOSFET works", "Explain how a MOSFET works."],
  ["What is the difference between SRAM and DRAM?", "What is the difference between SRAM and DRAM?"],
  ["Explain the structure and operation of a DRAM cell", "Explain the structure and operation of a DRAM cell."],
  ["Why does DRAM require refresh?", "Why does DRAM require refresh?"],
  ["What happens to DRAM retention at higher temperatures?", "What happens to DRAM retention at higher temperature?"],
  ["What are the purposes of a sense amplifier?", "What are the purposes of a sense amplifier?"],
  ["What are tRCD, tRP and tRAS?", "What are tRCD, tRP and tRAS?"],
  ["Why are semiconductor devices tested at different voltages and temperatures?",
   "Why are semiconductor devices tested at different voltages and temperatures?"]
];
for (const [ask, want] of QUESTIONS) {
  const r = S.search(index, ask, 3);
  check("Q: " + ask, r.length && r[0].card.t === want, r.length ? "got: " + r[0].card.t : "NO RESULT");
}

/* 3. Paraphrased and spoken-style questions, as an interviewer would actually say them. */
const PARAPHRASE = [
  ["why do we need to refresh dram", "Why does DRAM require refresh?"],
  ["what happens if it gets hot, retention", "What happens to DRAM retention at higher temperature?"],
  ["tell me about the sense amp", "What are the purposes of a sense amplifier?"],
  ["what is trcd", "What are tRCD, tRP and tRAS?"],
  ["how is yield calculated", "How do you calculate yield?"],
  ["what is a shmoo plot", "What is a shmoo plot and how do you read one?"],
  ["march c minus pattern", "What memory test patterns do you know?"],
  ["setup and hold time", "What are setup time and hold time?"],
  ["how would you find an outlier", "How do you detect outliers?"],
  ["read a csv in pandas", "How do you load and inspect a test log CSV in pandas?"],
  ["cpk", "What are Cp and Cpk?"],
  ["row hammer", "What is row hammer?"],
  ["how do you debug a problem", "How do you approach debugging a problem?"],
  ["crontab syntax", "How does cron work, and what goes wrong with it?"],
  ["how do you write a good prompt", "What is prompt engineering, and how do you do it well?"],
  ["what is vrt", "What is variable retention time (VRT)?"],
  ["why is the read destructive", "Walk through a DRAM read operation. Why is it destructive?"],
  ["body effect", "What is the body effect?"],
  ["negative binomial yield model", "What yield models do you know? Poisson, Murphy, negative binomial"],
  ["wafer map edge ring", "What do wafer map defect patterns tell you?"],
  ["tell me about yourself", "Tell me about yourself."],
  ["ddr5 prefetch", "How do DDR generations differ, and what is prefetch?"],
  ["metastability synchronizer", "What is metastability and how do you handle it?"],
  ["spare rows and columns repair", "How does DRAM redundancy and repair work?"],
  ["grep awk sort uniq one liner", "Give a shell one-liner that Paretos failures in a log."]
];
for (const [ask, want] of PARAPHRASE) {
  const r = S.search(index, ask, 5);
  const top = r.length ? r[0].card.t : "NO RESULT";
  const inTop3 = r.slice(0, 3).some(x => x.card.t === want);
  check("paraphrase: " + ask, top === want || inTop3, "got: " + top);
}

/* 3b. The relevance gate: covered questions stay local, off-script ones fall through to Claude
       instead of being answered confidently from the wrong card. */
for (const [ask, want] of QUESTIONS.concat(PARAPHRASE)) {
  const r = S.searchBest(index, ask, 5);
  check("gate keeps local: " + ask, !r.approx && r.hits.length && r.hits[0].card.t === want,
        r.approx ? "fell through to Claude" : (r.hits.length ? "got: " + r.hits[0].card.t : "no hits"));
}
const OFFSCRIPT = [
  "tell me about quantum chromodynamics in fabs please",
  "another unrelated question entirely about sailing boats",
  "how do you negotiate a salary offer",
  "what is your favourite programming paradigm",
  "explain photolithography immersion scanners and their numerical aperture",
  "what time is the train to London tomorrow",
  "describe the CAP theorem for distributed databases"
];
for (const ask of OFFSCRIPT) {
  const r = S.searchBest(index, ask, 5);
  check("gate rejects off-script: " + ask, r.approx === true,
        "answered locally with: " + (r.hits.length ? r.hits[0].card.t : "(none)"));
}

/* 3c. Loose tier: a misspelt or oddly phrased question still surfaces something related. */
const NEARMISS = [
  ["dram capasitor leekage mechanisim", ["DRAM", "SEMI"]],
  ["sence amplifer offset", ["DRAM"]],
  ["wafer maping signatur edge", ["YIELD"]],
  ["panda dataframe filtring rows", ["PYTHON"]]
];
for (const [ask, cats] of NEARMISS) {
  const r = S.searchBest(index, ask, 5);
  check("near-miss finds something: " + ask, r.hits.length > 0 && cats.includes(r.hits[0].card.c),
        r.hits.length ? "top=" + r.hits[0].card.c + " / " + r.hits[0].card.t : "NO RESULT");
}

/* 3d. One-word shorthand is a deliberate query and should answer locally,
       but the same word inside a longer unrelated question must not. */
const SHORTHAND = [
  ["vt", "SEMI"], ["cap", "DRAM"], ["sa", "DRAM"], ["np", "PYTHON"], ["vim", "LINUX"], ["cpk", "YIELD"]
];
for (const [ask, cat] of SHORTHAND) {
  const r = S.searchBest(index, ask, 3);
  check("shorthand answers locally: " + ask, !r.approx && r.hits.length && r.hits[0].card.c === cat,
        r.approx ? "fell through to Claude" : (r.hits.length ? "got " + r.hits[0].card.c : "no hits"));
}
for (const ask of ["describe the CAP theorem for distributed databases",
                   "what does sa stand for in sales analytics reporting"]) {
  const r = S.searchBest(index, ask, 3);
  check("shorthand inside an unrelated question stays out: " + ask, r.approx === true,
        "answered locally with: " + (r.hits.length ? r.hits[0].card.t : "(none)"));
}

/* 4. Latency: the whole point of a live copilot. */
const queries = QUESTIONS.map(q => q[0]).concat(PARAPHRASE.map(q => q[0]), TOPICS.map(t => t[0]));
for (let i = 0; i < 200; i++) S.search(index, queries[i % queries.length], 8); // warm up
const times = [];
for (let i = 0; i < 3000; i++) {
  const q = queries[i % queries.length];
  const t0 = process.hrtime.bigint();
  S.searchBest(index, q, 8);
  times.push(Number(process.hrtime.bigint() - t0) / 1e6);
}
times.sort((a, b) => a - b);
const p50 = times[Math.floor(times.length * 0.5)];
const p95 = times[Math.floor(times.length * 0.95)];
const max = times[times.length - 1];
check("latency p95 under 20 ms", p95 < 20, "p95=" + p95.toFixed(3) + " ms");
check("latency max under 50 ms", max < 50, "max=" + max.toFixed(3) + " ms");

/* 5. Structural integrity of every card. */
const cats = {};
for (const c of KB) {
  cats[c.c] = (cats[c.c] || 0) + 1;
  check("card fields: " + c.t, !!(c.c && c.t && c.a && c.k && c.k.length >= 3 && c.q && c.q.length >= 3));
}

console.log("cards: " + KB.length);
console.log("by category: " + JSON.stringify(cats));
console.log("search latency  p50 " + p50.toFixed(3) + " ms | p95 " + p95.toFixed(3) + " ms | max " + max.toFixed(3) + " ms");
console.log("checks passed: " + pass + " / " + (pass + fail));
if (failures.length) { console.log("\nFAILURES:"); failures.forEach(f => console.log("  - " + f)); }
process.exit(fail ? 1 : 0);
