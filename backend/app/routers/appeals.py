"""POST /api/appeals/analyze: grounds for an appeal (User Story 5.4.1, AB#47).
POST /api/appeals/letter: a formal appeal letter (User Story 5.4.2, AB#48).

Login required. The body must say confirmed=true: the dashboard sends it only after the student
reviewed exactly this text and ticked the confirmation box. Nothing is stored.
"""
from fastapi import APIRouter, Depends, HTTPException, status

from .. import appeal, appeal_letter
from ..auth import CurrentUser, get_current_user
from ..config import Settings, get_settings

router = APIRouter(prefix="/api/appeals", tags=["appeals"])


@router.post("/analyze", response_model=appeal.AppealAnalysis)
def analyze(
    payload: appeal.AppealRequest,
    _user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
) -> appeal.AppealAnalysis:
    try:
        return appeal.AppealAnalysis(analysis=appeal.analyze(payload, settings))
    except appeal.AnalysisUnavailable as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(e))


@router.post("/letter", response_model=appeal_letter.AppealLetter)
def letter(
    payload: appeal_letter.AppealLetterRequest,
    _user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
) -> appeal_letter.AppealLetter:
    """The letter with fixed blanks for names, ID and date: the AI never gets those details."""
    try:
        return appeal_letter.write_letter(payload, settings)
    except appeal.AnalysisUnavailable as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(e))
