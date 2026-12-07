"""可选的对话模型（输入框右下角的模型切换）。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from app.api.deps import require_user
from app.api.schemas import ApiResponse
from app.llm import models

router = APIRouter(prefix="/models", tags=["models"])


@router.get("", response_model=ApiResponse)
async def list_models(request: Request, user: dict = Depends(require_user)):
    settings = request.app.state.container.settings
    default = models.default_model(settings)
    return ApiResponse(data={
        "default": default.id if default else "",
        "currency": settings.llm_price_currency,
        "models": [m.public(default=bool(default and m.id == default.id)) for m in models.catalog(settings)],
    })
