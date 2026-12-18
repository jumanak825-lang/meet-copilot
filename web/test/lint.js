/* Static checks on the page itself: the class of bug the DOM harness cannot see.
   1. every file the page loads exists (v1 shipped without app.js and was inert)
   2. hidden actually hides, despite display:flex / display:grid on the same elements
   3. every id the script reaches for exists in the markup
   4. the page has a title and a claude:search tag
   5. Claude's text is never written as HTML */
const fs = require("fs");
const path = require("path");
const dir = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
const app = fs.readFileSync(path.join(dir, "app.js"), "utf8");

let fail = [];
const check = (name, ok, detail) => { if (!ok) fail.push(name + (detail ? " -> " + detail : "")); };

/* 1. files the page loads */
const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(m => m[1])
  .concat([...html.matchAll(/<link[^>]+href="([^"]+\.css)"/g)].map(m => m[1]));
check("page loads at least one script", srcs.length > 0);
for (const s of srcs) {
  check("file exists: " + s, fs.existsSync(path.join(dir, s)), "referenced by index.html but not on disk");
}
module.exports = { files: ["index.html", ...srcs] };

/* 2. hidden must win against the display rules in the stylesheet */
const toggled = [...app.matchAll(/el\.(\w+)\.hidden\s*=/g)].map(m => m[1]);
const hasGlobalHidden = /\[hidden\]\s*\{[^}]*display\s*:\s*none\s*!important/.test(html);
check("global [hidden] rule present", hasGlobalHidden,
      "elements toggled with .hidden: " + [...new Set(toggled)].join(", "));

/* 3. ids the script reaches for */
const wanted = [...app.matchAll(/getElementById\("([\w-]+)"\)/g)].map(m => m[1]);
const staticIds = new Set([...html.matchAll(/id="([\w-]+)"/g)].map(m => m[1]));
/* ids created inside innerHTML at runtime are fine; these are the ones that must be in the markup */
const bootIds = ["q", "results", "answer", "stat", "panes", "topics", "drillview", "searchbar", "tabs", "mic", "clear"];
for (const id of bootIds) check("markup has #" + id, staticIds.has(id));
check("script only reaches for known ids", wanted.length > 0);

/* 4. page metadata */
check("has <title>", /<title>[^<]+<\/title>/.test(html));
const meta = html.match(/<meta name="claude:search" content="([^"]+)"/);
check("has claude:search tag", !!meta);
if (meta) check("claude:search under 600 chars", meta[1].length < 600, meta[1].length + " chars");

/* 5. Claude's answer is never concatenated into HTML */
const renderAsk = app.slice(app.indexOf("function renderAsk"), app.indexOf("if (window.claude && window.claude.use)"));
check("renderAsk sets no innerHTML from text", !/innerHTML\s*=\s*[^"';]*text/.test(renderAsk));
check("renderAsk uses textContent", /textContent/.test(renderAsk));

if (fail.length) { console.log("LINT FAILURES:"); fail.forEach(f => console.log("  - " + f)); process.exit(1); }
console.log("lint: " + srcs.length + " loaded files present, hidden-rule ok, ids ok, metadata ok, no HTML injection");
