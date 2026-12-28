"""Tests for plain_math (Bug AB#640): LaTeX in the appeal analysis and letter becomes plain text."""
import pytest

from app.plain_math import plain_math


@pytest.mark.parametrize(
    "latex,plain",
    [
        (r"$f''(x) = (14-2x)/(1-x)^4$", "f''(x) = (14-2x)/(1-x)^4"),
        (r"$\lim_{x\to 1}$ ו-$\lim_{x\to \pm\infty}$", "lim x→1 ו-lim x→±∞"),
        (r"lim_{x\to 1} בלי דולרים", "lim x→1 בלי דולרים"),
        (r"$\frac{1}{x+1}$", "1/(x+1)"),
        (r"$\dfrac{\sqrt{x}}{2}$", "(√x)/2"),
        (r"$\sqrt{x^2+1}$", "√(x^2+1)"),
        (r"$x^{2n}$ ו-$e^{2}$", "x^(2n) ו-e^2"),
        (r"$a \leq b \neq c$", "a ≤ b ≠ c"),
        (r"\(x \in A\)", "x ∈ A"),
        (r"$\text{if } x > 0$", "if x > 0"),
    ],
)
def test_latex_becomes_plain_text(latex, plain):
    assert plain_math(latex) == plain


@pytest.mark.parametrize("text", ["אין כאן מתמטיקה.", "המחיר 5$ בלבד", "f'(x) = 2x, x→∞", ""])
def test_text_without_latex_is_unchanged(text):
    assert plain_math(text) == text
