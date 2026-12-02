"""EmoGo backend: FastAPI + MongoDB.

Collects three kinds of experience-sampling data from the EmoGo app:
  * sentiments - 1..5 mood ratings (structured, active)
  * vlogs      - 1-second videos (unstructured, active), stored in GridFS
  * gps        - latitude/longitude fixes (structured, passive)

and serves a public data-export page at /export.
"""

from __future__ import annotations

import csv
import html
import io
import json
import os
import zipfile
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, Literal
from zoneinfo import ZoneInfo

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, RedirectResponse, Response, StreamingResponse
from gridfs import AsyncGridFSBucket
from gridfs.errors import NoFile
from pydantic import BaseModel, Field
from pymongo import ASCENDING, AsyncMongoClient

MONGODB_URI = os.environ.get("MONGODB_URI", "mongodb://localhost:27017")
DB_NAME = os.environ.get("MONGODB_DB", "emogo")
DISPLAY_TZ = ZoneInfo(os.environ.get("DISPLAY_TZ", "Asia/Taipei"))
MAX_VLOG_BYTES = 50 * 1024 * 1024

MOOD_LABELS = {1: "very bad", 2: "bad", 3: "neutral", 4: "good", 5: "very good"}

state: dict[str, Any] = {}


@asynccontextmanager
async def lifespan(app: FastAPI):
    client: AsyncMongoClient = AsyncMongoClient(MONGODB_URI, tz_aware=True)
    db = client[DB_NAME]
    state["db"] = db
    state["fs"] = AsyncGridFSBucket(db, bucket_name="vlog_files")
    for name in ("sentiments", "gps", "vlogs"):
        await db[name].create_index("client_id", unique=True)
        await db[name].create_index([("recorded_at", ASCENDING)])
    yield
    await client.close()


app = FastAPI(
    title="EmoGo API",
    description="Backend for the EmoGo experience-sampling app. Data export page: /export",
    version="1.0.0",
    lifespan=lifespan,
)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def db():
    return state["db"]


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def as_utc(dt: datetime) -> datetime:
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


# ---------------------------------------------------------------- models


class SentimentIn(BaseModel):
    client_id: str = Field(..., min_length=1, max_length=64, description="Client-generated UUID (idempotency key)")
    device_id: str = Field(..., min_length=1, max_length=64)
    score: int = Field(..., ge=1, le=5, description="1 = very bad ... 5 = very good")
    recorded_at: datetime
    latitude: float | None = Field(None, ge=-90, le=90)
    longitude: float | None = Field(None, ge=-180, le=180)
    note: str | None = Field(None, max_length=1000)


class GpsIn(BaseModel):
    client_id: str = Field(..., min_length=1, max_length=64)
    device_id: str = Field(..., min_length=1, max_length=64)
    latitude: float = Field(..., ge=-90, le=90)
    longitude: float = Field(..., ge=-180, le=180)
    accuracy: float | None = None
    recorded_at: datetime
    source: Literal["checkin", "app_open", "background", "manual"] = "checkin"


async def upsert(collection: str, doc: dict) -> dict:
    """Insert once per client_id, so retried uploads never create duplicates."""
    doc["recorded_at"] = as_utc(doc["recorded_at"])
    res = await db()[collection].update_one(
        {"client_id": doc["client_id"]},
        {"$setOnInsert": {**doc, "received_at": utcnow()}},
        upsert=True,
    )
    saved = await db()[collection].find_one({"client_id": doc["client_id"]})
    return {"id": str(saved["_id"]), "created": res.upserted_id is not None}


# ---------------------------------------------------------------- ingest API


@app.get("/health")
async def health():
    await db().command("ping")
    return {"status": "ok", "time": utcnow().isoformat()}


@app.post("/api/sentiments", status_code=201)
async def create_sentiment(item: SentimentIn):
    return await upsert("sentiments", item.model_dump())


@app.post("/api/gps", status_code=201)
async def create_gps(item: GpsIn):
    return await upsert("gps", item.model_dump())


