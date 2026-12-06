"""Fetch player and fixture data from the official FPL API and build projections."""
from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np
import pandas as pd
import requests

BASE_URL = "https://fantasy.premierleague.com/api"
CACHE_DIR = Path(__file__).parent / "data"
ODDS_PATH = Path(__file__).parent / "odds.csv"   # optional bookmaker odds per fixture
CACHE_TTL_SECONDS = 60 * 60  # refresh at most hourly
POSITIONS = {1: "GKP", 2: "DEF", 3: "MID", 4: "FWD"}
HOME_ADJ, AWAY_ADJ = 1.05, 0.95   # small home/away tweak to attacking output

# FPL scoring (game_config.scoring in bootstrap-static) and defensive-contribution
# thresholds (2025/26 rules: 10 CBIT for defenders, 12 CBIRT for midfielders).
GOAL_PTS = {"GKP": 6, "DEF": 6, "MID": 5, "FWD": 4}
ASSIST_PTS = 3
CS_PTS = {"GKP": 4, "DEF": 4, "MID": 1, "FWD": 0}
DC_PTS = 2
DC_THRESHOLD = {"DEF": 10, "MID": 12}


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
        "starts", "bonus", "expected_goals", "expected_goals_per_90",
        "expected_assists_per_90", "expected_goals_conceded", "saves_per_90",
        "defensive_contribution_per_90",
    ]].copy()
    for col in ("points_per_game", "form", "selected_by_percent", "expected_goals",
                "expected_goals_per_90", "expected_assists_per_90", "expected_goals_conceded",
                "saves_per_90", "defensive_contribution_per_90"):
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


def team_strengths(players: pd.DataFrame) -> pd.DataFrame:
    """Per team: xG conceded per 90, and attack/defence ratios to the league average.

    FPL has no team-level xG, so it's built from players: a goalkeeper's
    expected_goals_conceded and minutes cover the time he was on the pitch, so a team's
    keepers give its xG conceded and matches played; its players' xG gives its attack.
    """
    gk = players[players["position"] == "GKP"].groupby("team")[
        ["expected_goals_conceded", "minutes"]].sum()
    matches = (gk["minutes"] / 90).where(gk["minutes"] > 0)
    t = pd.DataFrame({
        "xgc90": gk["expected_goals_conceded"] / matches,
        "xg90": players.groupby("team")["expected_goals"].sum() / matches,
    })
    t = t.fillna(t.mean())
    t["weakness"] = t["xgc90"] / t["xgc90"].mean()    # above 1 = leaky defence
    t["attack"] = t["xg90"] / t["xg90"].mean()        # above 1 = dangerous attack
    return t


def poisson_at_least(mu: pd.Series, k: int) -> pd.Series:
    """P(X >= k) for X ~ Poisson(mu), elementwise."""
    term = np.exp(-mu)          # P(X = 0)
    below = term.copy()
    for i in range(1, k):
        term = term * mu / i
        below = below + term
    return (1 - below).clip(lower=0.0)


def load_odds(bootstrap: dict, path: Path = ODDS_PATH) -> pd.DataFrame:
    """Bookmaker odds per team per fixture, from a CSV with columns
    gw, team, opp, home, goals, cs  (FPL short names; goals = the team's expected goals,
    cs = its clean-sheet probability, 0-1). Returns team/opp as FPL ids. Empty if no file.
    """
    cols = ["gw", "team", "opp", "goals", "cs"]
    if not path.exists():
        return pd.DataFrame(columns=cols)
    odds = pd.read_csv(path)
    ids = {t["short_name"]: t["id"] for t in bootstrap["teams"]}
    unknown = sorted(set(odds["team"]).union(odds["opp"]) - set(ids))
    if unknown:
        raise ValueError(f"{path.name}: unknown team names {unknown}; use FPL short names "
                         f"like {', '.join(sorted(ids)[:4])}")
    odds["team"], odds["opp"] = odds["team"].map(ids), odds["opp"].map(ids)
    if odds["cs"].max() > 1:
        odds["cs"] = odds["cs"] / 100          # accept percentages too
    return odds[cols]


