from __future__ import annotations

from app.services.hardware import tier_for_memory


def test_health_is_public_and_openapi_available(client):
    r = client.get("/api/v1/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["service"] == "end-side-ai-studio-backend"
    schema = client.get("/openapi.json")
    assert schema.status_code == 200
    assert "/api/v1/projects" in schema.json()["paths"]


def test_auth_required_and_unified_error_shape(client, auth):
    r = client.get("/api/v1/projects")
    assert r.status_code == 401
    assert set(r.json().keys()) == {"error"}
    assert r.json()["error"]["code"] == "UNAUTHORIZED"
    assert "message" in r.json()["error"]

    r = client.get("/api/v1/projects", headers={"Authorization": "Bearer wrong"})
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "UNAUTHORIZED"

    r = client.get("/api/v1/projects", headers=auth)
    assert r.status_code == 200
    assert r.json() == {"items": []}


def test_error_shapes_404_405_validation(client, auth):
    r = client.get("/api/v1/not-exist", headers=auth)
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "NOT_FOUND"

    r = client.delete("/api/v1/projects", headers=auth)
    assert r.status_code == 405
    assert r.json()["error"]["code"] == "METHOD_NOT_ALLOWED"

    r = client.post("/api/v1/projects", headers=auth, json={"name": "   "})
    assert r.status_code == 422
    body = r.json()
    assert body["error"]["code"] == "VALIDATION_ERROR"
    assert "Traceback" not in str(body)

    r = client.get("/api/v1/projects/does-not-exist", headers=auth)
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "PROJECT_NOT_FOUND"


def test_hardware_endpoint_and_tiers(client, auth):
    r = client.get("/api/v1/hardware", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["tier"] in {"entry", "standard", "flagship"}
    assert body["total_memory_gb"] > 0
    assert body["memory_redline_gb"] in {12.0, 18.0, 40.0}
    assert body["supports_apple_silicon"] is True

    assert tier_for_memory(24.0)["tier"] == "entry"
    assert tier_for_memory(24.0)["memory_redline_gb"] == 12.0
    assert tier_for_memory(32.0)["tier"] == "standard"
    assert tier_for_memory(32.0)["memory_redline_gb"] == 18.0
    assert tier_for_memory(64.0)["tier"] == "standard"
    assert tier_for_memory(96.0)["tier"] == "flagship"
    assert tier_for_memory(96.0)["memory_redline_gb"] == 40.0


def test_meta_channels(client, auth):
    r = client.get("/api/v1/meta/channels", headers=auth)
    assert r.status_code == 200
    body = r.json()
    channels = {c["key"]: (c["width"], c["height"]) for c in body["channels"]}
    assert channels == {
        "1:1": (800, 800),
        "3:4": (1080, 1440),
        "9:16": (1080, 1920),
        "16:9": (1920, 1080),
    }
    assert body["compliance_wordlist"]["version"].startswith("v")
    assert body["compliance_wordlist"]["term_count"] >= 10
