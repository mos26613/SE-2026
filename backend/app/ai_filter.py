"""The AI step: send the scraped tasks to Gemini and get back a verdict for each one.

Gemini decides whether each item is a real task for the student, sorts it into a
category, rates its priority and writes a one-line summary.

Privacy rule (ADR 0003): personal data such as ID numbers is replaced with
placeholders before anything is sent, and put back in Gemini's answer here on the
server. If anonymization fails, Gemini is not called at all.

Design rule: the AI never blocks saving. If there is no key, Gemini is down,
or it answers with something we can't parse, we return an empty result and the
tasks are saved without AI fields.
"""
import json
import logging

from pydantic import TypeAdapter, ValidationError

from . import ai_gateway, log_privacy
from .anonymizer import Anonymizer
from .config import Settings
from .models import AIResult, TaskIn

log = logging.getLogger(__name__)

SYSTEM_PROMPT = """You help university students organize their Moodle assignments.
You get a JSON list of items scraped from Moodle. For EACH item return an object with:
- moodle_id: copied exactly from the input
- is_relevant: true if it is something the student must do or prepare for
  (assignment, exam, quiz, project, required reading); false for announcements,
  forum posts, general course info, or duplicates of another item in the list
- category: one of homework, exam, project, quiz, reading, other
- priority: 1 (low) to 5 (urgent), based on how soon it is due and how important it sounds
  (exams and final projects are usually 4-5)
- summary: one short sentence describing what to do, in the same language as the title
Items may be in Hebrew or English. Return ONLY a JSON array, one object per input item."""

_results_adapter = TypeAdapter(list[AIResult])

# How long to wait before the gateway's one retry when Google is busy (tests set it to 0).
RETRY_DELAY_SECONDS = ai_gateway.DEFAULT_RETRY_DELAY_SECONDS


def _task_for_prompt(task: TaskIn, anon: Anonymizer) -> dict:
    # moodle_id is Moodle's own number, not personal data, and we need it unchanged to
    # match Gemini's answers back to the tasks. Every free-text field is anonymized.
    return {
        "moodle_id": task.moodle_id,
        "title": anon.anonymize(task.title),
        "course_name": anon.anonymize(task.course_name),
        "description": anon.anonymize((task.description or "")[:1500]),  # keep the prompt small
        "due_date": task.due_date.isoformat() if task.due_date else None,
    }


def classify_tasks(tasks: list[TaskIn], settings: Settings) -> dict[str, AIResult]:
    """Return {moodle_id: AIResult}. Empty dict means the AI step was skipped or failed."""
    if not tasks or not settings.gemini_api_key:
        return {}

    # Anonymize first, outside the Gemini error handling: if this fails we must not
    # send anything, and the tasks are still saved without AI fields.
    anon = Anonymizer()
    try:
        contents = json.dumps([_task_for_prompt(t, anon) for t in tasks], ensure_ascii=False)
    except Exception as e:  # AnonymizationError, or any other bug while building the prompt
        log.error("Anonymization failed, not calling Gemini: %s", log_privacy.describe_error(e))
        return {}

    try:
        # All Gemini calls go through the AI Gateway (US 5.1.1): client setup, the retry on a busy
        # server and the logging are there.
        types = ai_gateway.types()
        client = ai_gateway.client(settings)

        def call(thinking_level: str):
            config = types.GenerateContentConfig(
                system_instruction=SYSTEM_PROMPT,
                response_mime_type="application/json",
                temperature=0.1,
            )
            if thinking_level:
                config.thinking_config = types.ThinkingConfig(thinking_level=thinking_level.upper())
            return ai_gateway.generate(
                client, settings, contents, config, purpose="task-filter", retry_delay=RETRY_DELAY_SECONDS
            )

        try:
            response = call(settings.gemini_thinking_level)
        except Exception as e:
            # Some models don't accept a thinking level; retry once with the model's default.
            if settings.gemini_thinking_level and "thinking" in str(e).lower():
                log.info("Model rejected thinking level, retrying without it")
                response = call("")
            else:
                raise
        results = _results_adapter.validate_json(response.text or "[]")
    except ValidationError as e:
        # Only the fields and error types: the pydantic error would quote Gemini's answer (US 1.3.4).
        log.warning("Gemini returned data in an unexpected shape: %s", log_privacy.describe_error(e))
        return {}
    except Exception as e:  # network error, bad key, quota, timeout...
        log.warning("Gemini call failed, saving tasks without AI fields: %s", e)
        return {}

    known_ids = {t.moodle_id for t in tasks}
    return {
        r.moodle_id: r.model_copy(update={"summary": anon.restore(r.summary)})
        for r in results
        if r.moodle_id in known_ids
    }
