"""JSON API for the FPL player database, served by the web front end in public/.

Deployed on Vercel as a single Python function (see pyproject.toml). Run locally with:
    uvicorn server:app --reload
then open http://127.0.0.1:8000.

The projection logic lives in planner.py and fpl_data.py; this file only turns it into JSON.
"""
from __future__ import annotations

import hashlib
import os
import subprocess
import threading
import time
from pathlib import Path

import pandas as pd
import requests
from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import FileResponse

import fpl_data
import fpl_entry
import planner

ROOT = Path(__file__).parent
PUBLIC = ROOT / "public"
CACHE_TTL = 60 * 60  # seconds; projections change slowly outside deadlines
HORIZON = 5          # the site always shows the next 5 gameweeks

app = FastAPI(title="FPL Player Database API")


# ---- Cached projections ------------------------------------------------------------
# A warm serverless instance keeps these in memory between requests. The key includes a
# hash of the model code and odds file, so a redeploy with a changed model starts fresh.

def model_key() -> str:
    files = [Path(fpl_data.__file__), Path(planner.__file__), fpl_data.ODDS_PATH,
             fpl_data.OVERRIDES_PATH, fpl_data.KEEPERS_PATH, fpl_data.ATTACKERS_PATH]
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
                {"gw": int(r.gw), "slot": int(getattr(r, "slot", 0)), "opp": r.opp_name,
                 "home": bool(r.home), "fdr": int(r.difficulty)})
    return out


def match_details(data: planner.PlayerData) -> dict[tuple[int, int, int], dict]:
    """(player id, gw, slot) -> that match's expected minutes, xG, xA, clean-sheet chance
    and defensive-contribution chance (None for keepers), plus the xP formula's inputs."""
    if data.detail is None:
        return {}
    def num(x, nd=4):
        return None if pd.isna(x) else round(float(x), nd)
    return {(int(r.id), int(r.gw), int(r.slot)): {
        "xmin": round(float(r.xmin)), "xg": num(r.xg, 2), "xa": num(r.xa, 2),
        "cs": num(r.cs, 3), "dc": num(r.dc),
        # Inputs for recomputing this match's xP in the browser when the user overrides.
        "in": {"pp": num(r.pp), "p60": num(r.p60), "am": num(r.am, 2), "g90": num(r.g90),
               "a90": num(r.a90), "b90": num(r.b90), "bcs90": num(r.bcs90), "s90": num(r.s90), "dc90": num(r.dc90),
               "thr": None if pd.isna(r.thr) else int(r.thr), "lam": num(r.lam)},
    } for r in data.detail.itertuples()}


def player_json(r, horizon: int, fixtures: dict[int, list[dict]],
                gw_xp: pd.DataFrame | None = None, details: dict | None = None) -> dict:
    pid = int(r.id)
    fx = [{**f, **(details or {}).get((pid, f["gw"], f["slot"]), {})}
          for f in fixtures.get(int(r.team), [])]
    return {
        "id": int(r.id),
        "name": r.web_name,
        "code": int(r.code),   # for the official player photo
        "team": r.team_name,
        "team_id": int(r.team),
        "pos": r.position,
        "price": round(float(r.price), 1),
        "form": float(r.form),
        "ppg": float(r.points_per_game),
        "xp": round(float(r.xp), 2),
        "xp_gw": round(float(r.xp) / horizon, 2),
        "status": r.status,
        "chance": None if pd.isna(r.chance_of_playing_next_round)
                  else int(r.chance_of_playing_next_round),
        "selected": float(r.selected_by_percent),
        "fixtures": fx,
        "gw_xp": [] if gw_xp is None else [round(float(x), 2) for x in gw_xp.loc[r.id]],
    }


def next_deadline(gw: int) -> str | None:
    """The FPL transfer deadline of gameweek `gw` (from the cached bootstrap data)."""
    try:
        events = fpl_data.fetch_bootstrap()["events"]
    except requests.RequestException:
        return None
    return next((ev["deadline_time"] for ev in events if ev["id"] == gw), None)


# ---- Routes ---------------------------------------------------------------------