@app.post("/api/vlogs", status_code=201)
async def create_vlog(
    file: UploadFile = File(...),
    client_id: str = Form(..., min_length=1, max_length=64),
    device_id: str = Form(..., min_length=1, max_length=64),
    recorded_at: datetime = Form(...),
    duration_sec: float | None = Form(None),
    latitude: float | None = Form(None),
    longitude: float | None = Form(None),
):
    existing = await db().vlogs.find_one({"client_id": client_id})
    if existing:
        return {"id": str(existing["_id"]), "created": False}

    data = await file.read(MAX_VLOG_BYTES + 1)
    if not data:
        raise HTTPException(400, "Empty file")
    if len(data) > MAX_VLOG_BYTES:
        raise HTTPException(413, "Vlog too large (max 50 MB)")

    recorded_at = as_utc(recorded_at)
    ext = os.path.splitext(file.filename or "")[1].lower() or ".mp4"
    filename = f"vlog_{recorded_at.astimezone(DISPLAY_TZ):%Y%m%d_%H%M%S}_{client_id[:8]}{ext}"
    content_type = file.content_type or "video/mp4"
    file_id = await state["fs"].upload_from_stream(
        filename, data, metadata={"content_type": content_type, "client_id": client_id}
    )
    try:
        return await upsert(
            "vlogs",
            {
                "client_id": client_id,
                "device_id": device_id,
                "recorded_at": recorded_at,
                "duration_sec": duration_sec,
                "latitude": latitude,
                "longitude": longitude,
                "file_id": file_id,
                "filename": filename,
                "content_type": content_type,
                "size_bytes": len(data),
            },
        )
    except Exception:
        await state["fs"].delete(file_id)
        raise


@app.get("/vlogs/{vlog_id}")
async def get_vlog(vlog_id: str, download: bool = False):
    try:
        oid = ObjectId(vlog_id)
    except InvalidId:
        raise HTTPException(404, "Vlog not found")
    meta = await db().vlogs.find_one({"_id": oid})
    if not meta:
        raise HTTPException(404, "Vlog not found")
    try:
        stream = await state["fs"].open_download_stream(meta["file_id"])
    except NoFile:
        raise HTTPException(404, "Vlog file missing")
    data = await stream.read()
    disposition = "attachment" if download else "inline"
    return Response(
        data,
        media_type=meta.get("content_type", "video/mp4"),
        headers={"Content-Disposition": f'{disposition}; filename="{meta["filename"]}"'},
    )


# ---------------------------------------------------------------- export helpers

FIELDS = {
    "sentiments": ["id", "device_id", "recorded_at", "score", "label", "latitude", "longitude", "note", "received_at"],
    "gps": ["id", "device_id", "recorded_at", "latitude", "longitude", "accuracy", "source", "received_at"],
    "vlogs": [
        "id", "device_id", "recorded_at", "filename", "duration_sec", "size_bytes",
        "latitude", "longitude", "download_url", "received_at",
    ],
}


def fmt_time(dt: datetime | None) -> str:
    return dt.astimezone(DISPLAY_TZ).isoformat(timespec="seconds") if dt else ""


async def fetch(kind: str) -> list[dict]:
    rows = []
    async for d in db()[kind].find({}, sort=[("recorded_at", ASCENDING)]):
        row = {
            "id": str(d["_id"]),
            **{k: v for k, v in d.items() if k not in ("_id", "file_id", "client_id")},
            "recorded_at": fmt_time(d.get("recorded_at")),
            "received_at": fmt_time(d.get("received_at")),
        }
        if kind == "sentiments":
            row["label"] = MOOD_LABELS.get(d.get("score"), "")
        if kind == "vlogs":
            row["download_url"] = f"/vlogs/{row['id']}?download=true"
        rows.append({k: row.get(k) for k in FIELDS[kind]})
    return rows


def to_csv(kind: str, rows: list[dict]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=FIELDS[kind])
    w.writeheader()
    for r in rows:
        w.writerow({k: "" if v is None else v for k, v in r.items()})
    return buf.getvalue()


def summary(rows: list[dict]) -> dict:
    if not rows:
        return {"count": 0, "first": None, "last": None, "span_hours": 0.0}
    first, last = rows[0]["recorded_at"], rows[-1]["recorded_at"]
    span = (datetime.fromisoformat(last) - datetime.fromisoformat(first)).total_seconds() / 3600
    return {"count": len(rows), "first": first, "last": last, "span_hours": round(span, 2)}


# ---------------------------------------------------------------- export endpoints


@app.get("/", include_in_schema=False)
async def root():
    return RedirectResponse("/export")


