"""Prepared-answer matching: coverage, transcript robustness, refusal to guess, speed.
Run:  .venv\\Scripts\\python -m unittest discover -s tests -v"""
import os
import sys
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)

from instant import format_card, load_index, speech_clean  # noqa: E402

INDEX = load_index(os.path.join(ROOT, "kb"))
ALL = load_index(os.path.join(ROOT, "kb"), include_personal=True)


def title(text, spoken=True):
    card, _ = INDEX.answer(text, spoken=spoken)
    return card["t"] if card else None


class Coverage(unittest.TestCase):
    def test_cards_loaded_and_personal_ones_held_back(self):
        self.assertEqual(len(ALL.cards), 116)
        personal = [c["t"] for c in ALL.cards if c.get("p")]
        self.assertEqual(len(personal), 6, personal)
        self.assertEqual(len(INDEX.cards), 110)

    def test_content_of_the_reference_links(self):
        """What the BCCI links actually teach: each question reaches the card that covers it."""
        cases = {
            "what was intel's first memory chip": "What were the first memory chips? Intel 3101, 1103 and the 1T-cell parts",
            "tell me about the intel 1103": "What were the first memory chips? Intel 3101, 1103 and the 1T-cell parts",
            "how did magnetic core memory work": "How was memory built before DRAM?",
            "what is a williams tube": "How was memory built before DRAM?",
            "what are ras and cas": "What is address multiplexing, and what are RAS and CAS?",
            "why is the address multiplexed": "What is address multiplexing, and what are RAS and CAS?",
            "what is a soft error": "What are soft errors in DRAM?",
            "how do alpha particles affect dram": "What are soft errors in DRAM?",
            "what is a voltage down converter": "How did DRAM circuit design evolve from 1K to gigabits?",
            "what is a 4f2 cell": "How has the DRAM cell kept shrinking? 8F2, 6F2, 4F2 and the capacitor",
            "what is dennard scaling": "Who invented DRAM and why does the patent matter?",
            "explain redirection and pipes": "Explain redirection, pipes and filters in the shell",
            "what does 2>&1 mean": "Explain redirection, pipes and filters in the shell",
            "how do you write a bash script": "How do you write a simple bash script?",
            "what does @reboot do in cron": "What are the cron fields, operators and special strings?",
            "how do you read a unified diff": "How do you read diff output?",
            "what are vim text objects": "Vim motions, operators and text objects",
            "what is the difference between a list and a tuple": "Python data types and language basics",
            "what are args and kwargs": "Python data types and language basics",
            "relative versus absolute path": "How do you move around the filesystem and manage files?",
            "what does pwd do": "What do the basic Linux commands do?",
            "how do you find a file in linux": "What do the basic Linux commands do?",
            "how do you check disk space": "What do the basic Linux commands do?",
            "what does whoami do": "What do the basic Linux commands do?",
            "what does chmod do": "File permissions and ownership in Linux",
            "how do you kill a process": "How do you manage processes and jobs on Linux?",
        }
        for ask, want in cases.items():
            with self.subTest(ask=ask):
                self.assertEqual(title(ask), want)

    def test_the_eight_listed_interview_questions(self):
        cases = {
            "Explain how a MOSFET works": "Explain how a MOSFET works.",
            "What is the difference between SRAM and DRAM?": "What is the difference between SRAM and DRAM?",
            "Explain the structure and operation of a DRAM cell":
                "Explain the structure and operation of a DRAM cell.",
            "Why does DRAM require refresh?": "Why does DRAM require refresh?",
            "What happens to DRAM retention at higher temperatures?":
                "What happens to DRAM retention at higher temperature?",
            "What are the purposes of a sense amplifier?": "What are the purposes of a sense amplifier?",
            "What are tRCD, tRP and tRAS?": "What are tRCD, tRP and tRAS?",
            "Why are semiconductor devices tested at different voltages and temperatures?":
                "Why are semiconductor devices tested at different voltages and temperatures?",
        }
        for ask, want in cases.items():
            with self.subTest(ask=ask):
                self.assertEqual(title(ask, spoken=False), want)
                self.assertEqual(title(ask, spoken=True), want)

    def test_every_table_area_answers(self):
        for ask, cat in [("pn junction", "SEMI"), ("threshold voltage", "SEMI"), ("cmos", "SEMI"),
                         ("flip flops", "DIGITAL"), ("state machines", "DIGITAL"),
                         ("wafer probe", "TEST"), ("failure bins", "TEST"),
                         ("pareto analysis", "YIELD"), ("root cause analysis", "YIELD"),
                         ("pandas", "PYTHON"), ("numpy", "PYTHON"),
                         ("standard deviation", "STATS"), ("correlation", "STATS"),
                         ("prompt engineering", "GENAI"), ("hypothesis formulation", "DEBUG"),
                         ("cron", "LINUX")]:
            with self.subTest(ask=ask):
                card, _ = INDEX.answer(ask, spoken=False)
                self.assertIsNotNone(card)
                self.assertEqual(card["c"], cat)


