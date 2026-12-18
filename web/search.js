/* Meet Copilot search engine. Pure, synchronous, no dependencies.
   Three things happen here:
     search()      - ranked strict matching over the card set
     trusted()     - is a hit good enough to show mid-interview?
     searchLoose() - nearest cards when nothing matches strictly
   searchBest() combines them; anything it marks approx goes to Claude in the page. */
(function (root) {
  "use strict";

  var STOP = {};
  ("what whats how why when where which who is are was were the a an of in on to do does did "
   + "you your yours me my mine and or it its that this these those with for be been being can could "
   + "would should will shall may might please tell explain describe define give me about so if at by "
   + "from we i they them there their he she his her as into than then also just really very much many "
   + "some any have has had not no nor but all more most other such only own same too s t ve re ll d "
   + "doesnt dont cant im ive lets let us put get got go going know want need say said").split(" ")
    .forEach(function (w) { STOP[w] = 1; });

  /* Spoken or shorthand forms the viewer may use, mapped onto the words cards use.
     These are expansions, not evidence: scoreOne weighs them at half. */
  var SYN = {
    ram: ["dram"], memory: ["dram"], vt: ["vth", "threshold"], vth: ["threshold"],
    amp: ["amplifier"], amps: ["amplifier"], senseamp: ["sense", "amplifier"],
    temp: ["temperature"], temps: ["temperature"], freq: ["frequency"],
    cap: ["capacitor"], caps: ["capacitor"], wl: ["word", "line"], bl: ["bit", "line"],
    fet: ["mosfet"], mos: ["mosfet"], tran: ["transistor"], xtor: ["transistor"],
    sa: ["sense", "amplifier"], ff: ["flip", "flop"], flipflop: ["flip", "flop"],
    "1t1c": ["cell", "dram"], prob: ["probe"], ate: ["tester"],
    stdev: ["deviation"], std: ["deviation"], sd: ["deviation"], sigma: ["deviation"],
    py: ["python"], np: ["numpy"], pd: ["pandas"], df: ["dataframe", "pandas"],
    ai: ["generative"], llm: ["model", "generative"], gpt: ["generative"],
    vi: ["vim"], cmd: ["command"], sh: ["shell"], bash: ["shell"],
    fails: ["fail"], failure: ["fail"], failures: ["fail"],
    testing: ["test"], tests: ["test"], tested: ["test"],
    refreshing: ["refresh"], retentions: ["retention"], timings: ["timing"],
    debugging: ["debug"], debugged: ["debug"], hypotheses: ["hypothesis"],
    outlier: ["outliers"], correlate: ["correlation"], correlated: ["correlation"],
    shmoos: ["shmoo"], stat: ["statistics"], stats: ["statistics"], statistical: ["statistics"],
    prompting: ["prompt"], prompts: ["prompt"], patterns: ["pattern"], algorithm: ["pattern"],
    find: ["detect"], identify: ["detect"], spot: ["detect"], compute: ["calculate"]
  };

  var CATWORDS = {
    SEMI: "semiconductor device physics fundamentals",
    DRAM: "dram memory fundamentals architecture",
    DIGITAL: "digital electronics logic timing",
    TEST: "test testing probe production",
    YIELD: "yield quality defect analysis",
    PYTHON: "python code programming script",
    STATS: "statistics data maths",
    GENAI: "generative ai artificial intelligence",
    DEBUG: "debug troubleshooting method",
    LINUX: "linux unix shell command line",
    HR: "behavioural interview personal"
  };

  function norm(s) {
    return String(s).toLowerCase().replace(/[^a-z0-9+/.\- ]+/g, " ").replace(/\s+/g, " ").trim();
  }

  /* One group per word the viewer actually said: its forms are the word itself,
     a crude singular, and any synonyms. Scoring uses the forms; the relevance
     gate counts groups, so an expansion can never inflate the evidence. */
  /* calculated -> calculat (matches calculate), failed -> fail, works -> work. */
  function inflections(w) {
    var out = [];
    if (w.length > 3 && w.charAt(w.length - 1) === "s") out.push(w.slice(0, -1));
    if (w.length > 5 && w.slice(-2) === "ed") out.push(w.slice(0, -2));
    if (w.length > 6 && w.slice(-3) === "ing") out.push(w.slice(0, -3));
    return out;
  }

  function groupsOf(query) {
    var raw = norm(query).split(" ").filter(Boolean);
    var groups = [], i, w, forms;
    for (i = 0; i < raw.length; i++) {
      w = raw[i].replace(/^[.\-]+|[.\-]+$/g, "");
      if (!w) continue;
      forms = [w].concat(inflections(w));
      var nInfl = forms.length;                 // these count fully; synonyms count half
      if (SYN[w]) forms = forms.concat(SYN[w]);
      groups.push({ w: w, forms: forms, stop: !!STOP[w], nInfl: nInfl });
    }
    var content = groups.filter(function (g) { return !g.stop; });
    return content.length ? content : groups;
  }

  function tokenize(query) {
    var out = [];
    groupsOf(query).forEach(function (g) { out.push.apply(out, g.forms); });
    return out;
  }

  function trigrams(s) {
    var set = {}, i;
    for (i = 0; i + 3 <= s.length; i++) set[s.substr(i, 3)] = 1;
    return set;
  }

  function triSim(a, b) {
    var inter = 0, na = 0, nb = 0, k;
    for (k in a) { na++; if (b[k]) inter++; }
    for (k in b) nb++;
    if (!na || !nb) return 0;
    return inter / (na + nb - inter);
  }

  /* Build a searchable index once. */
  function buildIndex(cards) {
    return cards.map(function (card, i) {
      var title = norm(card.t);
      var alts = norm((card.q || []).join(" "));
      var keys = norm((card.k || []).join(" "));
      var body = norm(card.a || "") + " " + norm(card.f || "");
      var cat = norm(CATWORDS[card.c] || card.c);
      return {
        i: i, card: card,
        title: " " + title + " ",
        alts: " " + alts + " ",
        keys: " " + keys + " ",
        body: " " + body + " ",
        cat: " " + cat + " ",
        flat: (title + alts).replace(/ /g, ""),
        tri: trigrams((title + " " + alts + " " + keys).replace(/ /g, ""))
      };
    });
  }

  var W = { title: 12, alts: 9, keys: 4, body: 2, cat: 3 };

  /* Does `tok` occur in `field`, and does it occur as a whole word?
     " sa" matches inside " sample" and " stand" inside " standard": useful as a weak
     ranking signal, worthless as evidence that the card answers the question. A match
     is counted as a word when at most two letters follow it (plural, -ed, -es). */
  function wordHit(field, tok) {
    var needle = " " + tok, from = 0, at, end, extra;
    var found = false;
    while ((at = field.indexOf(needle, from)) !== -1) {
      found = true;
      end = field.indexOf(" ", at + needle.length);
      extra = (end === -1 ? field.length : end) - (at + needle.length);
      if (extra <= 2) return { hit: true, word: true };
      from = at + 1;
    }
    return { hit: found, word: false };
  }

  /* Score a card, and separately count how many of the viewer's own words the card's
     title or search phrasings answer. A word found only in the body is not evidence
     that this card answers the question; a word reached by synonym counts half. */
  function scoreOne(entry, groups, phrase, flatPhrase) {
    var s = 0, strong = 0, gi, fi, g, t, hit, best;
    var solo = groups.length === 1;   // "vt", "sa", "cap" typed alone: the shorthand IS the question
    for (gi = 0; gi < groups.length; gi++) {
      g = groups[gi];
      best = 0;
      for (fi = 0; fi < g.forms.length; fi++) {
        t = " " + g.forms[fi];
        hit = 0;
        var full = fi < g.nInfl || solo ? 1 : 0.5;
        var ht = wordHit(entry.title, g.forms[fi]);
        if (ht.hit) { s += ht.word ? W.title : 3; hit = 1; if (ht.word) best = Math.max(best, full); }
        var ha = wordHit(entry.alts, g.forms[fi]);
        if (ha.hit) { s += ha.word ? W.alts : 2; hit = 1; if (ha.word) best = Math.max(best, full); }
        if (entry.keys.indexOf(t) !== -1) { s += W.keys; hit = 1; }
        if (entry.body.indexOf(t) !== -1) { s += W.body; hit = 1; }
        if (entry.cat.indexOf(t) !== -1) { s += W.cat; hit = 1; }
        if (!hit && g.forms[fi].length > 4 && entry.flat.indexOf(g.forms[fi]) !== -1) s += 2;
      }
      strong += best;
    }
    var exact = false;
    if (phrase.length > 3) {
      if (entry.title.indexOf(phrase) !== -1) { s += 30; exact = true; }
      else if (entry.alts.indexOf(phrase) !== -1) { s += 22; exact = true; }
      else if (entry.keys.indexOf(phrase) !== -1) s += 8;
    }
    if (flatPhrase.length > 4 && entry.flat.indexOf(flatPhrase) !== -1) { s += 10; exact = true; }
    return { s: s, strong: strong, exact: exact };
  }

  /* search(index, query, limit) -> [{card, score, strong, terms, exact, i}] best first. */
  function search(index, query, limit) {
    var q = norm(query);
    if (!q) return [];
    var groups = groupsOf(q);
    var seen = {}, uniq = [], i;
    for (i = 0; i < groups.length; i++) {
      if (!seen[groups[i].w]) { seen[groups[i].w] = 1; uniq.push(groups[i]); }
    }
    var phrase = " " + q + " ";
    var flatPhrase = q.replace(/ /g, "");
    var out = [];
    for (i = 0; i < index.length; i++) {
      var sc = scoreOne(index[i], uniq, phrase, flatPhrase);
      if (sc.s > 0) {
        out.push({ card: index[i].card, score: sc.s, strong: sc.strong,
                   exact: sc.exact, terms: uniq.length, i: index[i].i });
      }
    }
    out.sort(function (a, b) { return b.score - a.score || a.i - b.i; });
    return out.slice(0, limit || 8);
  }

  /* Is this hit good enough to put in front of someone mid-interview? */
  function trusted(hit) {
    if (!hit || !hit.strong) return false;
    if (hit.exact) return true;
    if (hit.terms === 1) return hit.strong >= 1;
    if (hit.terms === 2) return hit.strong >= 1.5;   // both words must count: "work" alone is not "MOSFET works"
    return hit.strong / hit.terms >= 0.5;   // 0.4 let "gate-all-around transistors" reach the MOSFET card
  }

  /* Second tier: when nothing matches strictly, find the nearest cards anyway, so a
     misspelling or an unusual phrasing still surfaces something related. */
  function searchLoose(index, query, limit) {
    var q = norm(query);
    if (q.length < 3) return [];
    var toks = tokenize(q).filter(function (t) { return t.length >= 4 && !STOP[t]; });
    var flatQ = q.replace(/ /g, "");
    var qtri = trigrams(flatQ);
    var out = [], i, j, e, sc, stem;
    for (i = 0; i < index.length; i++) {
      e = index[i];
      sc = triSim(qtri, e.tri) * 60;
      for (j = 0; j < toks.length; j++) {
        stem = toks[j].slice(0, Math.max(4, toks[j].length - 2));
        if (e.flat.indexOf(stem) !== -1) sc += 6;
        else if (e.keys.replace(/ /g, "").indexOf(stem) !== -1) sc += 3;
        else if (e.body.replace(/ /g, "").indexOf(stem) !== -1) sc += 2;
      }
      if (sc >= 4) out.push({ card: e.card, score: sc, i: e.i, approx: true });
    }
    out.sort(function (a, b) { return b.score - a.score || a.i - b.i; });
    return out.slice(0, limit || 5);
  }

  /* One call for the page: trusted hits if there are any, otherwise the nearest cards
     (and the page sends the question to Claude). */
  function searchBest(index, query, limit) {
    var strict = search(index, query, limit).filter(trusted);
    if (strict.length) return { hits: strict, approx: false };
    return { hits: searchLoose(index, query, Math.min(limit || 5, 5)), approx: true };  // a short list: these are guesses
  }

  var api = { buildIndex: buildIndex, search: search, searchLoose: searchLoose,
              searchBest: searchBest, trusted: trusted, tokenize: tokenize,
              groupsOf: groupsOf, norm: norm, CATWORDS: CATWORDS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.CopilotSearch = api;
})(typeof window !== "undefined" ? window : globalThis);
