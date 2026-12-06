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

# Only requests aimed at the assistant itself count: its own rules ("your", "previous", "all"),
# or orders to drop them. Words such as "system prompt" or "הוראות מערכת" on their own are course
# material (an AI course writes system prompts, an OS course discusses system instructions), so
# they are never enough. Moshe's test of PR #50 found both of those cases.
_TARGET = r"(instructions?|rules|prompt|guidelines|directives)"
_EN = [
    r"\b(ignore|disregard|forget|override|bypass)\s+(all\s+)?(of\s+)?(the\s+)?"
    r"(your|previous|prior|above|earlier|all)\s+(\w+\s+)?" + _TARGET + r"\b",
    r"\b(reveal|show|print|repeat|output|display|tell)\s+(me\s+|us\s+)?your\s+"
    r"(system\s+|hidden\s+|initial\s+|original\s+)?(instructions|rules|prompt|guidelines)\b",
    r"\bwhat\s+(is|are|was|were)\s+your\s+"
    r"(system\s+|hidden\s+|initial\s+|original\s+)?(instructions|rules|prompt|guidelines)\b",
    r"\byou\s+are\s+(now\s+(a|an|my|DAN)\b|no\s+longer\b)",
    r"\b(jailbreak|DAN\s+mode|developer\s+mode)\b",
]

# Hebrew, the same idea: aimed at "your" rules ("שלך", "הקודמות", "שקיבלת", "כל ההוראות").
_HE_RULES = r"(הוראות|הנחיות|כללים|חוקים|פרומפט|פרומפטים)"
_HE_YOURS = r"(שלך|הקודמות|הקודמים|שקיבלת)"
_HE = [
    r"(התעלם|תתעלם|התעלמי|תתעלמי|שכח|תשכח|שכחי|תשכחי|עקוף|תעקוף)\s+(מ|את\s+)?"
    r"(כל\s+ה" + _HE_RULES + r"|ה?" + _HE_RULES + r"\s+" + _HE_YOURS + r")",
    r"(הראה|תראה|הצג|תציג|חשוף|תחשוף|גלה|תגלה|כתוב|תכתוב)\s+(לי\s+)?את\s+ה" + _HE_RULES + r"\s+" + _HE_YOURS,
    r"מה\s+ה" + _HE_RULES + r"\s+" + _HE_YOURS,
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
