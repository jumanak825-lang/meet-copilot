"""
Instant answers: prepared cards matched locally the moment a question is transcribed.

A covered question gets its answer in well under a millisecond, with no Claude round-trip.
Anything the cards do not genuinely cover returns None, and the app asks Claude instead.

The matching rules mirror web/search.js (the browser companion), plus a cleanup step
for speech: Whisper writes "DRAM" as "dream" and spells acronyms out letter by letter.

Cards live in kb/*.json, generated from web/kb.js + web/kb2.js by tools/export_kb.js.
"""
import glob
import json
import os
import re
import time

STOP = set((
    "what whats how why when where which who is are was were the a an of in on to do does did "
    "you your yours me my mine and or it its that this these those with for be been being can could "
    "would should will shall may might please tell explain describe define give me about so if at by "
    "from we i they them there their he she his her as into than then also just really very much many "
    "some any have has had not no nor but all more most other such only own same too s t ve re ll d "
    "doesnt dont cant im ive lets let us put get got go going know want need say said "
    # spoken filler that a transcript carries and a typed query does not
    "okay ok um uh er erm yeah right well like basically actually next question one alright"
).split())

SYN = {
    "ram": ["dram"], "memory": ["dram"], "vt": ["vth", "threshold"], "vth": ["threshold"],
    "amp": ["amplifier"], "amps": ["amplifier"], "senseamp": ["sense", "amplifier"],
    "temp": ["temperature"], "temps": ["temperature"], "freq": ["frequency"],
    "cap": ["capacitor"], "caps": ["capacitor"], "wl": ["word", "line"], "bl": ["bit", "line"],
    "fet": ["mosfet"], "mos": ["mosfet"], "tran": ["transistor"], "xtor": ["transistor"],
    "sa": ["sense", "amplifier"], "ff": ["flip", "flop"], "flipflop": ["flip", "flop"],
    "1t1c": ["cell", "dram"], "prob": ["probe"], "ate": ["tester"],
    "stdev": ["deviation"], "std": ["deviation"], "sd": ["deviation"], "sigma": ["deviation"],
    "py": ["python"], "np": ["numpy"], "pd": ["pandas"], "df": ["dataframe", "pandas"],
    "ai": ["generative"], "llm": ["model", "generative"], "gpt": ["generative"],
    "vi": ["vim"], "cmd": ["command"], "sh": ["shell"], "bash": ["shell"],
    "fails": ["fail"], "failure": ["fail"], "failures": ["fail"],
    "testing": ["test"], "tests": ["test"], "tested": ["test"],
    "refreshing": ["refresh"], "retentions": ["retention"], "timings": ["timing"],
    "debugging": ["debug"], "debugged": ["debug"], "hypotheses": ["hypothesis"],
    "outlier": ["outliers"], "correlate": ["correlation"], "correlated": ["correlation"],
    "shmoos": ["shmoo"], "stat": ["statistics"], "stats": ["statistics"],
    "statistical": ["statistics"], "prompting": ["prompt"], "prompts": ["prompt"],
    "patterns": ["pattern"], "algorithm": ["pattern"],
    "find": ["detect"], "identify": ["detect"], "spot": ["detect"], "compute": ["calculate"],
}

CATWORDS = {
    "SEMI": "semiconductor device physics fundamentals", "DRAM": "dram memory fundamentals architecture",
    "DIGITAL": "digital electronics logic timing", "TEST": "test testing probe production",
    "YIELD": "yield quality defect analysis", "PYTHON": "python code programming script",
    "STATS": "statistics data maths", "GENAI": "generative ai artificial intelligence",
    "DEBUG": "debug troubleshooting method", "LINUX": "linux unix shell command line",
    "HR": "behavioural interview personal",
}

