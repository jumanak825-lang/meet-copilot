# Meet Copilot

A small Windows desktop app that listens to a video call (Google Meet, Zoom, Teams, anything that plays through your speakers), transcribes what the other people say, and shows you a short, ready-to-say answer on screen — grounded in **your own documents** (resume, research papers, notes).

- 🎧 Hears the call audio directly from your speakers/headphones — no bot joins the meeting
- 📝 Transcribes locally on your CPU (no GPU needed, no audio leaves your laptop)
- 🧠 Answers with Claude using your **Claude subscription** via the Claude Code CLI — no paid API key
- 📄 Reads PDFs, Word files and text/Markdown files you drop into a folder
- ⚡ **Prepared answers in under 1 ms** for 95 common DRAM / semiconductor / test / yield / Python / Linux interview questions (`kb/`)
- ⚡ Anything else: Claude's first words in **~1.3–1.9 s** (measured on a laptop, `claude.exe`, Sonnet)

```
┌──────────────────────────────────────────────┐
│ ● Listening to your speakers…   Pin Pause ☑Auto│
│ Docs: resume.pdf, paper.pdf, notes.md         │
│┌────────────────────────────────────────────┐│
││ Q: Why did you use a genetic algorithm?     ││
││ SAY: I compared three optimisers on the …   ││
││ - GA needed 5,000 evaluations vs 11,000+ …  ││
││ ANALOGY: The surrogate is a practice …      ││
│└────────────────────────────────────────────┘│
│ [Answer now (F9 / Ctrl+Shift+Space)] [Simpler]│
│ Heard: "So why genetic algorithm and not …"   │
│ [ type a question here…                ][Ask]│
└──────────────────────────────────────────────┘
```

---

## How it works

```
Speakers (call audio)
   │  WASAPI loopback capture (PyAudioWPatch)
   ▼
Voice-activity detection (energy-based, cuts at pauses)
   │
   ▼
Speech-to-text: faster-whisper "base.en" on CPU (int8)
   │
   ▼
Question detection ─► prepared answer from kb/ (instant, < 1 ms)
                     └► if no confident match, or a personal question:
                        Claude Code CLI (`claude -p`, streaming)
                        + your documents from ./docs
   │
   ▼
Always-on-top Tkinter window shows Q / SAY / key points / analogy
```

- Only the **other people's** voices are captured (whatever plays through your speakers). Your microphone is never recorded.
- **Prepared answers** (`kb/dram_interview.json`) are used only when the question clearly matches a card: most of its words must hit a card's title or aliases. Questions about *you* ("why do you want…", "tell me about a time you…", "your research…") always go to Claude, so a generic card is never read out as your own experience. The status line says which tier answered; press **F9** for a tailored Claude answer anyway.
- Every Claude answer is generated fresh with your documents + the last ~2.5 minutes of transcript as context. Nothing is "trained"; edit the docs and restart to change what it knows.

## Requirements

