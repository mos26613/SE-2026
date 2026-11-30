"""POST /api/chat: one question to the study assistant (User Story 5.3.1, AB#43).

The dashboard sends the recent conversation (newest message last, the student's question)
and gets back the assistant's reply. A login is required, like every /api/tasks endpoint.
"""
import logging

from fastapi import APIRouter, Depends, HTTPException, status

from .. import chat
from ..auth import CurrentUser, get_current_user
from ..config import Settings, get_settings

log = logging.getLogger("task-api")

router = APIRouter(prefix="/api/chat", tags=["chat"])


@router.post("", response_model=chat.ChatReply)
def ask(
    payload: chat.ChatRequest,
    _user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
) -> chat.ChatReply:
    try:
        return chat.ChatReply(reply=chat.answer(payload.messages, settings))
    except chat.AssistantUnavailable as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(e))
