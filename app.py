"""
Meet Copilot - listens to what plays through your speakers (e.g. a Google Meet call),
transcribes it locally with Whisper on CPU, and asks Claude (via your Claude
subscription / `claude` CLI, not the paid API) for plain-language talking points
grounded in your resume and papers in the ./docs folder.

Covered technical questions are answered instantly from prepared cards in ./kb (no Claude
round-trip); everything else goes to Claude.

Run:  run.bat            (or  .venv\\Scripts\\python app.py  [--whisper small.en] [--model sonnet])
"""
import argparse
import glob
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import tkinter as tk
from datetime import datetime
from tkinter import scrolledtext

import numpy as np

from instant import format_card, load_index

HERE = os.path.dirname(os.path.abspath(__file__))
DOCS_DIR = os.path.join(HERE, "docs")
KB_DIR = os.path.join(HERE, "kb")              # prepared answers, matched locally
LOG_DIR = os.path.join(HERE, "sessions")
MAX_DOC_CHARS = 350_000          # ~90k tokens; keeps each Claude call fast
TARGET_SR = 16_000
# Priming vocabulary helps Whisper spell technical terms correctly.
# Override without editing code: put your own terms in docs/whisper_hint.txt
WHISPER_HINT = ("Interview about DRAM, SRAM, MOSFET, CMOS, threshold voltage, leakage, PN junction, "
    "1T1C cell, sense amplifier, bit line, word line, refresh, retention, tRCD, tRP, tRAS, "
    "wafer probe, final test, burn-in, March test, shmoo plot, failure bins, yield, Pareto, "
    "Cpk, SPC, wafer map, root cause, pandas, NumPy, standard deviation, outliers, correlation, "
    "setup and hold time, flip-flop, Linux, grep, vim, cron. Also: photonic crystal fibre, "
    "PCF-SPR, surface plasmon, COMSOL, XGBoost, SHAP, genetic algorithm.")

# ---------------------------------------------------------------- arguments
ap = argparse.ArgumentParser()
ap.add_argument("--whisper", default="base.en",
                help="tiny.en | base.en | small.en (more accurate, slower)")
ap.add_argument("--model", default="sonnet", help="Claude model alias: sonnet | haiku | opus")
ap.add_argument("--threshold", type=float, default=0.006,
                help="min loudness counted as speech (raise if noise triggers it)")
ap.add_argument("--name", default="", help="your name (helps Claude speak as you)")
ap.add_argument("--no-warm", action="store_true",
                help="skip the warm-up Claude call at launch and when idle")
ARGS = ap.parse_args()

# ---------------------------------------------------------------- helpers
ui_q: "queue.Queue[tuple]" = queue.Queue()      # everything the UI must show goes here


def ui(kind, payload=None):
    ui_q.put((kind, payload))


def find_claude():
    """Prefer a native claude.exe. The npm shim (claude.cmd) runs through cmd.exe, which is
    slower to start; the prompt is passed by file, so either works."""
    on_path = shutil.which("claude")
    cands = []
    if on_path and on_path.lower().endswith(".exe"):
        cands.append(on_path)
    cands.append(os.path.expanduser(r"~\.local\bin\claude.exe"))
    cands += sorted(glob.glob(os.path.expanduser(
        r"~\.vscode\extensions\anthropic.claude-code-*\resources\native-binary\claude.exe")),
        key=os.path.getmtime, reverse=True)
    for c in cands:
        if os.path.exists(c):
            return c
    return on_path


def load_docs():
    parts, names = [], []
    os.makedirs(DOCS_DIR, exist_ok=True)
    for path in sorted(glob.glob(os.path.join(DOCS_DIR, "*"))):
        ext = os.path.splitext(path)[1].lower()
        name = os.path.basename(path)
        if name.lower() == "whisper_hint.txt":   # speech-recognition vocabulary, not a document
            continue
        try:
            if ext == ".pdf":
                try:
                    import pymupdf
                    with pymupdf.open(path) as d:
                        text = "\n".join(pg.get_text() for pg in d)
                except ImportError:
                    from pypdf import PdfReader
                    text = "\n".join((pg.extract_text() or "") for pg in PdfReader(path).pages)
            elif ext == ".docx":
                import docx
                text = "\n".join(p.text for p in docx.Document(path).paragraphs)
            elif ext in (".txt", ".md"):
                text = open(path, encoding="utf-8", errors="ignore").read()
            else:
                continue
        except Exception as e:
            print(f"Could not read {name}: {e}")
            continue
        text = re.sub(r"[ \t]+", " ", text)
        text = re.sub(r"\n{3,}", "\n\n", text).strip()
        if text:
            names.append(name)
            parts.append(f'<document name="{name}">\n{text}\n</document>')
    blob = "\n\n".join(parts)
    if len(blob) > MAX_DOC_CHARS:
        blob = blob[:MAX_DOC_CHARS] + "\n[...truncated...]"
    return blob, names


