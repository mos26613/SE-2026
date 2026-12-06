"""POST /api/appeals/analyze: grounds for an appeal (User Story 5.4.1, AB#47).
POST /api/appeals/letter: a formal appeal letter (User Story 5.4.2, AB#48).

Login required. The body must say confirmed=true: the dashboard sends it only after the student
reviewed exactly this text and ticked the confirmation box. Nothing is stored.

Both count toward the student's daily AI quota and have a per-minute limit (US 5.1.2, AB#36, see
ai_quota.py). Only the token counts are saved, never the texts.
"""
from fastapi import APIRouter, Depends, HTTPException, Response, status

from .. import ai_quota, appeal, appeal_letter
from ..auth import CurrentUser, get_current_user
from ..config import Settings, get_settings
from ..rate_limit import limit_per_student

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
            return appeal.AppealAnalysis(analysis=appeal.analyze(payload, settings))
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
    except appeal.AnalysisUnavailable as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(e))