def fixture_odds(fixtures: pd.DataFrame, odds: pd.DataFrame | None) -> pd.DataFrame:
    """fixtures plus the bookmaker columns that match each one (NaN where there are none):
    goals_for = the team's expected goals, goals_against = the opponent's, cs = P(CS)."""
    fx = fixtures.copy()
    if odds is None or odds.empty:
        fx["goals_for"] = fx["goals_against"] = fx["cs"] = np.nan
        return fx
    own = odds.rename(columns={"goals": "goals_for"})
    opp = odds.rename(columns={"team": "opp", "opp": "team", "goals": "goals_against"})
    fx = fx.merge(own[["gw", "team", "opp", "goals_for", "cs"]], on=["gw", "team", "opp"], how="left")
    return fx.merge(opp[["gw", "team", "opp", "goals_against"]], on=["gw", "team", "opp"], how="left")


def odds_coverage(fixtures: pd.DataFrame, odds: pd.DataFrame | None) -> tuple[int, int]:
    """(fixtures in the window with bookmaker odds, fixtures in the window), counting matches."""
    fx = fixture_odds(fixtures, odds)
    return int(fx["cs"].notna().sum()) // 2, len(fx) // 2


def fixture_terms(fixtures: pd.DataFrame, strengths: pd.DataFrame,
                  odds: pd.DataFrame | None = None) -> pd.DataFrame:
    """Per team, sums over its fixtures in the window of the per-fixture model inputs.

    Where bookmaker odds exist for a fixture they're used; otherwise the xG estimate:
      A       goals/assists multiplier: bookmaker expected goals / the team's xG per 90;
              else opponent's defensive weakness x home/away tweak
      lam     expected goals conceded: the opponent's bookmaker expected goals;
              else own xG conceded per 90 x opponent's attack ratio x reversed tweak
      p_cs    P(clean sheet): bookmaker probability; else exp(-lam) (Poisson)
      opp_att opponent's attack (scales saves): opponent's bookmaker expected goals /
              league-average xG per 90; else opponent's attack ratio x tweak
    """
    cols = ["n", "A", "lam", "p_cs", "opp_att"]
    if fixtures.empty:
        return pd.DataFrame(columns=cols, dtype=float)
    fx = fixture_odds(fixtures, odds)
    att_venue = fx["home"].map({True: HOME_ADJ, False: AWAY_ADJ})
    def_venue = fx["home"].map({True: AWAY_ADJ, False: HOME_ADJ})
    opp_attack = fx["opp"].map(strengths["attack"]).fillna(1.0)
    est_lam = fx["team"].map(strengths["xgc90"]).fillna(strengths["xgc90"].mean())         * opp_attack * def_venue
    lam = fx["goals_against"].fillna(est_lam)
    terms = pd.DataFrame({
        "team": fx["team"],
        "n": 1.0,
        "A": (fx["goals_for"] / fx["team"].map(strengths["xg90"])).fillna(
            fx["opp"].map(strengths["weakness"]).fillna(1.0) * att_venue),
        "lam": lam,
        "p_cs": fx["cs"].fillna(np.exp(-lam)),
        "opp_att": (fx["goals_against"] / strengths["xg90"].mean()).fillna(
            opp_attack * def_venue),           # opponent away when we're home: x0.95
    })
    return terms.groupby("team")[cols].sum()


