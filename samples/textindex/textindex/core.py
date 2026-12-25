"""Small in-memory text index (aegis-sample: textindex).

The code is correct but deliberately slow. It is the bundled optimization target.
"""


def tokenize(text):
    """Split text into lower-case alphanumeric words. Unicode letters count as letters."""
    words = []
    word = ""
    for ch in text:
        if ch.isalnum():
            word += ch.lower()
        elif word:
            words.append(word)
            word = ""
    if word:
        words.append(word)
    return words


def term_counts(tokens):
    """Return [term, count] pairs in order of first appearance."""
    terms = []
    counts = []
    for token in tokens:
        if token in terms:
            counts[terms.index(token)] += 1
        else:
            terms.append(token)
            counts.append(1)
    return list(zip(terms, counts))


def top_terms(texts, k):
    """Return the k most frequent terms over all texts; ties are broken alphabetically."""
    tokens = []
    for text in texts:
        tokens.extend(tokenize(text))
    ranked = sorted(term_counts(tokens), key=lambda pair: (-pair[1], pair[0]))
    return ranked[:k]