@app.get("/api/players")
def players(response: Response):
    """Every player's projection over the next HORIZON gameweeks."""
    horizon = HORIZON
    try:
        data = player_data(horizon)
    except requests.RequestException as e:
        raise HTTPException(502, f"Couldn't load data from the FPL API: {e}")
    fx, details = fixtures_by_team(data), match_details(data)
    p = data.players.sort_values("xp", ascending=False)
    # Let the CDN serve repeat requests for 15 minutes, and stale copies while refreshing.
    response.headers["Cache-Control"] = "public, max-age=0, s-maxage=900, stale-while-revalidate=3600"
    return {
        "gw": data.gw,
        "deadline": next_deadline(data.gw),   # ISO time of that gameweek's FPL deadline
        "horizon": data.horizon,
        "odds": list(data.odds_fixtures),
        "model": MODEL_KEY,
        "gws": list(range(data.gw, data.gw + data.horizon)),
        "players": [player_json(r, horizon, fx, data.gw_xp, details) for r in p.itertuples()],
    }


@app.get("/api/team/{team_id}")
def team(team_id: int, response: Response):
    """The 15 player ids in a manager's latest squad, for highlighting in the database."""
    if team_id <= 0:
        raise HTTPException(400, "Enter your team ID as a number, e.g. 123456.")
    try:
        name, gw, squad = fpl_entry.load_squad(team_id)
    except requests.HTTPError as e:
        code = e.response.status_code if e.response is not None else None
        if code == 404:
            raise HTTPException(404, f"No FPL team found with ID {team_id}.")
        if code == 503:
            raise HTTPException(503, "The FPL API is down, probably for a gameweek update. "
                                     "Try again later.")
        raise HTTPException(502, f"FPL API error: {e}")
    except requests.RequestException as e:
        raise HTTPException(502, f"Couldn't reach the FPL API: {e}")
    except RuntimeError as e:
        raise HTTPException(400, str(e))
    response.headers["Cache-Control"] = "public, s-maxage=300, stale-while-revalidate=900"
    return {"team_id": team_id, "name": name, "gw": gw, "players": squad}


@app.get("/api/team/{team_id}/money")
def team_money(team_id: int, response: Response):
    """What a manager can spend: bank, free transfers and the selling price of each of
    his 15 players (FPL keeps half of any price rise), all in £m."""
    if team_id <= 0:
        raise HTTPException(400, "Enter your team ID as a number, e.g. 123456.")
    try:
        bootstrap = fpl_data.fetch_bootstrap()
        now_cost = {e["id"]: e["now_cost"] for e in bootstrap["elements"]}
        entry = fpl_entry.load_entry(team_id, now_cost)
    except requests.HTTPError as e:
        code = e.response.status_code if e.response is not None else None
        if code == 404:
            raise HTTPException(404, f"No FPL team found with ID {team_id}.")
        raise HTTPException(502, f"FPL API error: {e}")
    except requests.RequestException as e:
        raise HTTPException(502, f"Couldn't reach the FPL API: {e}")
    except RuntimeError as e:
        raise HTTPException(400, str(e))
    response.headers["Cache-Control"] = "public, s-maxage=300, stale-while-revalidate=900"
    return {"team_id": team_id, "bank": entry.bank / 10, "free_transfers": entry.free_transfers,
            "selling": {str(pid): price / 10 for pid, price in entry.selling_price.items()}}


# ---- When the odds were last updated --------------------------------------------------
# The time of the last commit that changed odds.csv: from local git when running from a
# checkout, otherwise from GitHub's API (Vercel deployments have no .git). None if neither
# answers, and the page then shows the disclaimer without a date.
ODDS_REPO = (f"{os.environ['VERCEL_GIT_REPO_OWNER']}/{os.environ['VERCEL_GIT_REPO_SLUG']}"
             if os.environ.get("VERCEL_GIT_REPO_SLUG") else "RyanPhilipJacob/fpl_planner")
_odds_updated: tuple[float, str | None] | None = None


def odds_updated() -> str | None:
    global _odds_updated
    if _odds_updated and time.time() - _odds_updated[0] < CACHE_TTL:
        return _odds_updated[1]
    when = None
    if (ROOT / ".git").exists():
        try:
            out = subprocess.run(["git", "log", "-1", "--format=%cI", "--", "odds.csv"],
                                 cwd=ROOT, capture_output=True, text=True, timeout=5)
            when = out.stdout.strip() or None
        except (OSError, subprocess.SubprocessError):
            pass
    if when is None:
        try:
            r = requests.get(f"https://api.github.com/repos/{ODDS_REPO}/commits",
                             params={"path": "odds.csv", "per_page": 1}, timeout=4,
                             headers={"Accept": "application/vnd.github+json"})
            r.raise_for_status()
            commits = r.json()
            when = commits[0]["commit"]["committer"]["date"] if commits else None
        except (requests.RequestException, ValueError, KeyError, IndexError):
            pass
    _odds_updated = (time.time(), when)
    return when


