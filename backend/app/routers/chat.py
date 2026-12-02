"""POST /api/chat: one question to the study assistant (User Story 5.3.1, AB#43).

The dashboard sends the recent conversation (newest message last, the student's question)
and gets back the assistant's reply. A login is required, like every /api/tasks endpoint.
The assistant reads the student's tasks through the same store as GET /api/tasks, created
for this student (US 5.3.2, AB#44), so it can only ever see their own tasks.
"""
import logging

from fastapi import APIRouter, Depends, HTTPException, status

from .. import chat
from ..auth import CurrentUser, get_current_user
from ..config import Settings, get_settings
from ..db import TaskStore


def _store(user: CurrentUser = Depends(get_current_user), settings: Settings = Depends(get_settings)) -> TaskStore:
    from ..main import get_store  # imported here: main.py includes this router

    return get_store(user, settings)


log = logging.getLogger("task-api")

router = APIRouter(prefix="/api/chat", tags=["chat"])


@router.post("", response_model=chat.ChatReply)
def ask(
    payload: chat.ChatRequest,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    store: TaskStore = Depends(_store),
) -> chat.ChatReply:
    def load_tasks():
        return store.list_tasks(user.id, include_filtered=False)

    try:
        return chat.ChatReply(reply=chat.answer(payload.messages, settings, load_tasks))
    except chat.AssistantUnavailable as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(e))
