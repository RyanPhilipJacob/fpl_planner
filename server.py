"""JSON API for the FPL planner, served by the web front end in public/.

Deployed on Vercel as a single Python function (see pyproject.toml). Run locally with:
    uvicorn server:app --reload
then open http://127.0.0.1:8000.

All planning logic lives in planner.py; this file only turns its results into JSON.
"""
from __future__ import annotations

import hashlib
import os
import threading
import time
from pathlib import Path

import pandas as pd
import requests
from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

import fpl_data
import planner

ROOT = Path(__file__).parent
PUBLIC = ROOT / "public"
CACHE_TTL = 60 * 60  # seconds; projections change slowly outside deadlines

app = FastAPI(title="FPL Transfer Planner API")


# ---- Cached projections ------------------------------------------------------------
# A warm serverless instance keeps these in memory between requests. The key includes a
# hash of the model code and odds file, so a redeploy with a changed model starts fresh.

def model_key() -> str:
    files = [Path(fpl_data.__file__), Path(planner.__file__), fpl_data.ODDS_PATH]
    return hashlib.sha256(b"".join(f.read_bytes() for f in files if f.exists())).hexdigest()[:12]


MODEL_KEY = model_key()
_cache: dict[int, tuple[float, planner.PlayerData]] = {}
_lock = threading.Lock()


def player_data(horizon: int) -> planner.PlayerData:
    with _lock:
        hit = _cache.get(horizon)
        if hit and time.time() - hit[0] < CACHE_TTL:
            return hit[1]
        data = planner.load_player_data(horizon)
        _cache[horizon] = (time.time(), data)
        return data


# ---- JSON shaping -------------------------------------------------------------------

def fixtures_by_team(data: planner.PlayerData) -> dict[int, list[dict]]:
    out: dict[int, list[dict]] = {}
    if data.fixtures is not None:
        for r in data.fixtures.itertuples():
            out.setdefault(int(r.team), []).append(
                {"gw": int(r.gw), "opp": r.opp_name, "home": bool(r.home),
                 "fdr": int(r.difficulty)})
    return out


def player_json(r, horizon: int, fixtures: dict[int, list[dict]], price: float | None = None) -> dict:
    return {
        "id": int(r.id),
        "name": r.web_name,
        "team": r.team_name,
        "team_id": int(r.team),
        "pos": r.position,
        "price": round(float(r.price if price is None else price), 1),
        "form": float(r.form),
        "ppg": float(r.points_per_game),
        "xp": round(float(r.xp), 2),
        "xp_gw": round(float(r.xp) / horizon, 2),
        "status": r.status,
        "chance": None if pd.isna(r.chance_of_playing_next_round)
                  else int(r.chance_of_playing_next_round),
        "selected": float(r.selected_by_percent),
        "fixtures": fixtures.get(int(r.team), []),
        **({"starter": bool(r.starter), "captain": bool(r.captain)}
           if hasattr(r, "starter") else {}),
    }


def squad_json(squad: pd.DataFrame, price_col: str, horizon: int, fixtures) -> dict:
    s = planner.sort_squad(squad)
    xi, bench = planner.lineup_points(s)
    return {
        "players": [player_json(r, horizon, fixtures, getattr(r, price_col)) for r in s.itertuples()],
        "formation": planner.formation(s),
        "xi_points": round(xi, 2),
        "bench_points": round(bench, 2),
    }


# ---- Routes ---------------------------------------------------------------------

@app.get("/api/players")
def players(response: Response, horizon: int = Query(5, ge=1, le=8)):
    """Every player's projection over the next `horizon` gameweeks."""
    try:
        data = player_data(horizon)
    except requests.RequestException as e:
        raise HTTPException(502, f"Couldn't load data from the FPL API: {e}")
    fx = fixtures_by_team(data)
    p = data.players.sort_values("xp", ascending=False)
    # Let the CDN serve repeat requests for 15 minutes, and stale copies while refreshing.
    response.headers["Cache-Control"] = "public, s-maxage=900, stale-while-revalidate=3600"
    return {
        "gw": data.gw,
        "horizon": data.horizon,
        "odds": list(data.odds_fixtures),
        "model": MODEL_KEY,
        "players": [player_json(r, horizon, fx) for r in p.itertuples()],
    }


