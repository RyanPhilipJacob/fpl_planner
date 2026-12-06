"""Fetch player and fixture data from the official FPL API and build projections."""
from __future__ import annotations

import json
import time
from pathlib import Path

import pandas as pd
import requests

BASE_URL = "https://fantasy.premierleague.com/api"
CACHE_DIR = Path(__file__).parent / "data"
CACHE_TTL_SECONDS = 60 * 60  # refresh at most hourly
POSITIONS = {1: "GKP", 2: "DEF", 3: "MID", 4: "FWD"}


def _get(endpoint: str, cache_name: str, refresh: bool = False):
    """GET an FPL endpoint, caching the JSON locally to avoid hammering the API."""
    CACHE_DIR.mkdir(exist_ok=True)
    path = CACHE_DIR / cache_name
    if not refresh and path.exists() and time.time() - path.stat().st_mtime < CACHE_TTL_SECONDS:
        return json.loads(path.read_text(encoding="utf-8"))
    resp = requests.get(f"{BASE_URL}/{endpoint}", timeout=30,
                        headers={"User-Agent": "fpl-planner/0.1"})
    resp.raise_for_status()
    data = resp.json()
    path.write_text(json.dumps(data), encoding="utf-8")
    return data


def fetch_bootstrap(refresh: bool = False) -> dict:
    return _get("bootstrap-static/", "bootstrap.json", refresh)


def fetch_fixtures(refresh: bool = False) -> list[dict]:
    return _get("fixtures/?future=1", "fixtures.json", refresh)


def next_gameweek(bootstrap: dict) -> int:
    for ev in bootstrap["events"]:
        if ev["is_next"]:
            return ev["id"]
    raise RuntimeError("No upcoming gameweek found (season over?)")


def finished_gameweeks(bootstrap: dict) -> int:
    return sum(1 for ev in bootstrap["events"] if ev["finished"])


def load_players(bootstrap: dict) -> pd.DataFrame:
    teams = {t["id"]: t["short_name"] for t in bootstrap["teams"]}
    df = pd.DataFrame(bootstrap["elements"])
    df = df[[
        "id", "web_name", "team", "element_type", "now_cost", "total_points",
        "points_per_game", "form", "minutes", "status",
        "chance_of_playing_next_round", "selected_by_percent",
    ]].copy()
    for col in ("points_per_game", "form", "selected_by_percent"):
        df[col] = pd.to_numeric(df[col], errors="coerce").fillna(0.0)
    df["team_name"] = df["team"].map(teams)
    df["position"] = df["element_type"].map(POSITIONS)
    df["price"] = df["now_cost"] / 10.0
    return df


def fixture_table(fixtures: list[dict], start_gw: int, horizon: int) -> pd.DataFrame:
    """One row per (team, fixture) in the window, with that team's difficulty rating."""
    end_gw = start_gw + horizon - 1
    rows = []
    for f in fixtures:
        gw = f.get("event")
        if gw is None or not (start_gw <= gw <= end_gw):
            continue  # unscheduled or outside the window
        rows.append({"team": f["team_h"], "gw": gw, "opp": f["team_a"], "home": True,
                     "difficulty": f["team_h_difficulty"]})
        rows.append({"team": f["team_a"], "gw": gw, "opp": f["team_h"], "home": False,
                     "difficulty": f["team_a_difficulty"]})
    return pd.DataFrame(rows, columns=["team", "gw", "opp", "home", "difficulty"])


def project_points(players: pd.DataFrame, fixtures: pd.DataFrame, gws_played: int) -> pd.DataFrame:
    """Simple, transparent projection of total points over the fixture window.

    per-game base  = 0.6 * points_per_game + 0.4 * form
    availability   = chance_of_playing_next_round (or 0 if injured/suspended/gone)
    minutes share  = minutes / (90 * gameweeks played), capped at 1
    fixture factor = 1 + 0.1 * (3 - FDR) per fixture (FDR 2 -> 1.1, FDR 5 -> 0.8);
                     double gameweeks count twice, blanks count zero.
    """
    df = players.copy()
    base = 0.6 * df["points_per_game"] + 0.4 * df["form"]

    chance = df["chance_of_playing_next_round"]
    available = df["status"].isin(["a", "d"])
    df["availability"] = (chance.fillna(100) / 100.0).where(available, 0.0)

    df["minutes_share"] = (df["minutes"] / (90.0 * max(gws_played, 1))).clip(upper=1.0)

    if fixtures.empty:
        df["fixture_factor"] = 0.0
    else:
        fx = fixtures.assign(factor=1 + 0.1 * (3 - fixtures["difficulty"]))
        df["fixture_factor"] = df["team"].map(fx.groupby("team")["factor"].sum()).fillna(0.0)

    df["xp"] = (base * df["availability"] * df["minutes_share"] * df["fixture_factor"]).round(2)
    return df


def fixture_strings(bootstrap: dict, fixtures: pd.DataFrame) -> dict[int, str]:
    """e.g. {1: 'CHE(H) bou(a) ...'} — uppercase home, lowercase away, ordered by GW."""
    teams = {t["id"]: t["short_name"] for t in bootstrap["teams"]}
    out: dict[int, list[str]] = {}
    for r in fixtures.sort_values("gw").itertuples():
        name = teams[r.opp]
        out.setdefault(r.team, []).append(f"{name}(H)" if r.home else f"{name.lower()}(a)")
    return {k: " ".join(v) for k, v in out.items()}


if __name__ == "__main__":
    import sys
    sys.stdout.reconfigure(encoding="utf-8")  # player names include accents
    b = fetch_bootstrap()
    gw = next_gameweek(b)
    players = project_points(load_players(b), fixture_table(fetch_fixtures(), gw, 5),
                             finished_gameweeks(b))
    print(f"Loaded {len(players)} players; next gameweek GW{gw}\n")
    print(players.sort_values("xp", ascending=False)
          [["web_name", "team_name", "position", "price", "form", "points_per_game", "xp"]]
          .head(20).to_string(index=False))
