"""POST /api/appeals/analyze: grounds for an appeal (User Story 5.4.1, AB#47).

Login required. The body must say confirmed=true: the dashboard sends it only after the student
reviewed exactly this text and ticked the confirmation box. Nothing is stored.
"""
from fastapi import APIRouter, Depends, HTTPException, status

from .. import appeal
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
