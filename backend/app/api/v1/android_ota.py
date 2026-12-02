from pathlib import Path

from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, ValidationError

from app.core.config import get_settings
from app.services.android_ota import ReleaseError, ReleaseStore
from app.services.product_events import BUILD_VERSION

router = APIRouter(prefix="/android-ota")
NO_CACHE = {"Cache-Control": "no-store"}


class VersionCheck(BaseModel):
    app_id: str
    platform: str
    version_code: int = Field(ge=1, le=2_100_000_000)
    default_channel: str = Field(default="", alias="defaultChannel", max_length=64)


def _store() -> ReleaseStore:
    directory = get_settings().android_ota_dir
    if not directory:
        raise HTTPException(503, "Каталог обновлений недоступен", headers=NO_CACHE)
    return ReleaseStore(Path(directory))


@router.post("/latest")
def latest(data: VersionCheck, response: Response) -> dict[str, str]:
    response.headers.update(NO_CACHE)
    if data.app_id != "ru.csu.schedule" or data.platform != "android":
        raise HTTPException(404, "Приложение не поддерживается", headers=NO_CACHE)
    test_version = data.default_channel.removeprefix("test-") if data.default_channel.startswith("test-") else None
    if data.default_channel and (test_version is None or not BUILD_VERSION.fullmatch(test_version)):
        raise HTTPException(404, "Канал обновлений не поддерживается", headers=NO_CACHE)
    try:
        store = _store()
        release = store.select(data.version_code, test_version)
        if release is None:
            return {"version": "builtin"}
        if not store.archive(release.version).is_file():
            raise FileNotFoundError
    except (OSError, ValidationError) as error:
        raise HTTPException(503, "Каталог обновлений недоступен", headers=NO_CACHE) from error
    return {
        "version": release.version,
        "url": f"https://iit-app.ru/api/v1/android-ota/bundles/{release.version}.zip",
        "checksum": release.checksum,
        "session_key": release.session_key,
    }


@router.get("/bundles/{version}.zip", response_class=FileResponse)
def bundle(version: str) -> FileResponse:
    try:
        store = _store()
        archive = store.archive(version)
        if archive.is_file() and any(item.version == version and not item.revoked for item in store.read().releases):
            return FileResponse(archive, media_type="application/octet-stream", headers=NO_CACHE)
    except ReleaseError:
        pass
    except (OSError, ValidationError) as error:
        raise HTTPException(503, "Каталог обновлений недоступен", headers=NO_CACHE) from error
    raise HTTPException(404, "Обновление недоступно", headers=NO_CACHE)