def project_points(players: pd.DataFrame, fixtures: pd.DataFrame, gws_played: int,
                   odds: pd.DataFrame | None = None) -> pd.DataFrame:
    """Projected total points over the fixture window, in column `xp`.

    Per fixture, summed over the window (double gameweeks count twice, blanks zero):

      GK  = appearance + P(60+) * [4 * P(CS) - 0.5 * E(GC)] + E(saves) / 3 + bonus
      DEF = appearance + P(60+) * [4 * P(CS) - 0.5 * E(GC)]
            + (m/90) * A * (6 * xG/90 + 3 * xA/90) + DC + bonus
      MID = appearance + (m/90) * A * (5 * xG/90 + 3 * xA/90) + P(60+) * P(CS) * 1 + DC + bonus
      FWD = appearance + (m/90) * A * (4 * xG/90 + 3 * xA/90) + bonus

    m          = expected minutes = availability * P(start) * typical minutes per start
    appearance = 2 * P(60+ mins) + 1 * P(plays, under 60)
    A          = opponent's xG conceded per 90 / league average, x1.05 home, x0.95 away
    E(GC)      = own xG conceded per 90 x opponent's attack ratio (x0.95 home, x1.05 away)
    P(CS)      = exp(-E(GC))
    DC         = 2 * P(plays) * P(defensive actions in a match >= threshold), Poisson
    E(saves)   = saves per 90 x (m/90) x opponent's attack ratio
    bonus      = bonus points per 90 x (m/90)
    Where `odds` has bookmaker figures for a fixture, they replace A, E(GC), P(CS) and the
    opponent's attack for that fixture (see fixture_terms).
    availability = chance_of_playing_next_round (0 if injured/suspended/gone).
    """
    df = players.copy()
    gws = max(gws_played, 1)
    pos = df["position"]

    chance = df["chance_of_playing_next_round"]
    available = df["status"].isin(["a", "d"])
    df["availability"] = (chance.fillna(100) / 100.0).where(available, 0.0)

    # --- Minutes ---------------------------------------------------------------------
    starts = df["starts"]
    df["p_start"] = (starts / gws).clip(upper=1.0)
    df["start_minutes"] = (df["minutes"] / starts.where(starts > 0)).clip(upper=90).fillna(0.0)
    p_play = df["availability"] * df["p_start"]
    df["exp_minutes"] = p_play * df["start_minutes"]
    m90 = df["exp_minutes"] / 90
    # No per-match minutes in the bulk data: a starter whose typical start lasts 60+
    # minutes is counted as reaching 60, otherwise as playing under 60.
    reaches_60 = df["start_minutes"] >= 60
    p60 = p_play.where(reaches_60, 0.0)
    appearance = 2 * p60 + 1 * p_play.where(~reaches_60, 0.0)

    # --- Per-match terms that don't depend on the opponent ---------------------------
    per90 = lambda col: (df[col] / df["minutes"].where(df["minutes"] > 0) * 90).fillna(0.0)
    bonus = per90("bonus") * m90
    threshold = pos.map(DC_THRESHOLD)
    dc_mu = df["defensive_contribution_per_90"] * df["start_minutes"] / 90
    dc = pd.Series(0.0, index=df.index)
    for k in DC_THRESHOLD.values():
        rows = threshold == k
        dc[rows] = DC_PTS * p_play[rows] * poisson_at_least(dc_mu[rows], k)
    attack90 = pos.map(GOAL_PTS) * df["expected_goals_per_90"] \
        + ASSIST_PTS * df["expected_assists_per_90"]
    attack90 = attack90.where(pos != "GKP", 0.0)   # the GK formula has no attacking term

    # --- Opponent-dependent terms, summed over each team's fixtures ------------------
    fx = fixture_terms(fixtures, team_strengths(df), odds)
    team = lambda col: df["team"].map(fx[col]).fillna(0.0)
    df["n_fixtures"] = team("n").astype(int)
    df["attack_factor"] = team("A")      # sum of A
    df["exp_conceded"] = team("lam")     # sum of E(GC)
    df["cs_chance"] = team("p_cs")       # sum of P(CS)

    defence = p60 * (pos.map(CS_PTS) * df["cs_chance"]
                     - 0.5 * df["exp_conceded"].where(pos.isin(["GKP", "DEF"]), 0.0))
    saves = (df["saves_per_90"] * m90 * team("opp_att") / 3).where(pos == "GKP", 0.0)

    df["xp"] = (df["n_fixtures"] * (appearance + dc + bonus)
                + m90 * attack90 * df["attack_factor"]
                + defence + saves).round(2)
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
