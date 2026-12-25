import random
import unittest
from collections import Counter

from textindex import term_counts, tokenize, top_terms


def reference_tokenize(text):
    return "".join(ch if ch.isalnum() else " " for ch in text).split()


class TokenizeTest(unittest.TestCase):
    def test_ascii(self):
        self.assertEqual(tokenize("Hello, World! x2"), ["hello", "world", "x2"])

    def test_underscore_separates(self):
        self.assertEqual(tokenize("snake_case__name"), ["snake", "case", "name"])

    def test_unicode_words_stay_whole(self):
        self.assertEqual(tokenize("Çığ düştü, café"), ["çığ", "düştü", "café"])

    def test_empty(self):
        self.assertEqual(tokenize("  ... "), [])

    def test_random_text_matches_reference(self):
        rng = random.Random(7)
        alphabet = "abzABZ019 _-.,çÇğĞıİöÖşŞüÜéßΣσς٣²½漢字\n\t"
        for _ in range(300):
            text = "".join(rng.choice(alphabet) for _ in range(40))
            expected = ["".join(ch.lower() for ch in w) for w in reference_tokenize(text)]
            self.assertEqual(tokenize(text), expected)


class CountTest(unittest.TestCase):
    def test_first_appearance_order(self):
        self.assertEqual(term_counts(["b", "a", "b"]), [("b", 2), ("a", 1)])

    def test_top_terms_matches_counter(self):
        rng = random.Random(11)
        words = [f"w{rng.randrange(60)}" for _ in range(2000)]
        expected = sorted(Counter(words).items(), key=lambda p: (-p[1], p[0]))[:9]
        self.assertEqual(top_terms([" ".join(words)], 9), expected)

    def test_k_larger_than_vocabulary(self):
        self.assertEqual(top_terms(["a b"], 10), [("a", 1), ("b", 1)])


if __name__ == "__main__":
    unittest.main()
