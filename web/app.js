/* Meet Copilot UI. Three tiers, fastest first:
   1. strict local search  - instant, sub-millisecond, covers the prepared card set
   2. loose local search   - nearest cards when nothing matches strictly
   3. Claude               - streams an answer for anything outside the card set */
(function () {
  "use strict";

  var S = window.CopilotSearch;
  var CARDS = window.KB;
  var INDEX = S.buildIndex(CARDS);

  var CATNAME = {
    SEMI: "Semiconductor fundamentals", DRAM: "DRAM fundamentals", DIGITAL: "Digital electronics",
    TEST: "DRAM testing", YIELD: "Yield & quality", PYTHON: "Python", STATS: "Statistics",
    GENAI: "Generative AI", DEBUG: "Debugging", LINUX: "Linux & CLI", HR: "Behavioural"
  };
  var CATDESC = {
    SEMI: "PN junction, MOSFET, threshold voltage, leakage, CMOS",
    DRAM: "1T1C cell, read/write, refresh, sense amplifier, retention, timings",
    DIGITAL: "Logic gates, flip-flops, timing, setup/hold, state machines",
    TEST: "Wafer probe, final test, patterns, failure bins, shmoo",
    YIELD: "Yield calculation, Pareto, defect patterns, root cause, SPC",
    PYTHON: "Pandas, NumPy, CSV processing, plotting, filtering",
    STATS: "Mean, standard deviation, distributions, outliers, correlation",
    GENAI: "Prompt engineering, AI-assisted coding, analysis, automation",
    DEBUG: "Hypothesis, experiments, measurements, validation",
    LINUX: "Commands, vi/vim, diff, cron, processes",
    HR: "Tell me about yourself, why this role, failure, your questions"
  };
  var CATORDER = ["SEMI", "DRAM", "DIGITAL", "TEST", "YIELD", "PYTHON", "STATS", "GENAI", "DEBUG", "LINUX", "HR"];

  var el = {
    q: document.getElementById("q"), results: document.getElementById("results"),
    answer: document.getElementById("answer"), stat: document.getElementById("stat"),
    panes: document.getElementById("panes"), topics: document.getElementById("topics"),
    drill: document.getElementById("drillview"), searchbar: document.getElementById("searchbar"),
    tabs: document.getElementById("tabs"), mic: document.getElementById("mic"),
    clear: document.getElementById("clear")
  };

  var st = {
    mode: "live", q: "", sel: 0, cat: null,
    drill: { order: [], pos: 0, shown: false, seen: 0, got: 0 }
  };
  var hits = [];
  var lastMs = 0;
  var approx = false;

  /* Tier 3: Claude, for questions the cards do not cover. */
  var sampleFn = null;          // resolved capability, or null when unavailable
  var sampleNote = "";          // why it is unavailable, shown once
  var askCtl = null;            // AbortController for the call in flight
  var askTimer = 0;
  var askedFor = "";            // last query sent, so we do not re-ask on every keystroke
  var blockedUntil = 0;
  var askSeq = 0;               // bumped to disown a call still in flight

  function esc(s) { var d = document.createElement("div"); d.textContent = s == null ? "" : String(s); return d.innerHTML; }

  /* ---------------- live search ---------------- */
  function runSearch() {
    var t0 = performance.now();
    var res = st.q.trim() ? S.searchBest(INDEX, st.q, 9) : { hits: [], approx: false };
    hits = res.hits;
    approx = res.approx && hits.length > 0;
    var noStrict = st.q.trim() && res.approx;
    lastMs = performance.now() - t0;
    if (st.sel >= hits.length) st.sel = 0;
    paintResults();
    if (hits.length && !approx) paintAnswer(hits[st.sel].card);
    else if (approx) paintAnswer(hits[st.sel].card, true);   // closest card stays up until Claude answers
    else paintAnswer(null);
    paintStat();
    if (noStrict) scheduleAsk(); else cancelAsk(true);
    snap();
  }

  function paintStat(extra) {
    if (extra) { el.stat.innerHTML = extra; return; }
    if (!st.q.trim()) { el.stat.textContent = CARDS.length + " cards ready"; return; }
    var ms = lastMs < 1 ? lastMs.toFixed(2) : lastMs.toFixed(1);
    if (approx) { el.stat.innerHTML = "closest cards in <b>" + ms + " ms</b>"; return; }
    if (!hits.length) { el.stat.textContent = sampleFn ? "asking Claude…" : "no card"; return; }
    el.stat.innerHTML = hits.length + (hits.length === 1 ? " hit" : " hits") + " · answered in <b>" + ms + " ms</b>";
  }

  function paintResults() {
    if (!st.q.trim()) {
      el.results.innerHTML = '<div class="empty"><b>Start typing the question.</b><br>' +
        'Prepared answers appear as you type — nothing is fetched, so there is no wait. ' +
        'Anything outside the card set goes to Claude automatically.<br><br>' +
        'Try: <i>why refresh</i> · <i>sense amp</i> · <i>tRCD</i> · <i>shmoo</i> · <i>Cpk</i> · ' +
        '<i>march test</i> · <i>pareto in pandas</i> · <i>outliers</i> · <i>prompt</i> · <i>cron</i>' +
        '<br><br><kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Enter</kbd> open · <kbd>Esc</kbd> clear</div>';
      return;
    }
    if (!hits.length) {
      el.results.innerHTML = '<div class="empty"><b>Not in the card set.</b><br>' +
        (sampleFn ? 'Claude is answering it in the pane on the right.'
                  : 'Claude is unavailable here' + (sampleNote ? ' (' + esc(sampleNote) + ')' : "") +
                    ', so try the key term on its own — <i>retention</i>, <i>bin</i>, <i>setup hold</i>, <i>yield</i>.') +
        "</div>";
      return;
    }
    var h = approx ? '<div class="approxhdr">No exact card — closest matches' +
                     (sampleFn ? ', and Claude is answering on the right' : "") + "</div>" : "";
    for (var i = 0; i < hits.length; i++) {
      var c = hits[i].card;
      h += '<div class="row' + (i === st.sel ? " on" : "") + '" data-i="' + i + '">'
           + '<h4>' + esc(c.t) + "</h4><p>" + esc(CATNAME[c.c] || c.c) + "</p></div>";
    }
    el.results.innerHTML = h;
  }

  function paintAnswer(card, asClosest) {
    if (!card) {
      el.answer.innerHTML = '<div class="empty" style="padding:40px 10px">' +
        '<b>Meet Copilot</b><br>Every topic from the prep table, as a spoken-length answer you can read straight out.<br><br>' +
        'Live — search as the question is asked.<br>Topics — browse all ' + CARDS.length + ' cards by area.<br>Drill — flashcards to test yourself.' +
        '<div class="hint"><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> switch mode · <kbd>/</kbd> focus search · ' +
        '<kbd>Space</kbd> reveal in Drill</div></div>';
      return;
    }
    var h = '<span class="pill' + (asClosest ? " warnpill" : "") + '">' +
            (asClosest ? "Closest card · not an exact match" : esc(CATNAME[card.c] || card.c)) + "</span>";
    h += "<h2>" + esc(card.t) + "</h2>";
    if (asClosest) h += '<div class="lbl">You asked something this card does not directly answer — read it as background, not as the answer.</div>';
    h += card.p
      ? '<div class="lbl">How to answer — use your own experience; this is a structure, not a script</div>' +
        '<div class="say" id="sayblock">' + esc(card.a) + "</div>"
      : '<div class="lbl">Say this</div><div class="say" id="sayblock">' + esc(card.a) + "</div>";
    if (card.k && card.k.length) {
      h += '<div class="lbl">Key points</div><ul>';
      for (var i = 0; i < card.k.length; i++) h += "<li>" + esc(card.k[i]) + "</li>";
      h += "</ul>";
    }
    if (card.f) h += '<div class="fu">' + esc(card.f) + "</div>";
    h += '<div class="acts"><button id="copy">Copy answer</button>' +
         '<button id="more">More in ' + esc(CATNAME[card.c] || card.c) + "</button>" +
         (sampleFn ? '<button id="askc">Ask Claude instead</button>' : "") + "</div>";
    el.answer.innerHTML = h;
    el.answer.scrollTop = 0;
    var cp = document.getElementById("copy");
    if (cp) cp.onclick = function () {
      var txt = card.t + "\n\n" + card.a + "\n\n" + (card.k || []).map(function (x) { return "- " + x; }).join("\n");
      try {
        navigator.clipboard.writeText(txt).then(function () {
          cp.textContent = "Copied"; setTimeout(function () { cp.textContent = "Copy answer"; }, 1200);
        }, function () { cp.textContent = "Copy blocked"; });
      } catch (e) { cp.textContent = "Copy blocked"; }
    };
    var mr = document.getElementById("more");
    if (mr) mr.onclick = function () { st.cat = card.c; setMode("topics"); };
    var ak = document.getElementById("askc");
    if (ak) ak.onclick = function () { askClaude(st.q.trim() || card.t, true); };
  }

  el.results.addEventListener("click", function (e) {
    var row = e.target.closest ? e.target.closest(".row") : null;
    if (!row) return;
    var i = +row.getAttribute("data-i");
    if (!hits[i]) return;
    st.sel = i;
    paintResults(); paintAnswer(hits[st.sel].card, approx); snap();
  });

  el.q.addEventListener("input", function () { st.q = el.q.value; st.sel = 0; runSearch(); });
  el.clear.onclick = function () { el.q.value = ""; st.q = ""; st.sel = 0; runSearch(); el.q.focus(); };

  /* ---------------- topics ---------------- */
  function paintTopics() {
    if (!st.cat) {
      var counts = {};
      CARDS.forEach(function (c) { counts[c.c] = (counts[c.c] || 0) + 1; });
      var h = '<div class="grid">';
      CATORDER.forEach(function (k) {
        if (!counts[k]) return;
        h += '<div class="cat" data-cat="' + k + '"><span class="n">' + counts[k] + "</span>" +
             "<h3>" + esc(CATNAME[k]) + "</h3><p>" + esc(CATDESC[k]) + "</p></div>";
      });
      h += "</div>";
      el.topics.innerHTML = h;
      return;
    }
    var list = CARDS.filter(function (c) { return c.c === st.cat; });
    var out = '<div style="padding:22px 22px 60px;max-width:900px">' +
      '<button class="iconbtn" id="backcat" style="margin-bottom:16px">← All topics</button>' +
      "<h2 style=\"margin:4px 0 2px;font-size:22px\">" + esc(CATNAME[st.cat]) + "</h2>" +
      '<p style="color:var(--dim2);margin:0 0 18px;font-size:13px">' + esc(CATDESC[st.cat]) + " · " + list.length + " cards</p>";
    list.forEach(function (c) {
      out += '<div class="cat" style="margin-bottom:10px;cursor:pointer" data-t="' + esc(c.t) + '">' +
             "<h3>" + esc(c.t) + "</h3><p>" + esc(c.a.slice(0, 150)) + "…</p></div>";
    });
    el.topics.innerHTML = out + "</div>";
    var bk = document.getElementById("backcat");
    if (bk) bk.onclick = function () { st.cat = null; paintTopics(); snap(); };
  }

  el.topics.addEventListener("click", function (e) {
    var cat = e.target.closest ? e.target.closest("[data-cat]") : null;
    if (cat) { st.cat = cat.getAttribute("data-cat"); paintTopics(); snap(); return; }
    var card = e.target.closest ? e.target.closest("[data-t]") : null;
    if (card) {
      var title = card.getAttribute("data-t");
      var found = null;
      CARDS.forEach(function (c) { if (!found && esc(c.t) === title) found = c; });
      if (found) { el.q.value = found.t; st.q = found.t; st.sel = 0; setMode("live"); runSearch(); }
    }
  });

  /* ---------------- drill ---------------- */
  function startDrill(cat) {
    var pool = CARDS.map(function (c, i) { return i; }).filter(function (i) { return !cat || CARDS[i].c === cat; });
    for (var i = pool.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = pool[i]; pool[i] = pool[j]; pool[j] = t; }
    st.drill = { order: pool, pos: 0, shown: false, seen: 0, got: 0, cat: cat || null };
    paintDrill();
  }

  function paintDrill() {
    var d = st.drill;
    if (!d.order.length) { startDrill(null); return; }
    var card = CARDS[d.order[d.pos % d.order.length]];
    var h = '<div class="drill">';
    h += '<div class="filters">';
    h += '<button data-dcat="" class="' + (!d.cat ? "on" : "") + '">ALL</button>';
    CATORDER.forEach(function (k) {
      h += '<button data-dcat="' + k + '" class="' + (d.cat === k ? "on" : "") + '">' + k + "</button>";
    });
    h += "</div>";
    h += '<div class="dstats"><span>card <b>' + (d.pos + 1) + "</b> / " + d.order.length +
         "</span><span>answered <b>" + d.seen + "</b></span><span>got it <b>" + d.got + "</b></span>" +
         "<span>score <b>" + (d.seen ? Math.round(100 * d.got / d.seen) : 0) + "%</b></span></div>";
    h += '<span class="pill">' + esc(CATNAME[card.c] || card.c) + "</span>";
    h += '<div class="dq">' + esc(card.t) + "</div>";
    if (!d.shown) {
      h += '<div class="dhide" id="reveal">Answer it out loud, then press <kbd>Space</kbd> or click here to check.</div>';
    } else {
      h += '<div class="say">' + esc(card.a) + "</div>";
      if (card.k && card.k.length) {
        h += '<div class="lbl">Key points</div><ul>';
        card.k.forEach(function (x) { h += "<li>" + esc(x) + "</li>"; });
        h += "</ul>";
      }
      if (card.f) h += '<div class="fu">' + esc(card.f) + "</div>";
      h += '<div class="acts"><button id="got">Got it <kbd>J</kbd></button><button id="again">Again <kbd>K</kbd></button></div>';
    }
    h += '<div class="hint"><kbd>Space</kbd> reveal · <kbd>J</kbd> got it · <kbd>K</kbd> again · <kbd>1</kbd> back to Live</div>';
    el.drill.innerHTML = h + "</div>";

    var rv = document.getElementById("reveal");
    if (rv) rv.onclick = function () { st.drill.shown = true; paintDrill(); snap(); };
    var g = document.getElementById("got");
    if (g) g.onclick = function () { grade(true); };
    var a = document.getElementById("again");
    if (a) a.onclick = function () { grade(false); };
  }

  function grade(ok) {
    var d = st.drill;
    d.seen++; if (ok) d.got++;
    if (!ok) d.order.splice(Math.min(d.pos + 3, d.order.length), 0, d.order[d.pos]); // comes back later, not next
    d.pos = (d.pos + 1) % d.order.length;
    d.shown = false;
    paintDrill(); snap();
  }

  el.drill.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("[data-dcat]") : null;
    if (b) startDrill(b.getAttribute("data-dcat") || null);
  });

  /* ---------------- modes ---------------- */
  function setMode(m) {
    st.mode = m;
    if (m !== "live") cancelAsk();
    Array.prototype.forEach.call(el.tabs.children, function (b) { b.classList.toggle("on", b.getAttribute("data-mode") === m); });
    el.searchbar.hidden = m !== "live";
    el.panes.hidden = m !== "live";
    el.topics.hidden = m !== "topics";
    el.drill.hidden = m !== "drill";
    el.panes.style.display = m === "live" ? "grid" : "none";
    if (m === "topics") { paintTopics(); el.stat.textContent = CARDS.length + " cards · " + CATORDER.length + " areas"; }
    if (m === "drill") { if (!st.drill.order.length) startDrill(st.drill.cat || null); else paintDrill(); el.stat.textContent = "drill mode"; }
    if (m === "live") { paintStat(); el.q.focus(); }
    snap();
  }
  el.tabs.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("[data-mode]") : null;
    if (b) setMode(b.getAttribute("data-mode"));
  });

  /* ---------------- keyboard ---------------- */
  document.addEventListener("keydown", function (e) {
    var typing = document.activeElement === el.q;
    if (e.key === "Escape") { if (typing) { el.q.value = ""; st.q = ""; runSearch(); } return; }
    if (typing && st.mode === "live") {
      if (e.key === "ArrowDown") { e.preventDefault(); if (hits.length) { st.sel = (st.sel + 1) % hits.length; paintResults(); paintAnswer(hits[st.sel].card, approx); } return; }
      if (e.key === "ArrowUp") { e.preventDefault(); if (hits.length) { st.sel = (st.sel - 1 + hits.length) % hits.length; paintResults(); paintAnswer(hits[st.sel].card, approx); } return; }
      if (e.key === "Enter" && hits.length) { e.preventDefault(); paintAnswer(hits[st.sel].card, approx); el.answer.focus(); }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "/") { e.preventDefault(); setMode("live"); el.q.focus(); return; }
    if (e.key === "1") { setMode("live"); return; }
    if (e.key === "2") { setMode("topics"); return; }
    if (e.key === "3") { setMode("drill"); return; }
    if (st.mode === "drill") {
      if (e.key === " ") { e.preventDefault(); if (!st.drill.shown) { st.drill.shown = true; paintDrill(); snap(); } return; }
      if ((e.key === "j" || e.key === "J") && st.drill.shown) { grade(true); return; }
      if ((e.key === "k" || e.key === "K") && st.drill.shown) { grade(false); return; }
    }
    if (st.mode === "live" && e.key.length === 1 && /\S/.test(e.key)) { el.q.focus(); }
  });

  /* ---------------- tier 3: ask Claude ---------------- */
  /* hard = also disown whatever is in flight, so a slow answer to an old question
     can never paint over the card the viewer is reading now. */
  function cancelAsk(hard) {
    if (askTimer) { clearTimeout(askTimer); askTimer = 0; }
    if (hard) {
      askSeq++;
      if (askCtl) { try { askCtl.abort(); } catch (e) {} askCtl = null; }
      askedFor = "";
    }
  }

  function scheduleAsk() {
    cancelAsk();
    if (!sampleFn || st.mode !== "live") return;
    if (Date.now() < blockedUntil) return;
    var q = st.q.trim();
    if (q.length < 6) return;                       // wait for a real question
    askTimer = setTimeout(function () { askClaude(q, false); }, 420);  // after typing settles
  }

  function askClaude(query, manual) {
    if (!sampleFn || !query) return false;
    if (Date.now() < blockedUntil && !manual) return false;
    if (!manual && askedFor === query) return false;
    askedFor = query;
    if (askCtl) { try { askCtl.abort(); } catch (e) {} }
    askCtl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var mySeq = ++askSeq;
    var mine = function () { return mySeq === askSeq; };
    var t0 = performance.now(), firstMs = 0;
    /* Leave whatever is on screen (usually the closest card) until Claude's first
       words arrive, so the pane is never blank while waiting. */
    if (!hits.length) renderAsk(query, "", "waiting", 0);
    paintStat("<b>Claude</b> answering…");

    var prompt =
      "You are a live interview copilot. The candidate is in a technical interview for a DRAM / " +
      "semiconductor test and yield engineering role and was just asked this:\n\n" + query +
      "\n\nReply in this exact shape, plain text, no markdown headings, no preamble:\n" +
      "First: 2-4 sentences to say out loud, 15-25 seconds, specific and technical, with real numbers " +
      "and units where they matter.\nThen a blank line.\nThen 3-5 lines each starting with '- ': the key " +
      "points to hang detail on if they dig.\nThen a blank line and one line starting with 'Follow-up: '.\n" +
      "If the question is not technical, answer it just as directly in the same shape.";

    var opts = { modelTier: "quick", cache: true, onText: function (p) {
      if (!mine()) return;
      if (!firstMs) firstMs = performance.now() - t0;
      renderAsk(query, p.text, "streaming", firstMs);
    } };
    if (askCtl) opts.signal = askCtl.signal;

    var call;
    try { call = sampleFn(prompt, opts); } catch (e) { askFailed(query, e); return false; }
    if (!call || !call.then) { askFailed(query, { message: "no response" }); return false; }
    call.then(function (r) {
      if (!mine()) return;
      if (!firstMs) firstMs = performance.now() - t0;
      renderAsk(query, (r && r.text) || "", "done", performance.now() - t0);
      paintStat('<b>Claude</b> · ' + ((performance.now() - t0) / 1000).toFixed(1) + " s");
    }, function (err) { if (mine()) askFailed(query, err); });
    return true;
  }

  function askFailed(query, err) {
    var code = (err && err.code) || "";
    if (code === "aborted" || (err && err.name === "AbortError")) return;
    if (code === "not_granted") {
      sampleFn = null; sampleNote = "not allowed here";
      renderAsk(query, "", "denied", 0); paintStat(); paintResults(); return;
    }
    if (code === "rate_limited") {
      blockedUntil = Date.now() + 60000;
      renderAsk(query, (err && err.text) || "", "limited", 0); paintStat(); return;
    }
    renderAsk(query, (err && err.text) || "", "error", 0);
    paintStat();
  }

  /* Claude's answer is untrusted text: built as DOM nodes, never as HTML. */
  function renderAsk(query, text, state, ms) {
    var A = el.answer;
    A.innerHTML = "";
    var add = function (tag, cls, txt) {
      var n = document.createElement(tag);
      if (cls) n.className = cls;
      if (txt != null) n.textContent = txt;
      A.appendChild(n);
      return n;
    };
    add("span", "pill", "Claude · outside the card set");
    add("h2", null, query);

    var statusText =
      state === "waiting" ? "Claude is answering…" :
      state === "streaming" ? "answering — first words in " + (ms / 1000).toFixed(1) + " s" :
      state === "done" ? "answered in " + (ms / 1000).toFixed(1) + " s" :
      state === "denied" ? "Claude is not allowed on this page, so there is no answer for this one." :
      state === "limited" ? "Claude is rate limited — try again in a minute." :
      "Claude could not answer that one.";
    add("div", "lbl", statusText);

    if (!text) {
      if (state === "waiting" || state === "streaming") add("div", "say dim", "…");
      else add("div", "say dim", "Use the closest cards on the left, or rephrase with the key term on its own.");
      return;
    }

    var lines = String(text).split("\n");
    var say = null, list = null, i, ln;
    for (i = 0; i < lines.length; i++) {
      ln = lines[i].trim();
      if (!ln) { list = null; continue; }
      if (/^[-*]\s+/.test(ln)) {
        if (!list) { add("div", "lbl", "Key points"); list = document.createElement("ul"); A.appendChild(list); }
        var li = document.createElement("li");
        li.textContent = ln.replace(/^[-*]\s+/, "");
        list.appendChild(li);
      } else if (/^follow[- ]?up/i.test(ln)) {
        add("div", "fu", ln);
        list = null;
      } else {
        if (!say) { say = add("div", "say", ln); }
        else { say.textContent = say.textContent + " " + ln; }
        list = null;
      }
    }
    if (state === "done") {
      var acts = document.createElement("div");
      acts.className = "acts";
      var cp = document.createElement("button");
      cp.textContent = "Copy answer";
      cp.onclick = function () {
        try {
          navigator.clipboard.writeText(query + "\n\n" + text).then(function () {
            cp.textContent = "Copied"; setTimeout(function () { cp.textContent = "Copy answer"; }, 1200);
          }, function () { cp.textContent = "Copy blocked"; });
        } catch (e) { cp.textContent = "Copy blocked"; }
      };
      acts.appendChild(cp);
      var rt = document.createElement("button");
      rt.textContent = "Ask again";
      rt.onclick = function () { askClaude(query, true); };
      acts.appendChild(rt);
      A.appendChild(acts);
    }
  }

  if (window.claude && window.claude.use) {
    window.claude.use("sample").then(function (s) {
      if (typeof s !== "function") { sampleNote = "unavailable"; return; }
      sampleFn = s;
      if (st.mode === "live" && st.q.trim() && (approx || !hits.length)) scheduleAsk();
      paintResults();
      if (!hits.length && st.q.trim()) paintStat();
    }, function () { sampleNote = "unavailable"; });
  }

  /* ---------------- dictation (optional) ---------------- */
  var dict = null, listening = false;
  if (window.claude && window.claude.use) {
    window.claude.use("dictation").then(function (d) {
      if (!d) return;
      dict = d;
      el.mic.hidden = false;
      d.onPartial(function (p) { el.q.value = (el.q.dataset.base || "") + p.text; st.q = el.q.value; st.sel = 0; runSearch(); });
      d.onFinal(function (p) {
        el.q.dataset.base = ((el.q.dataset.base || "") + p.text + " ").replace(/\s+/g, " ");
        el.q.value = el.q.dataset.base; st.q = el.q.value; st.sel = 0; runSearch();
      });
      d.onState(function (s) {
        listening = s.state === "listening";
        el.mic.classList.toggle("live", listening);
        el.mic.textContent = listening ? "◼ Stop" : "🎙 Listen";
      });
    }, function () {});
  }
  el.mic.onclick = function () {
    if (!dict) return;
    if (listening) { dict.stop().catch(function () {}); return; }
    el.q.dataset.base = "";
    el.q.value = ""; st.q = "";
    var p = dict.start();
    if (p && p.catch) p.catch(function (err) {
      el.mic.textContent = "🎙 unavailable";
      if (err && err.message && /not_granted/.test(err.message)) el.mic.hidden = true;
    });
  };

  /* ---------------- state across republishes ---------------- */
  function snap() {
    try {
      if (window.claude && window.claude.hot && window.claude.hot.snapshot) {
        window.claude.hot.snapshot(function () {
          return { mode: st.mode, q: st.q, sel: st.sel, cat: st.cat, drill: st.drill };
        });
      }
    } catch (e) {}
  }
  function boot(saved) {
    saved = saved || {};
    if (saved.q) { el.q.value = saved.q; st.q = saved.q; st.sel = saved.sel || 0; }
    if (saved.cat) st.cat = saved.cat;
    if (saved.drill && saved.drill.order && saved.drill.order.length) {
      var ord = saved.drill.order.filter(function (i) {
        return typeof i === "number" && i >= 0 && i < CARDS.length;
      });
      if (ord.length) {
        st.drill = saved.drill;
        st.drill.order = ord;
        if (!(st.drill.pos >= 0 && st.drill.pos < ord.length)) st.drill.pos = 0;
      }
    }
    runSearch();
    setMode(saved.mode || "live");
    el.q.focus();
  }
  try {
    if (window.claude && window.claude.hot && window.claude.hot.ready) window.claude.hot.ready(boot);
    else boot(null);
  } catch (e) { boot(null); }

  /* Markdown export carries whatever is currently listed. */
  addEventListener("claude:export", function (e) {
    try {
      e.detail.setRows("#results", hits.map(function (h) {
        return {
          Question: h.card.t,
          Area: (CATNAME[h.card.c] || h.card.c) + (approx ? " (closest match, not an exact answer)" : ""),
          Answer: h.card.a
        };
      }));
    } catch (err) {}
  });
})();
