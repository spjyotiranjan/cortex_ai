from datetime import datetime, timezone

from fastapi import FastAPI

VERSION = "0.1.0"
SERVICE_NAME = "apps/planner"

app = FastAPI(title="CORTEX AI Planner", version=VERSION)


@app.get("/health")
def health() -> dict[str, str]:
    return {
        "service": SERVICE_NAME,
        "status": "ok",
        "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "version": VERSION,
    }
