"""POST /api/appeals/analyze: grounds for an appeal (User Story 5.4.1, AB#47).
POST /api/appeals/letter: a formal appeal letter (User Story 5.4.2, AB#48).
POST /api/appeals/letter/stream: the same letter, sent while it is written (User Story 5.4.3, AB#49).
POST /api/appeals/analyze-with-pages: the analysis with the exam pages attached (User Story 5.4.5,
AB#585). The pages are checked by content_guard (US 5.2.4) before any AI call.

Login required. The body must say confirmed=true: the dashboard sends it only after the student
reviewed exactly this text and ticked the confirmation box. Nothing is stored.

Both count toward the student's daily AI quota and have a per-minute limit (US 5.1.2, AB#36, see
ai_quota.py). Only the token counts are saved, never the texts.
"""
import contextvars
import json
import logging
import queue
import threading
from typing import AsyncIterator

import anyio

from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.responses import StreamingResponse

from .. import ai_quota, appeal, appeal_letter, content_guard
from ..auth import CurrentUser, get_current_user
from ..config import Settings, get_settings
from ..rate_limit import limit_per_student

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/appeals", tags=["appeals"])


@router.post("/analyze", response_model=appeal.AppealAnalysis, dependencies=[Depends(limit_per_student)])
def analyze(
    payload: appeal.AppealRequest,
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    usage: ai_quota.UsageStore = Depends(ai_quota.get_usage_store),
) -> appeal.AppealAnalysis:
    try:
        with ai_quota.metered(usage, user.id, settings, "appeal-analysis", response):
            return appeal.analyze(payload, settings)
    except appeal.AnalysisUnavailable as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(e))


@router.post(
    "/analyze-with-pages", response_model=appeal.AppealAnalysis, dependencies=[Depends(limit_per_student)]
)
def analyze_with_pages(
    payload: appeal.AppealWithPagesRequest,
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    usage: ai_quota.UsageStore = Depends(ai_quota.get_usage_store),
) -> appeal.AppealAnalysis:
    """Like /analyze, plus the confirmed, flattened exam pages. Nothing is stored or logged."""
    try:
        with ai_quota.metered(usage, user.id, settings, "appeal-analysis", response):
            return appeal.analyze_with_pages(payload, settings)
    except content_guard.ContentRejected as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e))
    except appeal.AnalysisUnavailable as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(e))


@router.post("/letter", response_model=appeal_letter.AppealLetter, dependencies=[Depends(limit_per_student)])
def letter(
    payload: appeal_letter.AppealLetterRequest,
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    usage: ai_quota.UsageStore = Depends(ai_quota.get_usage_store),
) -> appeal_letter.AppealLetter:
    """The letter with fixed blanks for names, ID and date: the AI never gets those details."""
    try:
        with ai_quota.metered(usage, user.id, settings, "appeal-letter", response):
            return appeal_letter.write_letter(payload, settings)
    except appeal_letter.NoArguments as e:  # nothing to appeal: trying again would not help (Bug AB#640)
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e))
    except appeal.AnalysisUnavailable as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(e))


MAX_WAITING_EVENTS = 64  # partials not yet sent; past this, new ones are skipped (the next one has it all)


def _event(name: str, data: dict) -> str:
    """One Server-Sent Event."""
    return f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.post("/letter/stream", dependencies=[Depends(limit_per_student)])
def letter_stream(
    payload: appeal_letter.AppealLetterRequest,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    usage: ai_quota.UsageStore = Depends(ai_quota.get_usage_store),
) -> StreamingResponse:
    """The letter as Server-Sent Events, so the student sees it while Gemini writes it:

    - `partial` {"letter"}: the letter so far, in its fixed frame (the first one comes at once).
    - `done` {"letter", "blanks"}: the finished letter, checked exactly like POST /letter.
    - `error` {"detail", "retryable"}: the letter could not be written; nothing usable was produced.
      retryable is false when Gemini found no argument (Bug AB#640): trying again would not help. That
      error also has "code": "no_arguments", which the dashboard reads to offer no letter.

    The quota is checked before the stream starts, so a student over it gets a plain 429.
    """
    left = ai_quota.check(usage, user.id, settings)
    events: queue.Queue = queue.Queue()  # unbounded, but partials are skipped past MAX_WAITING_EVENTS
    end = object()
    gone = threading.Event()  # the student closed the page: stop asking Gemini

    def work() -> None:
        # In its own thread with its own context, so the usage meter (a ContextVar) sees every
        # Gemini call; the response generator below is run piece by piece in other threads.
        try:
            with ai_quota.metered(usage, user.id, settings, "appeal-letter", check_quota=False):
                letters = appeal_letter.stream_letter(payload, settings)
                for item in letters:
                    if gone.is_set():
                        letters.close()  # closes the Gemini stream too
                        raise appeal.AnalysisUnavailable("The page was closed.")  # not a success: not counted
                    if isinstance(item, appeal_letter.AppealLetter):
                        events.put(_event("done", item.model_dump()))
                    elif events.qsize() < MAX_WAITING_EVENTS:
                        # Each partial holds the whole letter so far, so a skipped one loses nothing.
                        events.put(_event("partial", {"letter": item}))
        except appeal_letter.NoArguments as e:  # what POST /letter answers with a 422
            events.put(_event("error", {
                "detail": str(e), "retryable": False, "code": appeal_letter.NO_ARGUMENTS_CODE,
            }))
        except appeal.AnalysisUnavailable as e:  # what POST /letter answers with a 503
            events.put(_event("error", {"detail": str(e), "retryable": True}))
        except Exception:
            log.exception("Streaming the appeal letter failed")
            events.put(_event("error", {"detail": appeal_letter.UNAVAILABLE, "retryable": True}))
        finally:
            events.put(end)

    threading.Thread(target=contextvars.copy_context().run, args=(work,), daemon=True).start()

    async def body() -> AsyncIterator[str]:
        try:
            while (event := await anyio.to_thread.run_sync(events.get, abandon_on_cancel=True)) is not end:
                yield event
        finally:  # also when the student closed the page: Starlette cancels the response then
            gone.set()

    headers = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
    if left is not None:
        headers[ai_quota.REMAINING_HEADER] = str(max(0, left - 1))
    return StreamingResponse(body(), media_type="text/event-stream", headers=headers)