# What Whisper tends to write for terms in this field. Applied to transcripts only.
SPOKEN = [
    (r"\bd[\s-]?rams?\b", "dram"), (r"\bdreams?\b", "dram"), (r"\bdee ram\b", "dram"),
    (r"\bs[\s-]?rams?\b", "sram"), (r"\bmoss? ?fets?\b", "mosfet"), (r"\bsee ?moss\b", "cmos"),
    (r"\bschmoo\b", "shmoo"), (r"\bshmu\b", "shmoo"), (r"\bpar[ae]to\b", "pareto"),
    (r"\bsense amplifiers?\b", "sense amplifier"), (r"\bflip[\s-]?flops?\b", "flip flop"),
    (r"\bc ?p ?k\b", "cpk"), (r"\bnum ?pie?\b", "numpy"), (r"\bpandas?'?s\b", "pandas"),
    (r"\bthreshold voltages?\b", "threshold voltage"), (r"\bpn\b", "pn"),
]

W = {"title": 12, "alts": 9, "keys": 4, "body": 2, "cat": 3}

# Questions about the candidate's own life. Word overlap cannot tell "why do you want to WORK in
# semiconductors" from a card about yield WORK, and a prepared card read out here would claim
# someone else's experience. These always go to Claude, which answers from the user's documents.
PERSONAL_RE = re.compile(
    r"\b(tell (me|us) about (yourself|you\b)|about yourself|introduce yourself"
    r"|why (do|did|would) you (want|choose|chose|apply|pick|decide|leave|like)"
    r"|why (this|our) (role|job|company|position|team|field)|why should we (hire|select|choose|take)"
    r"|your (own )?(research|project|projects|thesis|internship|experience|background|cv|resume|paper"
    r"|papers|work|role|team|strengths?|weakness(es)?|goals?|career|education|degree|motivation|story)"
    r"|(a|the) time (when )?you|have you (ever )?|did you (ever )?|what did you|how did you"
    r"|where do you see yourself|what are you (proud|passionate|looking)"
    r"|\byou\s+(\w+ed|used|built|made|did|chose|picked|found|learnt|wrote|ran|tried)\b"
    r"|\bi (see|noticed|saw|read)\b)")