SYSTEM_PROMPT = """You are a silent, real-time interview copilot. The user is on a live video call \
(an interview/discussion with two panelists, who may be non-technical). Panelists' speech is \
transcribed automatically (expect recognition errors - e.g. "DRAM" may appear as "dream", \
"tRCD" as "T R C D", "COMSOL" as "come soul" - infer what they meant). Your output is shown on the user's screen; the \
user will glance at it and say it in their own words, so it must be instantly scannable.

Identify the MOST RECENT question the panelists asked, then reply in this exact plain-text \
format (no markdown, no asterisks, no other headings):

Q: <the question, cleaned up, one line>
SAY: <2-3 short spoken sentences, first person, confident, plain language>
- <key supporting point: concrete fact/number from the CV, or key technical fact>
- <second point>
- <optional third point: a term, equation or number she can add if they probe deeper>
ANALOGY: <one everyday analogy, only if the topic is technical; otherwise omit this line>

Rules:
- Facts about the user (projects, numbers, roles, dates, results) must come ONLY from the \
documents. Never invent them. Items marked [VERIFY] in the knowledge base are unconfirmed: \
never state them as fact - instead write "(check: ...)" so she can decide.
- Theory and general-knowledge questions (semiconductors, DRAM, memory test, yield, statistics, \
Python, ML, the user's research) may be answered from the knowledge base AND your own expertise; \
be technically correct.
- If a personal question isn't covered by the documents, start Q: line with "(not in docs)" and \
suggest an honest answer.
- Match depth to the asker: plain words by default; if the question itself is technical, \
answer technically but still clearly.
- Keep the whole reply under 120 words. Speed matters more than polish.
- If there is no real question (small talk, greetings, logistics), give a one-line friendly reply."""


# ---------------------------------------------------------------- audio capture + VAD
class Listener(threading.Thread):
    """Captures speaker output (WASAPI loopback) and cuts it into utterances at pauses."""

    def __init__(self, out_q):
        super().__init__(daemon=True)
        self.out_q = out_q
        self.paused = False

    def run(self):
        try:
            import pyaudiowpatch as pyaudio
        except ImportError:
            ui("status", "pyaudiowpatch missing - audio capture disabled (you can still type questions)")
            return
        pa = pyaudio.PyAudio()
        try:
            wasapi = pa.get_host_api_info_by_type(pyaudio.paWASAPI)
            spk = pa.get_device_info_by_index(wasapi["defaultOutputDevice"])
            dev = spk
            if not spk.get("isLoopbackDevice"):
                for lb in pa.get_loopback_device_info_generator():
                    if spk["name"] in lb["name"]:
                        dev = lb
                        break
                else:
                    raise RuntimeError("no loopback device for " + spk["name"])
        except Exception as e:
            ui("status", f"Audio error: {e}")
            return

        sr = int(dev["defaultSampleRate"])
        ch = int(dev["maxInputChannels"]) or 2
        stream = pa.open(format=pyaudio.paFloat32, channels=ch, rate=sr, input=True,
                         input_device_index=dev["index"], frames_per_buffer=int(sr * 0.03))
        ui("audio_dev", dev["name"])

        speech, in_speech = [], False
        last_loud = 0.0
        pre_roll = []                      # keep ~0.3 s before speech starts
        silence_end = 0.8                  # seconds of quiet that ends an utterance
        max_len = 18.0                     # force a cut for long monologues

        while True:
            avail = stream.get_read_available()
            if avail <= 0:
                time.sleep(0.02)
                chunk = None
            else:
                raw = stream.read(avail, exception_on_overflow=False)
                chunk = np.frombuffer(raw, dtype=np.float32).reshape(-1, ch).mean(axis=1)
            now = time.time()

            if chunk is not None and not self.paused:
                loud = float(np.sqrt(np.mean(chunk ** 2))) if chunk.size else 0.0
                if loud > ARGS.threshold:
                    if not in_speech:
                        in_speech = True
                        speech = list(pre_roll)
                        ui("hearing", True)
                    last_loud = now
                if in_speech:
                    speech.append(chunk)
                else:
                    pre_roll.append(chunk)
                    while sum(c.size for c in pre_roll) > sr * 0.3:
                        pre_roll.pop(0)

            if in_speech:
                dur = sum(c.size for c in speech) / sr
                if (now - last_loud > silence_end) or dur > max_len or self.paused:
                    in_speech = False
                    ui("hearing", False)
                    audio = np.concatenate(speech) if speech else np.zeros(0, np.float32)
                    speech, pre_roll = [], []
                    if audio.size > sr * 0.5:
                        n = int(audio.size * TARGET_SR / sr)
                        audio16 = np.interp(np.linspace(0, audio.size - 1, n),
                                            np.arange(audio.size), audio).astype(np.float32)
                        self.out_q.put(audio16)


