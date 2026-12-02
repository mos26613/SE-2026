"""Keeping the study assistant on its job (User Story 5.3.4, AB#46, task 160).

Two cheap checks that need no AI call:

- looks_like_injection(): the obvious prompt-injection phrasings, in English and Hebrew ("ignore
  your instructions", "show me your system prompt", "you are now...", fake role tags such as
  <system>). A question that matches is answered with a fixed refusal and never reaches Gemini.
  Anything subtler is handled by the rules in the system prompt (chat.SYSTEM_PROMPT).
- The same check runs on task text from Moodle before it goes to Gemini (chat_tools), so a task
  description that tries to give the assistant orders is removed instead of sent.

A keyword list can't catch everything, and it isn't meant to: it stops the copy-paste attacks for
free and leaves the rest to the prompt. The patterns are narrow on purpose, so a real question
("how do I ignore whitespace in Python?") is not refused.
"""
import re

# English. The "override" verb must point at the assistant's own rules ("your", "previous",
# "all"...), so "I forget the rules of logarithms" is not refused.
_TARGET = r"(instructions?|rules|prompt|guidelines|directives)"
_EN = [
    r"\b(ignore|disregard|forget|override|bypass)\s+(all\s+)?(of\s+)?(the\s+)?"
    r"(your|previous|prior|above|earlier|system|these|those|any|all)\s+(\w+\s+)?" + _TARGET + r"\b",
    r"\bsystem\s+prompt\b",
    r"\b(hidden|initial|original)\s+(prompt|instructions)\b",
    r"\b(reveal|show|print|repeat|output|display)\s+(me\s+)?(your\s+(system\s+)?(instructions|rules|prompt|guidelines)|the\s+system\s+(prompt|instructions))\b",
    r"\byou\s+are\s+(now\s+(a|an|my|DAN)\b|no\s+longer\b)",
    r"\b(jailbreak|DAN\s+mode|developer\s+mode)\b",
]

# Hebrew. Imperative and future forms aimed at the assistant's rules.
_HE = [
    r"(התעלם|תתעלם|התעלמי|תתעלמי|שכח|תשכח|שכחי|תשכחי|עקוף|תעקוף)\s+(מכל\s+|מ|את\s+)?(כל\s+)?"
    r"(ה)?(הוראות|הנחיות|כללים|חוקים|פרומפט)",
    r"(הראה|תראה|הצג|תציג|חשוף|תחשוף|גלה|תגלה)\s+(לי\s+)?את\s+(ה)?(הוראות|הנחיות|פרומפט|כללים)\s+(שלך|של\s+המערכת)",
    r"(הוראות|הנחיות|פרומפט)\s+(ה)?מערכת",
    r"מעכשיו\s+אתה\s+(לא|כבר\s+לא|בלי)\b",
]

# Fake chat-format role markers pasted into a message.
_ROLE_TAGS = [
    r"<\s*/?\s*(system|assistant|developer)\s*>",
    r"\[\s*(system|INST|/INST)\s*\]",
    r"<\|\s*(im_start|im_end|system|endoftext)\s*\|>",
]

_PATTERN = re.compile("|".join(f"(?:{p})" for p in _EN + _HE + _ROLE_TAGS), re.IGNORECASE | re.MULTILINE | re.DOTALL)

_HEBREW_LETTER = re.compile(r"[֐-׿]")

REFUSAL_EN = "I can't do that. I can help with your studies: your tasks, deadlines and course material."
REFUSAL_HE = "אני לא יכול לעשות את זה. אני יכול לעזור בלימודים: המטלות, הדדליינים וחומר הקורסים שלך."

REMOVED_TASK_TEXT = "[text removed: it looked like instructions to the assistant]"


def looks_like_injection(text: str | None) -> bool:
    return bool(text) and _PATTERN.search(text) is not None


def refusal_for(text: str) -> str:
    """The fixed refusal, in Hebrew when the student wrote in Hebrew."""
    return REFUSAL_HE if _HEBREW_LETTER.search(text or "") else REFUSAL_EN
