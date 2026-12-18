"""The desktop app: the Claude command, and the window's decisions (prepared vs Claude).
Run:  .venv\\Scripts\\python -m unittest discover -s tests -v
Set MEET_COPILOT_LIVE=1 to also time a real Claude answer (uses your Claude subscription)."""
import importlib
import json
import os
import subprocess
import sys
import time
import tkinter as tk
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)
sys.argv = ["app.py"]
app = importlib.import_module("app")


class ClaudeCommand(unittest.TestCase):
    def setUp(self):
        self.c = app.Claude(app.find_claude() or "claude", "(docs)")

    def test_no_argument_contains_a_newline(self):
        """Regression: through the npm shim (claude.cmd), cmd.exe cuts arguments at the first
        newline. The multi-line system prompt used to be an argument, so every flag after it -
        including --output-format stream-json - was lost, and no answer ever appeared."""
        for arg in self.c.command():
            self.assertNotIn("\n", arg)

    def test_prompt_passed_by_file(self):
        cmd = self.c.command()
        self.assertIn("--system-prompt-file", cmd)
        self.assertNotIn("--system-prompt", cmd)
        path = cmd[cmd.index("--system-prompt-file") + 1]
        with open(path, encoding="utf-8") as f:
            self.assertEqual(f.read(), app.SYSTEM_PROMPT)

    def test_output_flags_intact(self):
        cmd = self.c.command()
        self.assertEqual(cmd[cmd.index("--output-format") + 1], "stream-json")
        self.assertIn("--include-partial-messages", cmd)

    def test_prompt_is_about_this_interview(self):
        self.assertIn("DRAM", app.SYSTEM_PROMPT)
        self.assertIn("DRAM", app.WHISPER_HINT)
        self.assertIn("sense amplifier", app.WHISPER_HINT)

    def test_prefers_native_exe(self):
        exe = app.find_claude()
        if exe and os.path.exists(exe):
            self.assertTrue(exe.lower().endswith(".exe"), exe)


class LoadDocs(unittest.TestCase):
    def test_hint_file_is_not_sent_as_a_document(self):
        import tempfile
        from unittest import mock
        with tempfile.TemporaryDirectory() as d:
            for name, text in [("notes.md", "TCAD notes"), ("whisper_hint.txt", "Sentaurus, Spectre")]:
                with open(os.path.join(d, name), "w", encoding="utf-8") as f:
                    f.write(text)
            with mock.patch.object(app, "DOCS_DIR", d):
                text, names = app.load_docs()[:2]
        self.assertEqual(names, ["notes.md"])
        self.assertNotIn("Sentaurus", text)


class WarmUp(unittest.TestCase):
    def test_warm_up_uses_the_same_command_and_document_prefix(self):
        from unittest import mock
        sent = {}

        class P:
            def __init__(self, cmd, **kw):
                sent["cmd"] = cmd
                self.stdin = self

            def write(self, text):
                sent["msg"] = text

            def close(self):
                pass

            def wait(self, timeout=None):
                sent["done"] = True

        c = app.Claude("claude.exe", "DOC TEXT")
        with mock.patch.object(app.subprocess, "Popen", P):
            c.warm_up()
            for _ in range(100):
                if "done" in sent:
                    break
                time.sleep(0.01)
        self.assertEqual(sent["cmd"], c.command())
        self.assertTrue(sent["msg"].startswith(c._message("")))
        self.assertIn("DOC TEXT", sent["msg"])
        self.assertEqual(c.gen, 0, "a warm-up must never disown or replace a real answer")
        self.assertGreater(c.last_call, 0)


class QuestionDetection(unittest.TestCase):
    def test_requests_and_questions_trigger(self):
        for s in ["walk me through your FinFET project", "so tell me about HBM", "what is EUV lithography",
                  "okay, next topic: explain chiplets", "can you talk about high-k metal gate",
                  "I see you used Sentaurus", "give me an example of a yield excursion",
                  "describe a challenge you faced", "and how about LPDDR5", "define guard band"]:
            with self.subTest(s=s):
                self.assertTrue(app.QUESTION_RE.search(s))

    def test_small_talk_does_not(self):
        for s in ["okay great", "yes that makes sense", "thank you", "let me share my screen",
                  "we are a memory test team in Bangalore", "nice to meet you"]:
            with self.subTest(s=s):
                self.assertFalse(app.QUESTION_RE.search(s))


class FakeClaude:
    def __init__(self):
        self.gen, self.asked, self.cancelled = 0, [], 0

    def ask(self, transcript, prior, typed_question=None):
        self.gen += 1
        self.asked.append(typed_question or transcript)

    def cancel(self):
        self.gen += 1
        self.cancelled += 1


class FakeListener:
    paused = False


