/* Real-browser test: serves the page from disk and drives it in headless Chrome.
   Usage: node test/browser.js [site-folder] [screenshot-folder]
   Needs: npm install (puppeteer-core) and a local Chrome; set CHROME_PATH if it is elsewhere. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer-core");

const SITE = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const SHOTS = path.resolve(process.argv[3] || path.join(__dirname, "shots"));
fs.mkdirSync(SHOTS, { recursive: true });
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

const server = http.createServer((req, res) => {
  const p = path.join(SITE, decodeURIComponent(req.url.split("?")[0]).replace(/^\/$/, "/index.html"));
  if (!p.startsWith(SITE) || !fs.existsSync(p)) { res.writeHead(404); return res.end("missing"); }
  res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" });
  fs.createReadStream(p).pipe(res);
});

const results = [];
const ok = (name, pass, detail) => results.push({ name, pass: !!pass, detail: detail || "" });

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = "http://127.0.0.1:" + server.address().port + "/";
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1366, height: 820 });

  const consoleErrors = [], failed = [];
  page.on("pageerror", e => consoleErrors.push("pageerror: " + e.message));
  page.on("console", m => { if (m.type() === "error") consoleErrors.push("console: " + m.text()); });
  page.on("requestfailed", r => failed.push(r.url()));
  page.on("response", r => { if (r.status() >= 400) failed.push(r.status() + " " + r.url()); });

  await page.goto(url, { waitUntil: "networkidle0" });
  await page.screenshot({ path: path.join(SHOTS, "1-live-empty.png") });

  const vis = sel => page.$eval(sel, e => {
    const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 0 && r.height > 0;
  });

  ok("page loads with no script errors", consoleErrors.length === 0, consoleErrors.join(" | "));
  ok("every file the page requests is served", failed.length === 0, failed.join(", "));
  ok("search box visible and focused on load",
     await vis("#q") && await page.evaluate(() => document.activeElement && document.activeElement.id === "q"));

  /* real latency: keystroke to answer painted */
  const q = "why does dram require refresh";
  const lat = await page.evaluate(async (text) => {
    const box = document.getElementById("q");
    box.focus(); box.value = "";
    const t0 = performance.now();
    box.value = text;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const ans = document.getElementById("answer").innerText;
    return { ms: performance.now() - t0, hasAnswer: /Say this/i.test(ans) && /refresh/i.test(ans) };
  }, q);
  ok("covered question answered and painted under 100 ms (budget 1500-2000 ms)",
     lat.hasAnswer && lat.ms < 100, lat.ms.toFixed(1) + " ms to paint, answer=" + lat.hasAnswer);

  /* typing character by character, as a person does */
  await page.click("#clear");
  const t1 = Date.now();
  await page.type("#q", "sense amp", { delay: 25 });
  const senseOk = await page.$eval("#answer", e => /purposes of a sense amplifier/i.test(e.innerText));
  ok("typed 'sense amp' shows the sense amplifier card", senseOk, (Date.now() - t1) + " ms including typing");
  await page.screenshot({ path: path.join(SHOTS, "2-live-answer.png") });

  /* keyboard navigation, on a query with several matches */
  await page.click("#clear");
  await page.type("#q", "retention", { delay: 5 });
  const rows = await page.$$eval("#results .row", r => r.length);
  ok("'retention' lists several matches", rows > 1, rows + " rows");
  const before = await page.$eval("#answer h2", e => e.textContent);
  await page.keyboard.press("ArrowDown");
  const after = await page.$eval("#answer h2", e => e.textContent);
  ok("arrow down moves to the next answer", before !== after, before + " -> " + after);

  /* the hidden-vs-display bug: search bar must vanish outside Live */
  await page.click('[data-mode="topics"]');
  ok("Topics: search bar hidden", !(await vis("#searchbar")));
  ok("Topics: answer panes hidden", !(await vis("#panes")));
  ok("Topics: category grid visible", await vis("#topics .grid"));
  await page.screenshot({ path: path.join(SHOTS, "3-topics.png") });
  await page.click('#topics [data-cat="DRAM"]');
  ok("Topics: DRAM category opens", await page.$eval("#topics", e => /DRAM fundamentals/.test(e.innerText)));

  await page.click('[data-mode="drill"]');
  ok("Drill: search bar hidden", !(await vis("#searchbar")));
  ok("Drill: drill view visible", await vis("#drillview .drill"));
  await page.keyboard.press("Space");
  ok("Drill: Space reveals the answer", await page.$eval("#drillview", e => /Key points/i.test(e.innerText)));
  await page.screenshot({ path: path.join(SHOTS, "4-drill.png") });
  await page.keyboard.press("j");
  ok("Drill: J records a correct answer", await page.$eval("#drillview", e => /answered\s*1/i.test(e.innerText)));

  /* back to Live with the 1 key, then type without clicking the box first */
  await page.keyboard.press("1");
  ok("key 1 returns to Live with the search bar", await vis("#searchbar"));
  await page.click("#clear");
  await page.$eval("#q", e => e.blur());
  await page.keyboard.type("tras", { delay: 30 });
  const typed = await page.$eval("#q", e => e.value);
  ok("typing with the box unfocused lands in the box", typed === "tras", "box contains: '" + typed + "'");

  /* off-script, no Claude available on a local server: closest card, clearly marked */
  await page.click("#clear");
  await page.type("#q", "dram capasitor leekage mechanisim", { delay: 5 });
  await new Promise(r => setTimeout(r, 600));
  const offs = await page.evaluate(() => ({
    pane: document.getElementById("answer").innerText,
    list: document.getElementById("results").innerText
  }));
  ok("near-miss shows a closest card marked as inexact", /not an exact match/i.test(offs.pane), offs.pane.slice(0, 80));
  ok("near-miss list explains there is no exact card", /closest matches/i.test(offs.list), offs.list.slice(0, 80));
  await page.screenshot({ path: path.join(SHOTS, "5-near-miss.png") });

  await page.click("#clear");
  await page.type("#q", "how do you negotiate a salary offer", { delay: 5 });
  await new Promise(r => setTimeout(r, 600));
  const none = await page.$eval("#results", e => e.innerText);
  ok("unrelated question without Claude says so plainly", /Not in the card set/i.test(none), none.slice(0, 90));

  /* layout: nothing spills sideways at desktop width */
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  ok("no horizontal overflow at 1366 px", !overflow);

  /* phone */
  await page.setViewport({ width: 390, height: 844, isMobile: true });
  await page.click('[data-mode="live"]');
  await page.click("#clear");
  await page.type("#q", "what are trcd trp and tras", { delay: 5 });
  await page.screenshot({ path: path.join(SHOTS, "6-phone.png") });
  const mOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  ok("no horizontal overflow on a 390 px phone", !mOverflow);
  ok("phone: answer readable", await page.$eval("#answer", e => /tRCD/i.test(e.innerText)));

  ok("still no script errors after every interaction", consoleErrors.length === 0, consoleErrors.join(" | "));

  await browser.close();
  server.close();

  const passed = results.filter(r => r.pass).length;
  for (const r of results) console.log((r.pass ? "PASS " : "FAIL ") + r.name + (r.detail ? "   [" + r.detail + "]" : ""));
  console.log("\nreal browser: " + passed + " / " + results.length + " passed");
  process.exit(passed === results.length ? 0 : 1);
})().catch(e => { console.error("HARNESS ERROR: " + e.stack); server.close(); process.exit(2); });
