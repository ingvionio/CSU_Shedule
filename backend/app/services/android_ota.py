import hashlib
import os
import shutil
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile

from pydantic import BaseModel, Field

from app.services.product_events import BUILD_VERSION


class ReleaseError(ValueError):
    pass


class Release(BaseModel):
    version: str = Field(pattern=r"^0\.0\.0\+[0-9a-f]{24}$")
    version_codes: list[int] = Field(min_length=1)
    checksum: str = Field(pattern=r"^[0-9a-f]{512}$")
    session_key: str = Field(pattern=r"^[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]{342}==$")
    archive_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class Entry(Release):
    publication: int = 0
    revoked: bool = False


class Catalog(BaseModel):
    releases: list[Entry] = Field(default_factory=list)


class ReleaseStore:
    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.catalog = directory / "catalog.json"

    def read(self) -> Catalog:
        return Catalog.model_validate_json(self.catalog.read_bytes())

    def select(self, native_code: int, test_version: str | None) -> Entry | None:
        compatible = [
            item for item in self.read().releases if not item.revoked and native_code in item.version_codes
        ]
        if test_version is not None:
            return next((item for item in compatible if item.version == test_version), None)
        return max((item for item in compatible if item.publication), key=lambda item: item.publication, default=None)

    def archive(self, version: str) -> Path:
        if not BUILD_VERSION.fullmatch(version):
            raise ReleaseError("Некорректная версия OTA")
        return self.directory / f"{version}.zip"

    @contextmanager
    def _write(self, *, create: bool = False) -> Iterator[Catalog]:
        self.directory.mkdir(parents=True, exist_ok=True)
        lock = self.directory / ".catalog.lock"
        try:
            lock.mkdir()
        except FileExistsError as error:
            raise ReleaseError("Каталог OTA изменяется другой командой") from error
        try:
            catalog = Catalog() if create and not self.catalog.exists() else self.read()
            yield catalog
            with NamedTemporaryFile(dir=self.directory, delete=False) as file:
                temporary = Path(file.name)
                try:
                    file.write(catalog.model_dump_json().encode())
                    file.close()
                    temporary.chmod(0o644)
                    temporary.replace(self.catalog)
                finally:
                    temporary.unlink(missing_ok=True)
        finally:
            lock.rmdir()

    def stage(self, manifest: Path) -> str:
        release = Release.model_validate_json(manifest.read_bytes())
        if any(code < 1 or code > 2_100_000_000 for code in release.version_codes):
            raise ReleaseError("Некорректный versionCode Android")
        archive = self.archive(release.version)
        with self._write(create=True) as catalog:
            existing = next((item for item in catalog.releases if item.version == release.version), None)
            if existing and any(getattr(existing, field) != value for field, value in release.model_dump().items()):
                raise ReleaseError("Эта версия уже связана с другим артефактом")
            with NamedTemporaryFile(dir=self.directory, delete=False) as file:
                temporary = Path(file.name)
                try:
                    with (manifest.parent / archive.name).open("rb") as source:
                        shutil.copyfileobj(source, file)
                    file.close()
                    with temporary.open("rb") as source:
                        digest = hashlib.file_digest(source, "sha256").hexdigest()
                    if digest != release.archive_sha256:
                        raise ReleaseError("Архив не соответствует манифесту")
                    temporary.chmod(0o644)
                    temporary.replace(archive)
                finally:
                    temporary.unlink(missing_ok=True)
            if existing is None:
                catalog.releases.append(Entry(**release.model_dump()))
        return release.version

    def publish(self, version: str) -> None:
        with self._write() as catalog:
            entry = next((item for item in catalog.releases if item.version == version), None)
            if entry is None or entry.revoked or not self.archive(version).is_file():
                raise ReleaseError("Для публикации требуется подготовленный и действующий релиз")
            if not entry.publication:
                entry.publication = max(item.publication for item in catalog.releases) + 1

    def revoke(self, version: str) -> None:
        with self._write() as catalog:
            entry = next((item for item in catalog.releases if item.version == version), None)
            if entry is None:
                raise ReleaseError("Релиз не найден")
            entry.revoked = True
