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
HOME_ADJ, AWAY_ADJ = 1.05, 0.95   # small home/away tweak to the forward fixture multiplier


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
        "starts", "bonus", "expected_goals_per_90", "expected_assists_per_90",
        "expected_goals_conceded",
    ]].copy()
    for col in ("points_per_game", "form", "selected_by_percent", "expected_goals_per_90",
                "expected_assists_per_90", "expected_goals_conceded"):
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


def team_defensive_weakness(players: pd.DataFrame) -> pd.Series:
    """Each team's xG conceded per 90 divided by the league average (above 1 = leaky).

    FPL has no team-level xG conceded, but a goalkeeper's expected_goals_conceded covers
    the minutes he was on the pitch, so summing a team's keepers gives the team figure.
    """
    gk = players[players["position"] == "GKP"].groupby("team")[["expected_goals_conceded",
                                                                  "minutes"]].sum()
    per90 = gk["expected_goals_conceded"] / gk["minutes"].where(gk["minutes"] > 0) * 90
    return per90 / per90.mean()


def project_points(players: pd.DataFrame, fixtures: pd.DataFrame, gws_played: int) -> pd.DataFrame:
    """Projected total points over the fixture window, in column `xp`.

    Forwards (per fixture, summed over the window):
        xP = appearance + (m/90) * A * (4 * xG/90 + 3 * xA/90) + bonus/90 * (m/90)
      m          = expected minutes = availability * P(start) * typical minutes per start
      appearance = 2 * P(60+ mins) + 1 * P(plays, under 60)
      A          = opponent's xG conceded per 90 / league average, x1.05 home, x0.95 away

    Everyone else (simple form model):
        xP = (0.6 * points_per_game + 0.4 * form) * availability * minutes share
             * sum over fixtures of (1 + 0.1 * (3 - FDR))

    availability = chance_of_playing_next_round (0 if injured/suspended/gone).
    Double gameweeks count twice, blanks count zero.
    """
    df = players.copy()
    gws = max(gws_played, 1)

    chance = df["chance_of_playing_next_round"]
    available = df["status"].isin(["a", "d"])
    df["availability"] = (chance.fillna(100) / 100.0).where(available, 0.0)

    # --- Everyone except forwards: form model -------------------------------------
    base = 0.6 * df["points_per_game"] + 0.4 * df["form"]
    df["minutes_share"] = (df["minutes"] / (90.0 * gws)).clip(upper=1.0)
    if fixtures.empty:
        df["fixture_factor"] = 0.0
    else:
        fx = fixtures.assign(factor=1 + 0.1 * (3 - fixtures["difficulty"]))
        df["fixture_factor"] = df["team"].map(fx.groupby("team")["factor"].sum()).fillna(0.0)
    form_xp = base * df["availability"] * df["minutes_share"] * df["fixture_factor"]

    # --- Forwards: xG/xA model ----------------------------------------------------
    starts = df["starts"]
    df["p_start"] = (starts / gws).clip(upper=1.0)
    df["start_minutes"] = (df["minutes"] / starts.where(starts > 0)).clip(upper=90).fillna(0.0)
    p_play = df["availability"] * df["p_start"]
    df["exp_minutes"] = p_play * df["start_minutes"]
    # No per-match minutes in the bulk data: a starter whose typical start lasts 60+
    # minutes is counted as reaching 60, otherwise as playing under 60.
    reaches_60 = df["start_minutes"] >= 60
    appearance = 2 * p_play.where(reaches_60, 0.0) + 1 * p_play.where(~reaches_60, 0.0)
    bonus90 = (df["bonus"] / df["minutes"].where(df["minutes"] > 0) * 90).fillna(0.0)
    attack90 = 4 * df["expected_goals_per_90"] + 3 * df["expected_assists_per_90"]

    if fixtures.empty:
        df["n_fixtures"], df["attack_factor"] = 0, 0.0
    else:
        weakness = team_defensive_weakness(df)
        fx = fixtures.assign(A=fixtures["opp"].map(weakness).fillna(1.0)
                             * fixtures["home"].map({True: HOME_ADJ, False: AWAY_ADJ}))
        by_team = fx.groupby("team")
        df["n_fixtures"] = df["team"].map(by_team.size()).fillna(0).astype(int)
        df["attack_factor"] = df["team"].map(by_team["A"].sum()).fillna(0.0)  # sum of A
    m90 = df["exp_minutes"] / 90
    fwd_xp = (df["n_fixtures"] * (appearance + bonus90 * m90)
              + m90 * attack90 * df["attack_factor"])

    df["xp"] = fwd_xp.where(df["position"] == "FWD", form_xp).round(2)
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