class PlanRequest(BaseModel):
    team_id: int = Field(gt=0)
    horizon: int = Field(5, ge=1, le=8)
    max_transfers: int = Field(2, ge=0, le=4)
    alternatives: int = Field(3, ge=1, le=5)
    free_transfers: int | None = Field(None, ge=0, le=5)
    bench_weight: float = Field(0.1, ge=0, le=1)


@app.post("/api/plan")
def plan(req: PlanRequest):
    """Best transfers for a manager's squad."""
    try:
        data = player_data(req.horizon)
        entry = planner.load_entry(req.team_id, planner.now_costs(data.players))
        result = planner.plan_transfers(data, entry, req.free_transfers, req.max_transfers,
                                        req.alternatives, req.bench_weight)
    except requests.HTTPError as e:
        code = e.response.status_code if e.response is not None else None
        if code == 404:
            raise HTTPException(404, f"No FPL team found with ID {req.team_id}.")
        if code == 503:
            raise HTTPException(503, "The FPL API is down, probably for a gameweek update. "
                                     "Try again later.")
        raise HTTPException(502, f"FPL API error: {e}")
    except requests.RequestException as e:
        raise HTTPException(502, f"Couldn't reach the FPL API: {e}")
    except (RuntimeError, ValueError) as e:
        raise HTTPException(400, str(e))

    h, fx = data.horizon, fixtures_by_team(data)
    roll, best = result.roll, result.best
    sell = entry.selling_price

    def moves(p):
        return [{"pos": o.position,
                 "out": player_json(o, h, fx, sell[o.id] / 10),
                 "in": player_json(i, h, fx, i.now_cost / 10)}
                for o, i in planner.pair_moves(p.out, p.into)]

    new_squad = best.squad.assign(value=best.squad["buy_cost"] / 10)
    return {
        "team_id": entry.team_id,
        "gw": data.gw,
        "horizon": h,
        "odds": list(data.odds_fixtures),
        "current_gw": entry.current_gw,
        "bank": entry.bank / 10,
        "selling_value": sum(sell.values()) / 10,
        "free_transfers": result.free_transfers,
        "ft_overridden": result.ft_overridden,
        "next_free_transfers": result.next_free_transfers,
        "warnings": entry.warnings,
        "current": squad_json(result.current, "sell", h, fx),
        "options": [{
            "rank": rank,
            "transfers": p.n_transfers,
            "moves": [{"out": o.web_name, "in": i.web_name} for o, i in planner.pair_moves(p.out, p.into)],
            "gain": round(p.points - roll.points, 2),
            "hit": p.hit,
            "net": round(p.net - roll.net, 2),
            "bank_after": p.bank_after / 10,
        } for rank, p in enumerate(result.ranked, 1)],
        "best": {
            "transfers": best.n_transfers,
            "net": round(best.net - roll.net, 2),
            "moves": moves(best),
            "squad": squad_json(new_squad, "value", h, fx),
        },
    }


@app.get("/api/health")
def health():
    return {"ok": True, "model": MODEL_KEY}


@app.get("/", include_in_schema=False)
def index():
    # On Vercel the CDN normally answers "/" from public/ first; this is the fallback.
    page = PUBLIC / "index.html"
    if not page.exists():
        raise HTTPException(404, "Front end not found.")
    return FileResponse(page)


# Vercel serves public/ from its CDN. Locally, serve it from here instead.
if not os.environ.get("VERCEL"):
    from fastapi.staticfiles import StaticFiles
    app.mount("/", StaticFiles(directory=PUBLIC), name="public")