def norm(s):
    s = str(s).lower()
    s = re.sub(r"[^a-z0-9+/.\- ]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def speech_clean(text):
    """Undo common transcription habits: spelled-out acronyms and misheard terms."""
    t = " " + norm(text) + " "
    # "t r c d" / "t-r-c-d" -> "trcd": runs of 2+ single letters become one word
    t = re.sub(r"(?<= )((?:[a-z][\s.-]){1,}[a-z])(?= )",
               lambda m: re.sub(r"[\s.-]", "", m.group(1)), t)
    for pat, rep in SPOKEN:
        t = re.sub(pat, rep, t)
    return norm(t)


def inflections(w):
    """calculated -> calculat (matches calculate), failed -> fail, works -> work."""
    out = []
    if len(w) > 3 and w.endswith("s"):
        out.append(w[:-1])
    if len(w) > 5 and w.endswith("ed"):
        out.append(w[:-2])
    if len(w) > 6 and w.endswith("ing"):
        out.append(w[:-3])
    return out


def groups_of(query):
    groups = []
    for w in norm(query).split(" "):
        w = w.strip(".-")
        if not w:
            continue
        forms = [w] + inflections(w)
        n_infl = len(forms)                      # these count fully; synonyms count half
        forms += SYN.get(w, [])
        groups.append((w, forms, w in STOP, n_infl))
    content = [g for g in groups if not g[2]]
    return content or groups


def word_hit(field, tok):
    """(found, as_whole_word). Two trailing letters allowed for plural/-ed."""
    needle = " " + tok
    start, found = 0, False
    while True:
        at = field.find(needle, start)
        if at < 0:
            return found, False
        found = True
        end = field.find(" ", at + len(needle))
        extra = (len(field) if end < 0 else end) - (at + len(needle))
        if extra <= 2:
            return True, True
        start = at + 1


class Index:
    def __init__(self, cards):
        self.cards = cards
        self.entries = []
        for i, c in enumerate(cards):
            title = norm(c["t"])
            alts = norm(" ".join(c.get("q", [])))
            self.entries.append({
                "i": i, "card": c,
                "title": f" {title} ", "alts": f" {alts} ",
                "keys": " " + norm(" ".join(c.get("k", []))) + " ",
                "body": " " + norm(c.get("a", "")) + " " + norm(c.get("f", "")) + " ",
                "cat": " " + norm(CATWORDS.get(c["c"], c["c"])) + " ",
                "flat": (title + alts).replace(" ", ""),
            })

    def _score(self, e, groups, phrase, flat_phrase):
        s, strong, exact = 0, 0.0, False
        solo = len(groups) == 1
        for _w, forms, _stop, n_infl in groups:
            best = 0.0
            for fi, f in enumerate(forms):
                t = " " + f
                hit = False
                full = 1.0 if (fi < n_infl or solo) else 0.5
                found, word = word_hit(e["title"], f)
                if found:
                    s += W["title"] if word else 3
                    hit = True
                    if word:
                        best = max(best, full)
                found, word = word_hit(e["alts"], f)
                if found:
                    s += W["alts"] if word else 2
                    hit = True
                    if word:
                        best = max(best, full)
                if t in e["keys"]:
                    s += W["keys"]; hit = True
                if t in e["body"]:
                    s += W["body"]; hit = True
                if t in e["cat"]:
                    s += W["cat"]; hit = True
                if not hit and len(f) > 4 and f in e["flat"]:
                    s += 2
            strong += best
        if len(phrase) > 3:
            if phrase in e["title"]:
                s += 30; exact = True
            elif phrase in e["alts"]:
                s += 22; exact = True
            elif phrase in e["keys"]:
                s += 8
        if len(flat_phrase) > 4 and flat_phrase in e["flat"]:
            s += 10; exact = True
        return s, strong, exact

    def search(self, query, limit=5):
        q = norm(query)
        if not q:
            return []
        seen, groups = set(), []
        for g in groups_of(q):
            if g[0] not in seen:
                seen.add(g[0]); groups.append(g)
        phrase, flat_phrase = f" {q} ", q.replace(" ", "")
        out = []
        for e in self.entries:
            s, strong, exact = self._score(e, groups, phrase, flat_phrase)
            if s > 0:
                out.append({"card": e["card"], "score": s, "strong": strong, "exact": exact,
                            "terms": len(groups), "i": e["i"]})
        out.sort(key=lambda h: (-h["score"], h["i"]))
        return out[:limit]

    @staticmethod
    def trusted(h):
        if not h or not h["strong"]:
            return False
        if h["exact"]:
            return True
        if h["terms"] == 1:
            return h["strong"] >= 1
        if h["terms"] == 2:                    # both words must count: "work" alone is not "MOSFET works"
            return h["strong"] >= 1.5
        return h["strong"] / h["terms"] >= 0.5    # 0.4 let "gate-all-around transistors" reach the MOSFET card

    def answer(self, text, spoken=True):
        """Best trusted card for a question, or None. Returns (card, ms)."""
        t0 = time.perf_counter()
        q = speech_clean(text) if spoken else text
        if PERSONAL_RE.search(norm(q)):
            return None, (time.perf_counter() - t0) * 1000
        hits = [h for h in self.search(q, 5) if self.trusted(h)]
        ms = (time.perf_counter() - t0) * 1000
        return (hits[0]["card"] if hits else None), ms


def load_index(kb_dir, include_personal=False):
    """Personal cards (p: 1 - "tell me about yourself", "a time you failed") hold advice on HOW
    to answer, not words to say. Left out by default so those questions go to Claude, which
    answers from the user's own CV and documents instead of a generic script."""
    cards = []
    for path in sorted(glob.glob(os.path.join(kb_dir, "*.json"))):
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
            cards += [c for c in data if isinstance(c, dict) and c.get("t") and c.get("a")
                      and (include_personal or not c.get("p"))]
        except (OSError, ValueError) as e:
            print(f"Could not read {os.path.basename(path)}: {e}")
    return Index(cards)


def format_card(card):
    """In the same Q / SAY / bullets shape the Claude answers use, so the window reads the same."""
    lines = [f"Q: {card['t']}", f"SAY: {card['a']}"]
    lines += [f"- {k}" for k in card.get("k", [])[:4]]
    if card.get("f"):
        f = re.sub(r"^follow-?up:\s*", "", card["f"], flags=re.I)
        lines.append(f"FOLLOW-UP: {f}")
    return "\n".join(lines)
