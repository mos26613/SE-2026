"""PII anonymization helper for prompts sent to external AI services."""
import re


def _is_valid_israeli_id(raw_id: str) -> bool:
    digits = re.sub(r"\D", "", raw_id)
    if len(digits) != 9:
        return False
    total = 0
    for idx, ch in enumerate(digits):
        num = int(ch) * (1 if idx % 2 == 0 else 2)
        if num > 9:
            num -= 9
        total += num
    return total % 10 == 0


class Anonymizer:
    """Replaces sensitive identifiers with placeholders and restores them in responses."""

    _ID_PATTERN = re.compile(r"\b\d{8}-?\d\b")

    def __init__(self) -> None:
        self._to_placeholder: dict[str, str] = {}
        self._to_original: dict[str, str] = {}

    def anonymize(self, text: str | None) -> str | None:
        if text is None:
            return None

        def _replace(match: re.Match) -> str:
            token = match.group(0)
            normalized = re.sub(r"\D", "", token)
            if not _is_valid_israeli_id(normalized):
                return token
            if normalized not in self._to_placeholder:
                placeholder = f"[ID_{len(self._to_placeholder) + 1}]"
                self._to_placeholder[normalized] = placeholder
                self._to_original[placeholder] = normalized
            return self._to_placeholder[normalized]

        return self._ID_PATTERN.sub(_replace, text)

    def restore(self, text: str | None) -> str | None:
        if text is None:
            return None
        restored = text
        for placeholder, original in self._to_original.items():
            restored = restored.replace(placeholder, original)
        return restored