class Window(unittest.TestCase):
    """Drives the real Tk window with fake audio and a fake Claude."""

    @classmethod
    def setUpClass(cls):
        cls.root = tk.Tk()
        cls.root.withdraw()
        cls.index = app.load_index(app.KB_DIR)

    @classmethod
    def tearDownClass(cls):
        cls.root.destroy()

    def setUp(self):
        self.claude = FakeClaude()
        self.app = app.App(self.root, self.claude, FakeListener(), ["cv.pdf"], self.index)
        self.app.log = lambda line: None             # keep test runs out of sessions/

    def hear(self, text):
        app.ui("heard", text)
        self.app.poll()
        return self.app.answer.get("1.0", "end")

    def test_covered_question_answered_instantly_without_claude(self):
        shown = self.hear("So why does DRAM need to be refreshed?")
        self.assertIn("SAY:", shown)
        self.assertIn("leaks", shown)
        self.assertEqual(self.claude.asked, [])
        self.assertIsNone(self.app.pending_auto, "Claude must not be scheduled on a prepared answer")
        self.assertIn("Prepared answer in", self.app.status.cget("text"))

    def test_uncovered_question_goes_to_claude_fast(self):
        self.hear("How did you choose the air hole diameter in your fibre design?")
        self.assertIsNotNone(self.app.pending_auto)
        t0 = time.time()
        while self.app.pending_auto and time.time() - t0 < 2:
            self.root.update()
            time.sleep(0.01)
        waited = time.time() - t0
        self.assertEqual(len(self.claude.asked), 1)
        self.assertLess(waited, 0.9, f"auto-ask waited {waited:.2f}s; it used to wait 1.2 s")

    def test_personal_question_goes_to_claude(self):
        self.hear("Tell me about yourself?")
        self.assertIsNotNone(self.app.pending_auto)

    def test_prepared_answer_disowns_a_slow_claude_answer(self):
        self.claude.gen = 5                               # an answer is in flight
        self.hear("What are tRCD, tRP and tRAS?")
        self.assertGreater(self.claude.cancelled, 0)
        app.ui("answer_delta", (5, "STALE"))              # the old answer arrives late
        self.app.poll()
        self.assertNotIn("STALE", self.app.answer.get("1.0", "end"))

    def test_acknowledgement_after_a_question_does_nothing(self):
        """Mock interview: 'Good.' right after tRCD replaced the answer with the 'good hypothesis' card."""
        first = self.hear("What are tRCD, tRP and tRAS?")
        for ack in ["Good.", "Great, thank you.", "That makes sense.", "Okay.", "Right, I see."]:
            with self.subTest(ack=ack):
                self.assertEqual(self.hear(ack), first)
                self.assertIsNone(self.app.pending_auto)
        self.assertEqual(self.claude.asked, [])

    def test_mock_interview_lines(self):
        """Lines from the 18 Dec mock interview that went wrong."""
        shown = self.hear("So tell me about HBM and why it is used in AI accelerators.")
        self.assertIn("LPDDR, GDDR and HBM", shown)
        self.hear("I see you used Sentaurus for a FinFET design.")
        self.hear("Walk me through what you optimised.")
        self.assertIsNotNone(self.app.pending_auto, "her own project must go to Claude, not a card")

    def test_typed_question_prepared(self):
        self.app.entry.insert(0, "what is a shmoo plot")
        self.app.ask_typed()
        self.assertIn("shmoo", self.app.answer.get("1.0", "end").lower())
        self.assertEqual(self.claude.asked, [])

    def test_simpler_and_f9_always_ask_claude(self):
        self.app.ask_typed("Re-explain your last suggestion even more simply.", force_claude=True)
        self.app.manual()
        self.assertEqual(len(self.claude.asked), 2)

    def test_non_question_does_nothing(self):
        self.hear("Okay, great, thanks for that.")
        self.assertEqual(self.claude.asked, [])
        self.assertIsNone(self.app.pending_auto)


@unittest.skipUnless(os.environ.get("MEET_COPILOT_LIVE"), "set MEET_COPILOT_LIVE=1 to call Claude")
class LiveClaude(unittest.TestCase):
    def test_first_words_with_the_apps_exact_command(self):
        exe = app.find_claude()
        docs, _ = app.load_docs()
        c = app.Claude(exe, docs)
        msg = (f"<user_documents>\n{docs}\n</user_documents>\n\n<live_transcript_of_other_people>\n"
               "Them (LATEST): How did you validate your sensor model against measurements?\n"
               "</live_transcript_of_other_people>\n\nAnswer the LATEST question.\n")
        times = []
        for _ in range(3):
            p = subprocess.Popen(c.command(), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True, encoding="utf-8",
                                 creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            t0 = time.perf_counter()
            p.stdin.write(msg); p.stdin.close()
            first = None
            for line in p.stdout:
                try:
                    ev = json.loads(line)
                except ValueError:
                    continue
                e = ev.get("event", {})
                if ev.get("type") == "stream_event" and e.get("delta", {}).get("type") == "text_delta":
                    first = time.perf_counter() - t0
                    break
                if ev.get("type") == "result":
                    break
            p.kill()
            self.assertIsNotNone(first, "no streamed text: the command is broken")
            times.append(first)
        print(f"\n    Claude first words: {', '.join(f'{t:.2f}s' for t in times)}  ({os.path.basename(exe)})")
        self.assertLess(min(times), 2.0)


if __name__ == "__main__":
    unittest.main()