@app.get("/api/teams")
def teams(response: Response):
    """Every team's matches over the next HORIZON gameweeks with the bookmaker odds from
    odds.csv: the team's expected goals, the opponent's, and its clean-sheet chance."""
    try:
        data = player_data(HORIZON)
        bootstrap = fpl_data.fetch_bootstrap()
    except requests.RequestException as e:
        raise HTTPException(502, f"Couldn't load data from the FPL API: {e}")
    fx = fpl_data.fixture_odds(data.fixtures, fpl_data.load_odds(bootstrap))
    fx = fx.sort_values(["gw", "slot"], kind="stable")
    short = {t["id"]: t["short_name"] for t in bootstrap["teams"]}
    def num(x, nd):
        return None if pd.isna(x) else round(float(x), nd)
    by_team: dict[int, list[dict]] = {}
    for r in fx.itertuples():
        by_team.setdefault(int(r.team), []).append({
            "gw": int(r.gw), "opp": short[int(r.opp)], "home": bool(r.home),
            "fdr": int(r.difficulty), "goals": num(r.goals_for, 2),
            "conceded": num(r.goals_against, 2), "cs": num(r.cs, 3)})
    response.headers["Cache-Control"] = "public, max-age=0, s-maxage=900, stale-while-revalidate=3600"
    return {
        "gw": data.gw,
        "horizon": data.horizon,
        "gws": list(range(data.gw, data.gw + data.horizon)),
        "odds": list(data.odds_fixtures),
        "odds_updated": odds_updated(),   # ISO time odds.csv was last committed, or None
        "teams": [{"id": t["id"], "short": t["short_name"], "name": t["name"],
                   "code": t["code"],   # for the official badge
                   "fixtures": by_team.get(t["id"], [])} for t in bootstrap["teams"]],
    }


FORM_TTL = 60  # seconds; the cards follow the gameweek being played
_form_cache: tuple[float, dict] | None = None
_form_lock = threading.Lock()


@app.get("/api/form")
def form(response: Response):
    """The most in-form players in each position: FPL points over each player's last 6
    gameweeks, including the one being played once his club's match is over."""
    global _form_cache
    response.headers["Cache-Control"] = "public, max-age=0, s-maxage=60, stale-while-revalidate=300"
    with _form_lock:
        if _form_cache and time.time() - _form_cache[0] < FORM_TTL:
            return _form_cache[1]
        try:
            body = form_json()
        except requests.RequestException as e:
            if _form_cache:   # FPL goes down for updates; keep showing the last answer
                return _form_cache[1]
            raise HTTPException(502, f"Couldn't load data from the FPL API: {e}")
        _form_cache = (time.time(), body)
        return body


def form_json() -> dict:
    data = player_data(HORIZON)
    bootstrap = fpl_data.fetch_bootstrap()
    pts = fpl_data.recent_points(bootstrap)
    p = data.players.set_index("id")
    clubs = {t["short_name"]: t for t in bootstrap["teams"]}
    pts = pts[pts.index.isin(p.index)]
    total = pts.sum(axis=1)
    out = {}
    for pos in ("GKP", "DEF", "MID", "FWD"):
        ids = total[p.loc[total.index, "position"] == pos].sort_values(ascending=False).head(5).index
        out[pos] = [{"id": int(i), "name": p.at[i, "web_name"], "team": p.at[i, "team_name"],
                     "team_name": clubs[p.at[i, "team_name"]]["name"],
                     "team_code": int(clubs[p.at[i, "team_name"]]["code"]),
                     "pos": pos, "code": int(p.at[i, "code"]),
                     "price": round(float(p.at[i, "price"]), 1),
                     "gws": [int(g) for g in pts.columns[pts.loc[i].notna()]],
                     "points": [int(x) for x in pts.loc[i].dropna()], "total": int(total[i])} for i in ids]
    return {"positions": out}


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