@app.get("/export/{kind}.json")
async def export_json(kind: Literal["sentiments", "gps", "vlogs"]):
    rows = await fetch(kind)
    return Response(
        json.dumps({"summary": summary(rows), "records": rows}, ensure_ascii=False, indent=2),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="emogo_{kind}.json"'},
    )


@app.get("/export/{kind}.csv")
async def export_csv(kind: Literal["sentiments", "gps", "vlogs"]):
    rows = await fetch(kind)
    return Response(
        "﻿" + to_csv(kind, rows),  # BOM so Excel opens UTF-8 correctly
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="emogo_{kind}.csv"'},
    )


@app.get("/export/all.zip")
async def export_all_zip():
    """Everything in one archive: CSV + JSON for each data type plus every vlog video."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for kind in FIELDS:
            rows = await fetch(kind)
            zf.writestr(f"emogo_{kind}.csv", to_csv(kind, rows))
            zf.writestr(f"emogo_{kind}.json", json.dumps(rows, ensure_ascii=False, indent=2))
        async for meta in db().vlogs.find({}, sort=[("recorded_at", ASCENDING)]):
            try:
                stream = await state["fs"].open_download_stream(meta["file_id"])
                zf.writestr(f"vlogs/{meta['filename']}", await stream.read(), compress_type=zipfile.ZIP_STORED)
            except NoFile:
                continue
    buf.seek(0)
    stamp = utcnow().astimezone(DISPLAY_TZ).strftime("%Y%m%d_%H%M")
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="emogo_export_{stamp}.zip"'},
    )


@app.get("/export", response_class=HTMLResponse)
async def export_page():
    data = {kind: await fetch(kind) for kind in FIELDS}
    return render_export(data)


# ---------------------------------------------------------------- HTML

MOOD_FACES = {1: "😢", 2: "🙁", 3: "😐", 4: "🙂", 5: "😄"}


def e(v: Any) -> str:
    return "" if v is None else html.escape(str(v))


def coord(v: Any) -> str:
    return "" if v is None else f"{v:.5f}"


def maps_link(lat: Any, lng: Any) -> str:
    if lat is None or lng is None:
        return '<span class="muted">—</span>'
    return (
        f'<a href="https://www.google.com/maps?q={lat},{lng}" target="_blank" rel="noopener">'
        f"{coord(lat)}, {coord(lng)}</a>"
    )


def section(kind: str, title: str, blurb: str, rows: list[dict], head: list[str], body: str) -> str:
    s = summary(rows)
    span_cls = "ok" if s["span_hours"] > 12 else "warn"
    stats = (
        f'<div class="stats"><span><b>{s["count"]}</b> records</span>'
        f'<span>first <b>{e(s["first"] or "—")}</b></span>'
        f'<span>last <b>{e(s["last"] or "—")}</b></span>'
        f'<span class="{span_cls}">span <b>{s["span_hours"]} h</b></span></div>'
    )
    links = f'<a class="btn" href="/export/{kind}.csv">CSV</a><a class="btn" href="/export/{kind}.json">JSON</a>'
    if kind == "vlogs":
        links += '<a class="btn" href="/export/all.zip">All videos (ZIP)</a>'
    thead = "".join(f"<th>{h}</th>" for h in head)
    empty = f'<tr><td colspan="{len(head)}" class="muted">No records yet.</td></tr>'
    return f"""
<section id="{kind}">
  <div class="sec-head"><div><h2>{title}</h2><p class="muted">{blurb}</p></div><div class="links">{links}</div></div>
  {stats}
  <div class="table-wrap"><table><thead><tr>{thead}</tr></thead><tbody>{body or empty}</tbody></table></div>
