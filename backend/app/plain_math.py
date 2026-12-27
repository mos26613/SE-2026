"""Math as plain text, for the appeal analysis and letter (Bug AB#640).

The appeal prompts ask Gemini for plain-text math (appeal-analysis v2, appeal-letter v4), but a model
can still write LaTeX such as `$f''(x) = \\frac{1}{x}$` or `\\lim_{x\\to 1}`. A student can't send that
to a lecturer, so this turns the common LaTeX into text that reads as it is: `f''(x) = 1/x`,
`lim x→1`. Text without LaTeX is returned unchanged.
"""
from __future__ import annotations

import re

# Commands that become a symbol (or a word). Longest names first, so \leq is not read as \le + q.
_SYMBOLS = {
    "infty": "∞", "pm": "±", "mp": "∓", "to": "→", "rightarrow": "→", "Rightarrow": "⇒",
    "leftarrow": "←", "Leftarrow": "⇐", "iff": "⇔", "Leftrightarrow": "⇔", "implies": "⇒",
    "leq": "≤", "le": "≤", "geq": "≥", "ge": "≥", "neq": "≠", "ne": "≠", "approx": "≈",
    "cdot": "·", "times": "×", "div": "÷", "in": "∈", "notin": "∉", "subseteq": "⊆", "subset": "⊂",
    "cup": "∪", "cap": "∩", "forall": "∀", "exists": "∃", "emptyset": "∅", "varnothing": "∅",
    "partial": "∂", "nabla": "∇", "int": "∫", "sum": "Σ", "prod": "Π",
    "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "Delta": "Δ", "epsilon": "ε",
    "varepsilon": "ε", "theta": "θ", "lambda": "λ", "mu": "μ", "pi": "π", "sigma": "σ", "phi": "φ",
    "omega": "ω", "ldots": "...", "cdots": "...", "dots": "...",
    "lim": "lim", "sin": "sin", "cos": "cos", "tan": "tan", "ln": "ln", "log": "log", "exp": "exp",
    "max": "max", "min": "min", "sup": "sup", "inf": "inf",
    "left": "", "right": "", "quad": " ", "qquad": " ", ",": " ", ";": " ", "!": "",
}
_COMMAND = re.compile(r"\\(" + "|".join(sorted(map(re.escape, _SYMBOLS), key=len, reverse=True)) + r")(?![A-Za-z])")
_GROUP = r"\{([^{}]*)\}"
_FRAC = re.compile(r"\\[dt]?frac\s*" + _GROUP + r"\s*" + _GROUP)
_SQRT = re.compile(r"\\sqrt\s*" + _GROUP)
_TEXT = re.compile(r"\\(?:text|mathrm|mathbf|mathit|operatorname)\s*" + _GROUP)
_SUB = re.compile(r"_" + _GROUP)
_SUP = re.compile(r"\^" + _GROUP)
_INLINE = re.compile(r"\$\$?(.+?)\$\$?|\\\((.+?)\\\)|\\\[(.+?)\\\]", re.S)


def _simple(text: str) -> str:
    """`(…)` around anything longer than one character or number, so 1/(x+1) keeps its meaning."""
    text = text.strip()
    return text if re.fullmatch(r"[\w.']+|[^\s]", text) else f"({text})"


def _power(text: str) -> str:
    """x^{2} → x^2, but x^{2n} → x^(2n)."""
    text = text.strip()
    return text if re.fullmatch(r"\d+|\w", text) else f"({text})"


def _math(expr: str) -> str:
    """One LaTeX expression as plain text."""
    for _ in range(3):  # nested \frac{\sqrt{x}}{2}: inner groups first, a few levels deep
        expr = _FRAC.sub(lambda m: f"{_simple(m[1])}/{_simple(m[2])}", expr)
        expr = _SQRT.sub(lambda m: f"√{_simple(m[1])}", expr)
        expr = _TEXT.sub(lambda m: m[1], expr)
    expr = _COMMAND.sub(lambda m: _SYMBOLS[m[1]], expr)
    expr = _SUB.sub(lambda m: f" {m[1].strip()}", expr)  # \lim_{x→1} → lim x→1
    expr = _SUP.sub(lambda m: "^" + _power(m[1]), expr)
    expr = expr.replace("\\", "").replace("{", "").replace("}", "")
    expr = re.sub(r"\s*→\s*", "→", expr)
    return re.sub(r"[ \t]{2,}", " ", expr).strip()


def plain_math(text: str) -> str:
    """`text` with LaTeX math turned into plain text; anything else unchanged."""
    if "\\" not in text and "$" not in text:
        return text
    text = _INLINE.sub(lambda m: _math(next(g for g in m.groups() if g is not None)), text)
    # LaTeX written without $ around it: only the commands are touched, never other backslashes' text.
    if "\\" in text:
        text = _math_outside(text)
    return text


def _math_outside(text: str) -> str:
    text = _FRAC.sub(lambda m: f"{_simple(m[1])}/{_simple(m[2])}", text)
    text = _SQRT.sub(lambda m: f"√{_simple(m[1])}", text)
    text = _COMMAND.sub(lambda m: _SYMBOLS[m[1]], text)
    text = re.sub(r"(lim|sum|int|Σ|∫)_" + _GROUP, lambda m: f"{m[1]} {m[2].strip()}", text)
    return re.sub(r"(?<=\w)\s*→\s*(?=[\w±∞-])", "→", text)