class Transcripts(unittest.TestCase):
    """What Whisper actually writes during a call."""

    def test_spoken_forms(self):
        cases = {
            "okay so next question, why do we need to refresh a dream": "Why does DRAM require refresh?",
            "what are t r c d, t r p and t r a s": "What are tRCD, tRP and tRAS?",
            "can you explain how a moss fet works": "Explain how a MOSFET works.",
            "what is a schmoo plot and how do you read one": "What is a shmoo plot and how do you read one?",
            "tell me about the sense amplifiers": "What are the purposes of a sense amplifier?",
            "what's the difference between s ram and d ram": "What is the difference between SRAM and DRAM?",
            "um how would you calculate yield": "How do you calculate yield?",
            "what is c p k": "What are Cp and Cpk?",
        }
        for ask, want in cases.items():
            with self.subTest(ask=ask):
                self.assertEqual(title(ask), want)

    def test_speech_clean(self):
        self.assertIn("trcd", speech_clean("T R C D"))
        self.assertIn("dram", speech_clean("a dream cell"))
        self.assertIn("mosfet", speech_clean("moss fet"))


class TechnicalYouQuestions(unittest.TestCase):
    """'you' alone does not make a question personal."""

    def test_still_answered(self):
        for ask, want in [("how would you calculate yield", "How do you calculate yield?"),
                          ("how would you find an outlier", "How do you detect outliers?"),
                          ("how do you debug a problem", "How do you approach debugging a problem?"),
                          ("can you explain setup and hold time", "What are setup time and hold time?")]:
            with self.subTest(ask=ask):
                self.assertEqual(title(ask), want)


class RefusesToGuess(unittest.TestCase):
    """Off-script or personal questions must go to Claude, never to a wrong card."""

    def test_off_script(self):
        for ask in ["how do you negotiate a salary offer",
                    "describe the CAP theorem for distributed databases",
                    "what time is the train to London tomorrow",
                    "what does sa stand for in sales analytics reporting",
                    "explain photolithography immersion scanners and their numerical aperture"]:
            with self.subTest(ask=ask):
                self.assertIsNone(title(ask))

    def test_personal_questions_go_to_claude(self):
        for ask in ["tell me about yourself",
                    "why do you want to work in semiconductors",
                    "tell me about a time you failed",
                    "tell me about a debugging example with numbers",
                    "tell me about your research on photonic crystal fibre sensors",
                    "have you ever worked with a probe card",
                    "what did you do in your internship",
                    "how did you validate your sensor model",
                    "why should we hire you for this test engineering role",
                    "what are your strengths",
                    "walk me through what you optimised",
                    "i see you used sentaurus for a finfet design",
                    "how did you choose the fin width",
                    "what do you know about gate all around transistors and why is the industry moving to them"]:
            with self.subTest(ask=ask):
                self.assertIsNone(title(ask), "a generic card would be read out as her own experience")


class Speed(unittest.TestCase):
    def test_match_well_inside_budget(self):
        qs = ["why does dram need refresh", "what are t r c d t r p and t r a s",
              "how do you negotiate a salary offer", "explain the structure of a dram cell",
              "what is a shmoo plot"] * 200
        for q in qs[:50]:
            INDEX.answer(q)
        times = []
        for q in qs:
            t0 = time.perf_counter()
            INDEX.answer(q)
            times.append((time.perf_counter() - t0) * 1000)
        times.sort()
        p95 = times[int(len(times) * 0.95)]
        print(f"\n    instant match: p50 {times[len(times) // 2]:.2f} ms, p95 {p95:.2f} ms")
        self.assertLess(p95, 20, "budget is 1500-2000 ms; matching must be a rounding error")


class Format(unittest.TestCase):
    def test_same_shape_as_claude_answers(self):
        card, _ = INDEX.answer("why does dram require refresh", spoken=False)
        out = format_card(card).splitlines()
        self.assertTrue(out[0].startswith("Q: "))
        self.assertTrue(out[1].startswith("SAY: "))
        self.assertTrue(out[2].startswith("- "))
        self.assertTrue(out[-1].startswith("FOLLOW-UP: "))
        self.assertNotIn("Follow-up: Follow-up", format_card(card))


if __name__ == "__main__":
    unittest.main()