</section>"""


def render_export(data: dict[str, list[dict]]) -> str:
    s_rows = "".join(
        f"<tr><td>{e(r['recorded_at'])}</td><td class='mood'>{MOOD_FACES.get(r['score'], '')} {e(r['score'])}"
        f" <span class='muted'>{e(r['label'])}</span></td><td>{maps_link(r['latitude'], r['longitude'])}</td>"
        f"<td class='muted'>{e(r['device_id'])}</td></tr>"
        for r in data["sentiments"]
    )
    v_rows = "".join(
        f"<tr><td>{e(r['recorded_at'])}</td>"
        f"<td><video src='/vlogs/{e(r['id'])}' controls preload='metadata' playsinline></video></td>"
        f"<td>{e(r['filename'])}<br><span class='muted'>{(r['size_bytes'] or 0) / 1024:.0f} KB</span></td>"
        f"<td><a class='btn' href='{e(r['download_url'])}'>Download</a></td></tr>"
        for r in data["vlogs"]
    )
    g_rows = "".join(
        f"<tr><td>{e(r['recorded_at'])}</td><td>{maps_link(r['latitude'], r['longitude'])}</td>"
        f"<td>{'' if r['accuracy'] is None else f'±{r['accuracy']:.0f} m'}</td><td>{e(r['source'])}</td>"
        f"<td class='muted'>{e(r['device_id'])}</td></tr>"
        for r in data["gps"]
    )
    now = utcnow().astimezone(DISPLAY_TZ).strftime("%Y-%m-%d %H:%M")
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>EmoGo · Data Export</title>
<style>
  :root {{ --bg:#f6f7f9; --card:#fff; --ink:#1d2330; --muted:#6b7280; --line:#e5e7eb; --accent:#2f6fde; --ok:#15803d; --warn:#b45309; }}
  @media (prefers-color-scheme: dark) {{ :root {{ --bg:#111418; --card:#1a1f26; --ink:#e7eaee; --muted:#9aa3ae; --line:#2a313b; --accent:#6ea0ff; --ok:#4ade80; --warn:#fbbf24; }} }}
  * {{ box-sizing:border-box }}
  body {{ margin:0; font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; background:var(--bg); color:var(--ink); }}
  main {{ max-width:1080px; margin:0 auto; padding:32px 20px 64px; }}
  h1 {{ margin:0 0 4px; font-size:28px }} h2 {{ margin:0; font-size:20px }}
  p {{ margin:4px 0 }} .muted {{ color:var(--muted) }}
  header {{ display:flex; justify-content:space-between; align-items:flex-end; gap:16px; flex-wrap:wrap; margin-bottom:24px }}
  nav a {{ margin-right:14px }}
  a {{ color:var(--accent) }}
  section {{ background:var(--card); border:1px solid var(--line); border-radius:12px; padding:20px; margin-bottom:20px }}
  .sec-head {{ display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap; align-items:flex-start }}
  .links {{ display:flex; gap:8px; flex-wrap:wrap }}
  .btn {{ display:inline-block; padding:6px 12px; border:1px solid var(--line); border-radius:8px; text-decoration:none; font-weight:600; font-size:13px; white-space:nowrap }}
  .btn:hover {{ border-color:var(--accent) }}
  .btn.primary {{ background:var(--accent); color:#fff; border-color:var(--accent) }}
  .stats {{ display:flex; gap:18px; flex-wrap:wrap; margin:14px 0; font-size:14px; color:var(--muted) }}
  .stats b {{ color:var(--ink) }} .stats .ok b {{ color:var(--ok) }} .stats .warn b {{ color:var(--warn) }}
  .table-wrap {{ overflow-x:auto }}
  table {{ width:100%; border-collapse:collapse; font-size:14px }}
  th, td {{ text-align:left; padding:8px 10px; border-top:1px solid var(--line); vertical-align:middle }}
  th {{ font-size:12px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); border-top:none }}
  td.mood {{ font-size:15px }}
  video {{ width:160px; max-height:120px; border-radius:6px; background:#000 }}
</style></head>
<body><main>
<header>
  <div><h1>EmoGo · Data Export</h1>
  <p class="muted">Experience-sampling data collected by the EmoGo app. Times shown in {DISPLAY_TZ.key}. Generated {now}.</p>
  <nav><a href="#sentiments">Sentiments</a><a href="#vlogs">Vlogs</a><a href="#gps">GPS</a><a href="/docs">API docs</a></nav></div>
  <a class="btn primary" href="/export/all.zip">Download everything (ZIP)</a>
</header>
{section("sentiments", "Sentiments", "Mood rating on a 1–5 scale (structured, active).", data["sentiments"], ["Recorded at", "Mood", "Location", "Device"], s_rows)}
{section("vlogs", "Vlogs", "1-second video clips (unstructured, active). Click to play or download.", data["vlogs"], ["Recorded at", "Preview", "File", ""], v_rows)}
{section("gps", "GPS coordinates", "Latitude / longitude fixes (structured, passive).", data["gps"], ["Recorded at", "Coordinates", "Accuracy", "Source", "Device"], g_rows)}
</main></body></html>"""