| What | Why |
|---|---|
| **Windows 10/11** | Uses WASAPI loopback audio capture and Windows global hotkeys |
| **Python 3.12** ([python.org](https://www.python.org/downloads/)) | 3.13+ may lack wheels for the speech libraries |
| **Claude Code CLI**, logged in with a Claude Pro/Max subscription ([install guide](https://docs.claude.com/en/docs/claude-code/setup)) | Generates the answers. The app auto-detects `claude` on PATH, in `~\.local\bin`, or inside the VS Code Claude Code extension |
| ~1 GB free disk, ~1 GB RAM | Python packages + the 150 MB Whisper model (downloaded automatically on first run) |

## Setup (one time)

1. **Install Python 3.12** — tick *"Add python.exe to PATH"* during install.
2. **Install Claude Code and log in** — open a terminal and run `claude` once; sign in with your Claude account.
3. **Get the code**
   ```bash
   git clone https://github.com/jumanak825-lang/meet-copilot.git
   cd meet-copilot
   ```
4. **Install dependencies** — double-click **`setup.bat`** (or run it in a terminal). It creates a `.venv` folder and installs everything from `requirements.txt`.
5. **Add your documents** — put your resume, papers, notes etc. into the **`docs`** folder.
   Supported: `.pdf`, `.docx`, `.txt`, `.md`. Tip: a Markdown file with likely questions, key numbers and talking points works very well.

## Using it

1. Double-click **`run.bat`**. (Optional: right-click → *Send to → Desktop (create shortcut)*.)
   A minimised console window opens — leave it running; closing it closes the app.
2. Wait ~20 s until the status line says **"Listening to your speakers…"**. There is no start button — it listens automatically.
3. Join your call as usual and place the Copilot window beside it (it stays on top).
4. When someone asks a question, the answer appears automatically. The dot turns **green** while it hears speech.

### Controls

| Control | What it does |
|---|---|
| **F9** or **Ctrl + Shift + Space** | Ask Claude about the latest question right now, even if a prepared answer is showing (works even while the meeting window is focused; on many laptops F9 needs **Fn**) |
| **Answer now** button | Same as the hotkey |
| **Simpler** | Re-explain the last answer more simply |
| Text box + **Ask** | Type a question if the audio was misheard |
| **Auto** checkbox | Untick to answer only when you press the hotkey |
| **Pause / Resume** | Stop / restart listening |
| **Pin** | Toggle always-on-top |
| **Clear** | Clear the transcript |

### Answer format

```
Q: <the question, cleaned up>
SAY: <2–3 sentences you can say, first person>
- <supporting fact from your documents>
- <second point / deeper detail if they probe>
ANALOGY: <everyday analogy for technical topics>
```
Facts about you come only from your documents. If something isn't covered, the answer is marked `(not in docs)` so you know not to read it as fact.

### Command-line options

```bash
run.bat --whisper small.en     # more accurate speech recognition (slower: tiny.en | base.en | small.en)
run.bat --model haiku          # Claude model alias: sonnet (default) | haiku | opus
run.bat --name "Your Name"     # lets Claude phrase answers as you
run.bat --threshold 0.01       # raise if background noise keeps triggering the green dot
run.bat --no-warm              # skip the warm-up Claude call at launch and every 4 idle minutes
```

## Tips & troubleshooting

- **Test before the real call:** play a YouTube interview — the "Heard" box should fill and answers should appear.
- **Dot stays grey while *you* talk** — expected; it only listens to the call audio, not your mic.
- **Dot stays grey while others talk** — check you're not muted, and start the app *after* plugging in headphones/Bluetooth (it listens to the default output device at startup).
- **Transcript is garbled** — the Whisper vocabulary hint helps with jargon: edit `WHISPER_HINT` at the top of `app.py` with terms from your field. Or try `--whisper small.en`.
- **"Could not find the claude CLI"** — install Claude Code and make sure `claude` runs in a terminal.
- **Stuck on "Thinking…"** — earlier versions passed the system prompt on the command line, and Windows' `claude.cmd` shim cut it at the first newline, so no answer arrived. The app now passes it with `--system-prompt-file` and prefers the native `claude.exe`. If it still hangs, run `claude -p hi` in a terminal: an expired sign-in shows there (`claude auth login` fixes it).
- **Screen sharing** — the window is a normal window; share a single tab/window, not your whole screen, if you don't want it visible.
- Transcripts and suggested answers of each session are saved in `sessions/` (git-ignored).

## Customising

- `SYSTEM_PROMPT` in `app.py` controls the answer style (it's tuned for interviews/discussions with possibly non-technical listeners).
- `WHISPER_HINT` primes speech recognition with domain terms (DRAM, tRCD, shmoo, Cpk…). Put your own in `docs/whisper_hint.txt` to override it without editing code.
- **Prepared answers** live in `kb/dram_interview.json`. They're generated from the web copilot's card files: edit `web/kb.js` / `web/kb2.js`, then run `node tools/export_kb.js`. Cards marked `"p": 1` are personal (HR, "your own debugging story") and are never answered from the card.
- `MAX_DOC_CHARS` caps how much document text is sent per answer (~90k tokens by default).

## Web version

`web/` is the same card set as a single page: type or dictate a question and the answer appears as you type, with a Claude fallback when it runs as a Claude artifact. Open `web/index.html` in a browser.

## Tests

```bash
.venv\Scripts\python -m unittest discover -s tests        # instant tier + the app window (no Claude calls)
set MEET_COPILOT_LIVE=1 & .venv\Scripts\python -m unittest tests.test_app   # also measures Claude's first words
cd web && npm install && npm test                          # 233 card checks, UI paths, lint
npm run test:browser                                       # real Chrome (set CHROME_PATH if not auto-found)
```

## Tools & libraries used

| Tool | Role |
|---|---|
| [Claude Code CLI](https://docs.claude.com/en/docs/claude-code/overview) (`claude -p`, `stream-json`) | Answer generation using a Claude subscription, streamed token-by-token |
| [faster-whisper](https://github.com/SYSTRAN/faster-whisper) (CTranslate2, int8 on CPU) | Local speech-to-text |
| [PyAudioWPatch](https://github.com/s0d3s/PyAudioWPatch) | WASAPI loopback capture of speaker output |
| NumPy | Audio processing, resampling, voice-activity detection |
| [PyMuPDF](https://github.com/pymupdf/PyMuPDF) / pypdf | PDF text extraction |
| python-docx | Word document text extraction |
| Tkinter | Desktop UI |
| Windows `RegisterHotKey` (ctypes) | System-wide hotkeys |

## Privacy

- Audio is processed **locally**; only the transcribed text and your documents are sent to Claude (through your own Claude Code login).
- Your `docs/` and `sessions/` folders are git-ignored and never committed.
- Be considerate: let people know when you're transcribing a conversation, and follow the rules of any interview, exam or meeting you use it in.

## License

MIT