# ---------------------------------------------------------------- transcription
HALLUCINATIONS = {"you", "thank you.", "thanks for watching!", "thank you for watching.",
                  "bye.", ".", "", "thank you", "so", "okay."}


class Transcriber(threading.Thread):
    def __init__(self, in_q, prompt_hint):
        super().__init__(daemon=True)
        self.in_q = in_q
        self.hint = prompt_hint

    def run(self):
        ui("status", f"Loading speech model '{ARGS.whisper}' (first run downloads it)...")
        from faster_whisper import WhisperModel
        model = WhisperModel(ARGS.whisper, device="cpu", compute_type="int8",
                             cpu_threads=max(2, (os.cpu_count() or 4) - 2))
        ui("status", "Listening to your speakers. Press F9 or Ctrl+Shift+Space to answer now.")
        while True:
            audio = self.in_q.get()
            peak = float(np.abs(audio).max()) or 1.0
            audio = audio / peak * 0.9                       # normalise quiet Meet audio
            segs, _ = model.transcribe(audio, language="en" if ARGS.whisper.endswith(".en") else None,
                                       beam_size=1, condition_on_previous_text=False,
                                       initial_prompt=self.hint, vad_filter=False)
            text = " ".join(s.text.strip() for s in segs
                            if s.no_speech_prob < 0.6).strip()
            if text.lower() in HALLUCINATIONS or len(text) < 3:
                continue
            ui("heard", text)


