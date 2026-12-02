import hashlib
import json

from app.core.config import get_settings
from app.services.android_ota import ReleaseStore


async def test_release_staging_compatibility_and_revocation(bare_client, monkeypatch, tmp_path):
    root = tmp_path / "store"
    monkeypatch.setattr(get_settings(), "android_ota_dir", str(root))
    store = ReleaseStore(root)
    old, new = "0.0.0+" + "a" * 24, "0.0.0+" + "b" * 24
    for version, codes in [(old, [9]), (new, [9, 10])]:
        directory = tmp_path / version
        directory.mkdir()
        (directory / f"{version}.zip").write_bytes(version.encode())
        manifest = directory / "release.json"
        manifest.write_text(json.dumps({
            "version": version, "version_codes": codes, "checksum": "a" * 512,
            "session_key": "A" * 22 + "==:" + "A" * 342 + "==",
            "archive_sha256": hashlib.sha256(version.encode()).hexdigest(),
        }))
        store.stage(manifest)

    async def latest(code, channel=""):
        response = await bare_client.post("/api/v1/android-ota/latest", json={
            "app_id": "ru.csu.schedule", "platform": "android", "version_code": str(code), "defaultChannel": channel,
        })
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        return response.json()["version"]

    assert await latest(9) == "builtin"
    assert await latest(9, f"test-{new}") == new
    assert await latest(8, f"test-{new}") == "builtin"
    store.publish(old)
    store.publish(new)
    store.publish(old)  # Повторная выкладка не меняет порядок релизов.
    assert await latest(9) == new
    assert await latest(10) == new
    assert await latest(8) == "builtin"
    archive = await bare_client.get(f"/api/v1/android-ota/bundles/{new}.zip")
    assert archive.status_code == 200 and archive.content == new.encode()
    store.revoke(new)
    assert await latest(9) == old
    assert await latest(10) == "builtin"
    assert await latest(9, f"test-{new}") == "builtin"
    assert (await bare_client.get(f"/api/v1/android-ota/bundles/{new}.zip")).status_code == 404


async def test_missing_release_store_does_not_instruct_devices_to_reset(bare_client, monkeypatch, tmp_path):
    monkeypatch.setattr(get_settings(), "android_ota_dir", str(tmp_path / "missing"))
    response = await bare_client.post("/api/v1/android-ota/latest", json={
        "app_id": "ru.csu.schedule", "platform": "android", "version_code": "9",
    })
    assert response.status_code == 503
