"""POST /api/chat: one question to the study assistant (User Story 5.3.1, AB#43).

The dashboard sends the recent conversation (newest message last, the student's question)
and gets back the assistant's reply. A login is required, like every /api/tasks endpoint.
The assistant reads the student's tasks through the same store as GET /api/tasks, created
for this student (US 5.3.2, AB#44), so it can only ever see their own tasks.

GET /api/chat/quick?q=next|week|month|overdue: the quick-question buttons (US 5.3.5, AB#572),
answered from the same tasks without any AI call (see quick_questions.py).

POST /api/chat counts toward the student's daily AI quota and has a per-minute limit (US 5.1.2, AB#36,
see ai_quota.py); the quick questions don't.
"""
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from .. import ai_quota, chat, quick_questions
from ..auth import CurrentUser, get_current_user
from ..config import Settings, get_settings
from ..db import TaskStore
from ..rate_limit import limit_per_student


def _store(user: CurrentUser = Depends(get_current_user), settings: Settings = Depends(get_settings)) -> TaskStore:
    from ..main import get_store  # imported here: main.py includes this router

    return get_store(user, settings)


log = logging.getLogger("task-api")

router = APIRouter(prefix="/api/chat", tags=["chat"])


@router.post("", response_model=chat.ChatReply, dependencies=[Depends(limit_per_student)])
def ask(
    payload: chat.ChatRequest,
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    store: TaskStore = Depends(_store),
    usage: ai_quota.UsageStore = Depends(ai_quota.get_usage_store),
) -> chat.ChatReply:
    def load_tasks():
        return store.list_tasks(user.id, include_filtered=False)

    try:
        # The daily AI quota and token tracking (US 5.1.2, AB#36).
        with ai_quota.metered(usage, user.id, settings, "chat", response):
            proposals = []  # US 5.3.3: reminders and events for the student to confirm
            reply = chat.answer(payload.messages, settings, load_tasks, proposals=proposals)
            return chat.ChatReply(reply=reply, proposals=proposals)
    except chat.AssistantUnavailable as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(e))


@router.get("/quick", response_model=quick_questions.QuickAnswer, dependencies=[Depends(limit_per_student)])
def quick(
    q: quick_questions.QuickQuestion = Query(..., description="Which quick question: next, week, month or overdue"),
    lang: quick_questions.Language = Query(
        "en", description="The language of the question and the answer: en or he (Bug AB#626)"
    ),
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(_store),
) -> quick_questions.QuickAnswer:
    """A quick-question button: answered from the student's own tasks, no AI, no AI quota."""
    try:
        tasks = store.list_tasks(user.id, include_filtered=False)
    except Exception:
        log.exception("Reading tasks for a quick question failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read tasks from the database")
    return quick_questions.answer(tasks, q, lang=lang)