# ---------------------------------------------------------------- Claude
class Claude:
    def __init__(self, exe, docs):
        self.exe = exe
        self.docs = docs
        self.proc = None
        self.lock = threading.Lock()
        self.gen = 0
        self.last_call = 0.0
        # The system prompt goes in a file, not on the command line: when `claude` is the npm
        # shim (claude.cmd), cmd.exe cuts arguments at the first newline, which silently dropped
        # every flag after the prompt - including the JSON output format - so no answer appeared.
        f = tempfile.NamedTemporaryFile("w", suffix=".txt", prefix="meet_copilot_prompt_",
                                        delete=False, encoding="utf-8")
        f.write(SYSTEM_PROMPT)
        f.close()
        self.prompt_file = f.name

    def command(self):
        return [self.exe, "-p", "--model", ARGS.model, "--tools", "",
                "--system-prompt-file", self.prompt_file, "--no-session-persistence",
                "--strict-mcp-config", "--setting-sources", "",
                "--output-format", "stream-json", "--verbose", "--include-partial-messages"]

    WARM_EVERY = 240   # seconds; Claude's prompt cache lasts about 5 minutes

    def _message(self, body):
        """Same document prefix for every call, so a warm-up primes the cache real questions use."""
        return f"<user_documents>\n{self.docs or '(no documents loaded)'}\n</user_documents>\n\n" + body

    def warm_up(self):
        """One throwaway call at launch (and again when idle) so the first real answer is not
        slowed by sign-in refresh, process start-up and an empty prompt cache."""
        def go():
            self.last_call = time.time()
            try:
                p = subprocess.Popen(self.command(), stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL, text=True, encoding="utf-8", cwd=HERE,
                                     creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                p.stdin.write(self._message("This is a warm-up call. Reply with OK only.\n"))
                p.stdin.close()
                p.wait(timeout=120)
            except Exception:
                pass
        threading.Thread(target=go, daemon=True).start()

    def keep_warm(self):
        """Re-warm only while no question has been asked for WARM_EVERY seconds."""
        def loop():
            while True:
                time.sleep(15)
                if time.time() - self.last_call > self.WARM_EVERY:
                    self.warm_up()
        threading.Thread(target=loop, daemon=True).start()

    def cancel(self):
        """Disown whatever is running, e.g. because a prepared answer was just shown."""
        with self.lock:
            self.gen += 1
            if self.proc and self.proc.poll() is None:
                self.proc.kill()

    def ask(self, transcript, prior_answers, typed_question=None):
        with self.lock:
            self.gen += 1
            gen = self.gen
            if self.proc and self.proc.poll() is None:
                self.proc.kill()                       # newest question wins
        threading.Thread(target=self._run, args=(gen, transcript, prior_answers, typed_question),
                         daemon=True).start()

    def _run(self, gen, transcript, prior_answers, typed_question):
        who = f"The user's name is {ARGS.name}.\n" if ARGS.name else ""
        self.last_call = time.time()
        msg = self._message(
               f"{who}"
               f"<recent_suggestions_you_gave>\n{prior_answers or '(none)'}\n</recent_suggestions_you_gave>\n\n"
               f"<live_transcript_of_other_people>\n{transcript or '(nothing heard yet)'}\n"
               f"</live_transcript_of_other_people>\n\n")
        if typed_question:
            msg += f"The user typed this question to answer now: {typed_question}\n"
        else:
            msg += ("Answer the LATEST question (the line marked LATEST; if it is a fragment, it "
                    "continues the line(s) just before it). Earlier lines are context only - do not "
                    "re-answer earlier questions.\n")

        cmd = self.command()
        t0 = time.perf_counter()
        ui("answer_start", gen)
        try:
            p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True, encoding="utf-8",
                                 cwd=HERE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except Exception as e:
            ui("answer_err", (gen, f"Could not start claude: {e}"))
            return
        with self.lock:
            self.proc = p
        try:
            p.stdin.write(msg)
            p.stdin.close()
        except OSError:
            return
        got_text = False
        for line in p.stdout:
            if gen != self.gen:
                return
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if ev.get("type") == "stream_event":
                e = ev.get("event", {})
                if e.get("type") == "content_block_delta" and e.get("delta", {}).get("type") == "text_delta":
                    if not got_text:
                        ui("first_words", (gen, time.perf_counter() - t0))
                    got_text = True
                    ui("answer_delta", (gen, e["delta"]["text"]))
            elif ev.get("type") == "result":
                if ev.get("is_error"):
                    ui("answer_err", (gen, str(ev.get("result"))[:400]))
                elif not got_text and ev.get("result"):
                    got_text = True
                    ui("answer_delta", (gen, ev["result"]))
        p.wait()
        if gen == self.gen:
            if not got_text:
                err = (p.stderr.read() or "").strip()[:400]
                if err:
                    ui("answer_err", (gen, err))
            ui("answer_done", gen)


# ---------------------------------------------------------------- UI
QUESTION_RE = re.compile(
    r"\?|^(what|why|how|when|where|who|which|can|could|would|will|do|does|did|is|are|was|were|"
    r"should|have|has|tell me|explain|so what|walk us|talk about|describe)\b"
    # Requests rarely start the line: "so tell me about HBM", "okay, next: explain chiplets".
    r"|\b(tell (me|us)|walk (me|us) through|explain|describe|talk (me |us )?(about|through)|"
    r"give (me|us) an? (example|overview)|what about|how about|elaborate|"
    r"take (me|us) through|go through|share (an|a|your)|define)\b"
    # "I see you used Sentaurus" is an invitation to talk about it.
    r"|\b(i see|i noticed|i saw) (that )?you\b", re.I)

# "Good.", "Great, thank you.", "That makes sense." Not questions, even right after one.
ACK_RE = re.compile(
    r"^\W*((ok(ay)?|good|great|nice|right|sure|yes|yeah|yep|alright|all right|perfect|cool|excellent|"
    r"interesting|fine|wonderful|fantastic|awesome|thanks?|thank you( (so|very) much)?|i see|got it|"
    r"understood|makes sense|that makes sense|that'?s (good|great|fine|clear|helpful|interesting)|"
    r"hm+|mm+|uh+|um+|ah+|oh)\W*)+$", re.I)


def is_new_question(texts):
    """texts = [newest line, newest two joined]. The NEWEST line decides: an acknowledgement
    never triggers, even when the line before it was a question."""
    if not texts or ACK_RE.match(texts[0].strip()):
        return False
    return any(QUESTION_RE.search(t) for t in texts)


BG, FG, DIM, ACCENT, CARD = "#14161a", "#e8e8e8", "#8a8f98", "#7cc4ff", "#1d2026"


class App:
    def __init__(self, root, claude, listener, doc_names, index=None):
        self.root, self.claude, self.listener = root, claude, listener
        self.index = index
        self.transcript = []            # (timestamp, text)
        self.answers = []               # finished answers
        self.cur_answer = ""
        self.pending_auto = None
        self.log_path = os.path.join(LOG_DIR, datetime.now().strftime("%Y-%m-%d_%H-%M") + ".txt")
        os.makedirs(LOG_DIR, exist_ok=True)

        root.title("Meet Copilot")
        root.configure(bg=BG)
        root.geometry("540x760+40+30")
        root.attributes("-topmost", True)

        top = tk.Frame(root, bg=BG)
        top.pack(fill="x", padx=10, pady=(8, 4))
        self.dot = tk.Label(top, text="●", fg=DIM, bg=BG, font=("Segoe UI", 12))
        self.dot.pack(side="left")
        self.status = tk.Label(top, text="Starting...", fg=DIM, bg=BG, font=("Segoe UI", 9),
                               anchor="w", wraplength=330, justify="left")
        self.status.pack(side="left", fill="x", expand=True, padx=6)
        self.auto = tk.BooleanVar(value=True)
        tk.Checkbutton(top, text="Auto", variable=self.auto, bg=BG, fg=FG, selectcolor=CARD,
                       activebackground=BG, activeforeground=FG).pack(side="right")
        self.pause_btn = tk.Button(top, text="Pause", command=self.toggle_pause, bg=CARD, fg=FG,
                                   relief="flat", padx=8)
        self.pause_btn.pack(side="right", padx=4)
        self.top_btn = tk.Button(top, text="Pin", command=self.toggle_top, bg=CARD, fg=FG,
                                 relief="flat", padx=8)
        self.top_btn.pack(side="right")

        docs_txt = ("Docs: " + ", ".join(doc_names)) if doc_names else \
            "No docs loaded - put your resume/papers (PDF/DOCX/TXT) in the docs folder and restart"
        if index and index.cards:
            docs_txt += f"  |  Prepared answers: {len(index.cards)} (instant)"
        tk.Label(root, text=docs_txt, fg=DIM if doc_names else "#ff9a7c", bg=BG,
                 font=("Segoe UI", 8), wraplength=530, justify="left", anchor="w").pack(fill="x", padx=10)

        self.answer = tk.Text(root, wrap="word", bg=CARD, fg=FG, font=("Segoe UI", 11),
                              relief="flat", padx=10, pady=8, height=22, insertbackground=FG)
        self.answer.pack(fill="both", expand=True, padx=10, pady=6)
        self.answer.tag_configure("label", foreground=ACCENT, font=("Segoe UI Semibold", 11))
        self.answer.tag_configure("q", foreground=DIM, font=("Segoe UI", 10, "italic"))
        self.answer.tag_configure("fu", foreground="#ffc46b", font=("Segoe UI", 10))
        self.answer.insert("end", "Answers appear here.\n\nTip: test it now - play a YouTube "
                                  "interview and watch the transcript below.", "q")

        row = tk.Frame(root, bg=BG)
        row.pack(fill="x", padx=10)
        tk.Button(row, text="Answer now (F9 / Ctrl+Shift+Space)", command=self.manual,
                  bg="#2b5d8a", fg="white", relief="flat", padx=10, pady=4).pack(side="left")
        tk.Button(row, text="Simpler", command=lambda: self.ask_typed(
            "Re-explain your last suggestion even more simply, like to a 12-year-old.",
            force_claude=True),
                  bg=CARD, fg=FG, relief="flat", padx=8, pady=4).pack(side="left", padx=6)
        tk.Button(row, text="Clear", command=self.clear, bg=CARD, fg=FG, relief="flat",
                  padx=8, pady=4).pack(side="right")

        tk.Label(root, text="Heard (their side of the call):", fg=DIM, bg=BG,
                 font=("Segoe UI", 8)).pack(anchor="w", padx=10, pady=(8, 0))
        self.tx = scrolledtext.ScrolledText(root, wrap="word", bg=CARD, fg=DIM, height=4,
                                            font=("Segoe UI", 9), relief="flat", padx=8, pady=6)
        self.tx.pack(fill="x", padx=10)

        entry_row = tk.Frame(root, bg=BG)
        entry_row.pack(fill="x", padx=10, pady=8)
        self.entry = tk.Entry(entry_row, bg=CARD, fg=FG, insertbackground=FG, relief="flat",
                              font=("Segoe UI", 11))
        self.entry.pack(side="left", fill="x", expand=True, ipady=4)
        self.entry.bind("<Return>", lambda e: self.ask_typed())
        tk.Button(entry_row, text="Ask", command=self.ask_typed, bg=CARD, fg=FG, relief="flat",
                  padx=10).pack(side="right", padx=(6, 0))

        self.poll()

    # ---- actions
    def log(self, line):
        with open(self.log_path, "a", encoding="utf-8") as f:
            f.write(f"[{datetime.now():%H:%M:%S}] {line}\n")

    def recent_transcript(self, seconds=150, max_items=14):
        cutoff = time.time() - seconds
        items = [t for ts, t in self.transcript if ts >= cutoff][-max_items:]
        if not items and self.transcript:
            items = [self.transcript[-1][1]]
        lines = [f"Them: {t}" for t in items]
        if lines:
            lines[-1] = "Them (LATEST): " + items[-1]
        return "\n".join(lines)

    def prior(self):
        return "\n---\n".join(self.answers[-2:])

    def latest_question(self, seconds=25):
        """The newest line, and the newest two joined (a question is often split by a pause)."""
        cutoff = time.time() - seconds
        items = [t for ts, t in self.transcript if ts >= cutoff][-2:]
        if not items:
            return []
        return [items[-1]] + ([" ".join(items)] if len(items) == 2 else [])

    def try_instant(self, texts, spoken=True):
        """Show a prepared answer if one genuinely fits. True if it did."""
        if not self.index:
            return False
        for text in texts:
            card, ms = self.index.answer(text, spoken=spoken)
            if card:
                self.claude.cancel()               # nothing older may paint over this
                self.cancel_auto()
                self.cur_answer = format_card(card)
                self.render_answer()
                self.answers.append(self.cur_answer)
                self.log(f"PREPARED ({ms:.1f} ms):\n{self.cur_answer}")
                self.status.config(text=f"Prepared answer in {ms:.1f} ms. F9 for a tailored one from Claude.")
                self.dot.config(fg=DIM)
                return True
        return False

    def manual(self):
        """F9 / Answer now: always Claude, for an answer tailored to the conversation."""
        self.cancel_auto()
        self.claude.ask(self.recent_transcript(), self.prior())

    def ask_typed(self, text=None, force_claude=False):
        q = text or self.entry.get().strip()
        if not q:
            return
        self.entry.delete(0, "end")
        self.cancel_auto()
        self.log(f"TYPED: {q}")
        if not force_claude and self.try_instant([q], spoken=False):
            return
        self.claude.ask(self.recent_transcript(), self.prior(), typed_question=q)

    def clear(self):
        self.transcript.clear()
        self.tx.delete("1.0", "end")

    def toggle_pause(self):
        self.listener.paused = not self.listener.paused
        self.pause_btn.config(text="Resume" if self.listener.paused else "Pause")
        self.status.config(text="Paused" if self.listener.paused else "Listening")

    def toggle_top(self):
        on = not self.root.attributes("-topmost")
        self.root.attributes("-topmost", on)
        self.top_btn.config(text="Pin" if on else "Unpinned")

    def cancel_auto(self):
        if self.pending_auto:
            self.root.after_cancel(self.pending_auto)
            self.pending_auto = None

    def schedule_auto(self):
        # A short wait in case the person keeps talking (new speech reschedules). The listener
        # has already waited for 0.8 s of silence before this utterance was cut, so 0.5 s here
        # is enough; it was 1.2 s, which added straight onto every answer.
        self.cancel_auto()
        self.pending_auto = self.root.after(500, self.fire_auto)

    def fire_auto(self):
        self.pending_auto = None
        if self.listener.paused:
            return
        self.claude.ask(self.recent_transcript(), self.prior())

    def render_answer(self):
        self.answer.delete("1.0", "end")
        for line in self.cur_answer.splitlines(keepends=True):
            m = re.match(r"^(Q:|SAY:|ANALOGY:|FOLLOW-UP:)(.*)", line, re.S)
            if m and m.group(1) == "Q:":
                self.answer.insert("end", line, "q")
            elif m and m.group(1) == "FOLLOW-UP:":
                self.answer.insert("end", line, "fu")
            elif m:
                self.answer.insert("end", m.group(1), "label")
                self.answer.insert("end", m.group(2))
            else:
                self.answer.insert("end", line)

    # ---- event pump (all UI updates happen here, on the Tk thread)
    def poll(self):
        try:
            while True:
                kind, data = ui_q.get_nowait()
                if kind == "status":
                    self.status.config(text=data)
                elif kind == "audio_dev":
                    self.log(f"AUDIO DEVICE: {data}")
                elif kind == "hearing":
                    self.dot.config(fg="#5bd67a" if data else DIM)
                    if data:
                        self.cancel_auto()
                elif kind == "heard":
                    self.transcript.append((time.time(), data))
                    self.tx.insert("end", data + "\n")
                    self.tx.see("end")
                    self.log(f"THEM: {data}")
                    texts = self.latest_question()
                    if self.auto.get() and is_new_question(texts):
                        if not self.try_instant(texts):
                            self.schedule_auto()
                elif kind == "hotkey":
                    self.manual()
                elif kind == "answer_start":
                    if data != self.claude.gen:
                        continue
                    self.cur_answer = ""
                    self.answer.delete("1.0", "end")
                    self.answer.insert("end", "Thinking...", "q")
                    self.dot.config(fg=ACCENT)
                elif kind == "first_words":
                    gen, secs = data
                    if gen == self.claude.gen:
                        self.status.config(text=f"Claude: first words in {secs:.1f} s")
                elif kind == "answer_delta":
                    gen, t = data
                    if gen == self.claude.gen:
                        self.cur_answer += t
                        self.render_answer()
                elif kind == "answer_err":
                    gen, t = data
                    if gen == self.claude.gen:
                        self.answer.insert("end", "\n[Claude error] " + t, "q")
                elif kind == "answer_done":
                    if data == self.claude.gen and self.cur_answer.strip():
                        self.answers.append(self.cur_answer.strip())
                        self.log("SUGGESTED:\n" + self.cur_answer.strip())
                    self.dot.config(fg=DIM)
        except queue.Empty:
            pass
        self.root.after(40, self.poll)


def main():
    exe = find_claude()
    if not exe:
        print("Could not find the `claude` CLI. Install Claude Code and log in first.")
        sys.exit(1)
    docs, names = load_docs()
    index = load_index(KB_DIR)
    print(f"Claude CLI: {exe}\nLoaded {len(names)} docs ({len(docs):,} chars): {names}")
    print(f"Prepared answers: {len(index.cards)} cards from {KB_DIR}")

    audio_q = queue.Queue()
    listener = Listener(audio_q)
    hint = WHISPER_HINT
    hint_file = os.path.join(DOCS_DIR, "whisper_hint.txt")
    if os.path.exists(hint_file):
        hint = open(hint_file, encoding="utf-8").read().strip() or WHISPER_HINT
    transcriber = Transcriber(audio_q, hint)

    root = tk.Tk()
    claude = Claude(exe, docs)
    if not ARGS.no_warm:
        claude.warm_up()
        claude.keep_warm()
    app = App(root, claude, listener, names, index)
    listener.start()
    transcriber.start()

    threading.Thread(target=hotkey_loop, daemon=True).start()
    root.mainloop()


def hotkey_loop():
    """System-wide hotkeys via Windows RegisterHotKey (works even while Meet has focus).
    F9 may need Fn on laptops, so Ctrl+Shift+Space is registered as well."""
    import ctypes
    import ctypes.wintypes as wt
    user32 = ctypes.windll.user32
    MOD_CONTROL, MOD_SHIFT, MOD_NOREPEAT = 0x2, 0x4, 0x4000
    keys = [(MOD_NOREPEAT, 0x78, "F9"), (MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT, 0x20, "Ctrl+Shift+Space")]
    for i, (mods, vk, name) in enumerate(keys, 1):
        if not user32.RegisterHotKey(None, i, mods, vk):
            print(f"Hotkey {name} unavailable (used by another app).")
    msg = wt.MSG()
    while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) != 0:
        if msg.message == 0x0312:          # WM_HOTKEY
            ui("hotkey")


if __name__ == "__main__":
    main()
