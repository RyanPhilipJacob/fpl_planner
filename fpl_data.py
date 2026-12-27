"""Fetch player and fixture data from the official FPL API and build projections."""
from __future__ import annotations

import json
import os
import tempfile
import time
from pathlib import Path

import numpy as np
import pandas as pd
import requests

BASE_URL = "https://fantasy.premierleague.com/api"
# Serverless hosts (Vercel) only allow writing to the temp folder.
CACHE_DIR = (Path(tempfile.gettempdir()) / "fpl-planner" if os.environ.get("VERCEL")
             else Path(__file__).parent / "data")
ODDS_PATH = Path(__file__).parent / "odds.csv"   # optional bookmaker odds per fixture
OVERRIDES_PATH = Path(__file__).parent / "overrides.csv"  # optional manual minutes per gameweek
KEEPERS_PATH = Path(__file__).parent / "keepers.csv"      # keepers' totals from last season
KEEPER_TOTALS = ["minutes", "saves", "xgc", "clean_sheets", "bonus"]
ATTACKERS_PATH = Path(__file__).parent / "attackers.csv"  # midfielders' and forwards'
ATTACKER_TOTALS = ["minutes", "xg", "xa", "bonus"]
CACHE_TTL_SECONDS = 60 * 60  # refresh at most hourly
LIVE_TTL_SECONDS = 2 * 60    # points in a gameweek that is still being played
POSITIONS = {1: "GKP", 2: "DEF", 3: "MID", 4: "FWD"}
HOME_ADJ, AWAY_ADJ = 1.05, 0.95   # small home/away tweak to attacking output

# FPL scoring (game_config.scoring in bootstrap-static) and defensive-contribution
# thresholds (2025/26 rules: 10 CBIT for defenders, 12 CBIRT for midfielders and forwards).
GOAL_PTS = {"GKP": 6, "DEF": 6, "MID": 5, "FWD": 4}
ASSIST_PTS = 3
CS_PTS = {"GKP": 4, "DEF": 4, "MID": 1, "FWD": 0}
DC_PTS = 2
DC_THRESHOLD = {"DEF": 10, "MID": 12, "FWD": 12}
# Per-90 rates are pulled toward the position average as if the player had also played
# this many minutes at that average, so a one-match sample can't make a star. 180 (two
# full matches) barely moves regulars; it was the best fit to a reference projection set.
PRIOR_MINUTES = 180
# Half a season can't tell a hot streak from a good player, so midfielders' and forwards'
# xG, xA and bonus also count last season, each minute worth this much of one from now.
# In GW6-16 this beat using this season alone.
LAST_SEASON_WEIGHT = 0.5
# Outfielders' minutes: a match this many matches ago counts half as much as the latest.
# In GW6-16 this predicted minutes better than counting the whole season equally.
MINUTES_HALF_LIFE = 3
# Keepers' saves and bonus depend far more on the match than on the keeper, so their own
# records (this season and last) are pulled much harder toward average, and so is each
# opponent's record of forcing saves. Tuned to the keeper order of a reference projection
# set, and checked against this season's results.
KEEPER_SAVES_PRIOR = 5500    # minutes of an average keeper
KEEPER_BONUS_PRIOR = 10000   # minutes of an average keeper's clean sheets
SAVES_FORCED_PRIOR = 20      # matches of an average opponent


def _get(endpoint: str, cache_name: str, refresh: bool = False,
         ttl: float | None = CACHE_TTL_SECONDS):
    """GET an FPL endpoint, caching the JSON locally to avoid hammering the API.
    ttl=None caches forever (for data that can't change, like a checked gameweek)."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path = CACHE_DIR / cache_name
    fresh = path.exists() and (ttl is None or time.time() - path.stat().st_mtime < ttl)
    if not refresh and fresh:
        return json.loads(path.read_text(encoding="utf-8"))
    resp = requests.get(f"{BASE_URL}/{endpoint}", timeout=30,
                        headers={"User-Agent": "fpl-planner/0.1"})
    resp.raise_for_status()
    data = resp.json()
    path.write_text(json.dumps(data), encoding="utf-8")
    return data


def _live(gw: int, checked: bool, refresh: bool = False) -> dict:
    """Points and stats for every player in one gameweek.

    Once FPL has checked a gameweek (bonus added, corrections done) it can't change, so it
    is cached for good, under its own name: a copy saved while the gameweek was still being
    played lives in live_{gw}.json and is never mistaken for the final numbers.
    """
    if checked:
        return _get(f"event/{gw}/live/", f"live_{gw}_final.json", refresh, ttl=None)
    return _get(f"event/{gw}/live/", f"live_{gw}.json", refresh)


def fetch_bootstrap(refresh: bool = False) -> dict:
    return _get("bootstrap-static/", "bootstrap.json", refresh)


def fetch_fixtures(refresh: bool = False) -> list[dict]:
    """Every fixture of the season, played and unplayed."""
    return _get("fixtures/", "fixtures_all.json", refresh)


def fetch_match_history(bootstrap: dict, fixtures: list[dict], refresh: bool = False) -> pd.DataFrame:
    """Minutes, clean sheet, bonus and saves for every player in every finished fixture of
    his team, who it was against (blank if he has changed club since), and whether he's a
    keeper.

    One row per (player, fixture), from the per-gameweek live endpoint: one request per
    gameweek, and gameweeks FPL has checked are cached for good. A player is listed for
    his team's fixture even when he didn't play (minutes 0), so absences are visible.
    """
    finished = {f["id"] for f in fixtures if f.get("finished_provisional") or f.get("finished")}
    checked = {ev["id"] for ev in bootstrap["events"] if ev["data_checked"]}
    gws = sorted({f["event"] for f in fixtures if f["id"] in finished and f["event"]})
    sides = {f["id"]: (f["team_h"], f["team_a"]) for f in fixtures}
    club = {el["id"]: el["team"] for el in bootstrap["elements"]}
    keepers = {el["id"] for el in bootstrap["elements"] if POSITIONS[el["element_type"]] == "GKP"}
    rows = []
    for gw in gws:
        live = _live(gw, gw in checked, refresh)
        for el in live["elements"]:
            # FPL lists saves per match only when they score (3+), so use the gameweek's
            # total, shared equally between his matches in a double gameweek.
            saves = el["stats"]["saves"] / max(len(el["explain"]), 1)
            for ex in el["explain"]:
                if ex["fixture"] in finished:
                    home, away = sides[ex["fixture"]]
                    stat = {s["identifier"]: s["value"] for s in ex["stats"]}
                    rows.append((el["id"], gw, ex["fixture"], stat.get("minutes", 0),
                                 stat.get("clean_sheets", 0), stat.get("bonus", 0), saves,
                                 {home: away, away: home}.get(club.get(el["id"])),
                                 el["id"] in keepers))
    return pd.DataFrame(rows, columns=["id", "gw", "fixture", "minutes", "clean_sheet", "bonus",
                                       "saves", "opp", "keeper"])


def saves_forced(history: pd.DataFrame) -> pd.DataFrame:
    """Per team: matches played, and the saves opposing keepers had to make against it."""
    against = history.groupby("opp")
    return pd.DataFrame({"matches": against["fixture"].nunique(), "saves": against["saves"].sum()})


def load_last_season(path: Path, totals: list[str]) -> pd.DataFrame:
    """Players' totals from last season, by FPL's permanent player code. Players who
    weren't in the league aren't listed. Written by update_last_season.py."""
    if not path.exists():
        return pd.DataFrame(columns=totals, dtype=float)
    return pd.read_csv(path).set_index("code")[totals].astype(float)


def load_keepers() -> pd.DataFrame:
    return load_last_season(KEEPERS_PATH, KEEPER_TOTALS)


def load_attackers() -> pd.DataFrame:
    return load_last_season(ATTACKERS_PATH, ATTACKER_TOTALS)


def recent_points(bootstrap: dict, n: int = 6) -> pd.DataFrame:
    """FPL points for every player in each of his last `n` gameweeks: one row per player id,
    one column per gameweek, NaN where a gameweek doesn't count for him.

    The gameweek being played counts for a player once his club has finished a match in it,
    and replaces his oldest one. So everyone is compared over `n` gameweeks, whether his
    club plays first or last.
    """
    checked = {ev["id"] for ev in bootstrap["events"] if ev["data_checked"]}
    gws = sorted(ev["id"] for ev in bootstrap["events"] if ev["finished"])[-n:]
    now = next((ev["id"] for ev in bootstrap["events"]
                if ev["is_current"] and not ev["finished"]), None)
    cols = {}
    for gw in gws + ([now] if now else []):
        # Kept apart from _live's hourly copy, which the projections read.
        live = (_live(gw, True) if gw in checked else
                _get(f"event/{gw}/live/", f"live_{gw}_now.json", ttl=LIVE_TTL_SECONDS))
        cols[gw] = {el["id"]: el["stats"]["total_points"] for el in live["elements"]}
    pts = pd.DataFrame(cols).fillna(0).astype(float)
    if now:
        fixtures = _get(f"fixtures/?event={now}", "fixtures_now.json", ttl=LIVE_TTL_SECONDS)
        done = {f[side] for f in fixtures if f["event"] == now and f["finished_provisional"]
                for side in ("team_h", "team_a")}
        counts = pts.index.isin([el["id"] for el in bootstrap["elements"] if el["team"] in done])
        pts.loc[~counts, now] = np.nan
        if len(gws) == n:
            pts.loc[counts, gws[0]] = np.nan
    return pts


def minutes_profile(history: pd.DataFrame, min_injury_run: int = 3) -> pd.DataFrame:
    """Per player, from his match-by-match minutes:

      involvement = games he played / games counted
      p60         = share of his appearances lasting 60+ minutes
      app_minutes = average minutes per appearance
      cs_minutes, cs_bonus       = minutes and bonus points in games with a clean sheet
      other_minutes, other_bonus = the same in games without one

    Games before his first appearance (signed later, injured at the start) and runs of
    `min_injury_run`+ missed games that he came back from (injuries) aren't counted. Single
    missed games are (rotation, unused substitute), and so is a run he hasn't come back
    from yet, since he may simply have lost his place.

    For outfielders, recent games count more in the first three (see MINUTES_HALF_LIFE).
    Keepers rarely rotate, so all their games count the same.
    """
    out = {}
    for pid, g in history.sort_values(["gw", "fixture"]).groupby("id"):
        mins = g["minutes"].tolist()
        while mins and mins[0] == 0:
            mins.pop(0)
        kept, run = [], []
        for m in mins:
            if m == 0:
                run.append(m)
                continue
            if len(run) < min_injury_run:
                kept += run              # short absence: counts against him
            run = []
            kept.append(m)
        kept += run                      # current absence: always counts
        if any(kept):
            m = np.array(kept, dtype=float)
            ago = np.arange(len(m))[::-1]
            w = np.ones(len(m)) if g["keeper"].iloc[0] else 0.5 ** (ago / MINUTES_HALF_LIFE)
            played = w[m > 0].sum()
            out[pid] = (played / w.sum(), w[m >= 60].sum() / played, (w * m).sum() / played, len(m))
    profile = pd.DataFrame.from_dict(
        out, orient="index", columns=["involvement", "p60", "app_minutes", "games_counted"])
    clean = history["clean_sheet"] > 0
    for name, games in (("cs", history[clean]), ("other", history[~clean])):
        totals = games.groupby("id")[["minutes", "bonus"]].sum().reindex(profile.index).fillna(0.0)
        profile[f"{name}_minutes"], profile[f"{name}_bonus"] = totals["minutes"], totals["bonus"]
    return profile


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
        "id", "code", "web_name", "team", "element_type", "now_cost", "total_points",
        "points_per_game", "form", "minutes", "status",
        "chance_of_playing_next_round", "selected_by_percent",
        "starts", "bonus", "expected_goals", "expected_goals_per_90",
        "expected_assists_per_90", "expected_goals_conceded", "saves",
        "defensive_contribution_per_90",
    ]].copy()
    for col in ("points_per_game", "form", "selected_by_percent", "expected_goals",
                "expected_goals_per_90", "expected_assists_per_90", "expected_goals_conceded",
                "saves", "defensive_contribution_per_90"):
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


def expected_full_sets(mu: pd.Series, size: int, max_count: int = 40) -> pd.Series:
    """E[floor(X / size)] for X ~ Poisson(mu): points FPL counts per full set, i.e. -1 per
    2 goals conceded and +1 per 3 saves.

    Not mu / size: a part-finished set is worth nothing (1 goal costs nothing, 5 saves
    score the same as 3), so the expected number of full sets is lower.
    """
    term = np.exp(-mu)                      # P(X = 0)
    total = pd.Series(0.0, index=mu.index)
    for k in range(1, max_count + 1):
        term = term * mu / k                # P(X = k)
        total = total + (k // size) * term
    return total


def fixture_terms(fixtures: pd.DataFrame, strengths: pd.DataFrame,
                  odds: pd.DataFrame | None, save_rate: pd.Series) -> pd.DataFrame:
    """The model inputs that depend on the fixture: one row per (team, fixture).

    Where bookmaker odds exist for a fixture they're used; otherwise the xG estimate:
      A       goals/assists multiplier: bookmaker expected goals / the team's xG per 90;
              else opponent's defensive weakness x home/away tweak
      lam     expected goals conceded: the opponent's bookmaker expected goals;
              else own xG conceded per 90 x opponent's attack ratio x reversed tweak
      p_cs    P(clean sheet): bookmaker probability; else exp(-lam) (Poisson)
      saves   saves an average keeper would make: lam x `save_rate` of the opponent (saves
              per expected goal against it)
    """
    if fixtures.empty:
        return pd.DataFrame(columns=["team", "n", "A", "lam", "p_cs", "saves"],
                            dtype=float)
    fx = fixture_odds(fixtures, odds)
    att_venue = fx["home"].map({True: HOME_ADJ, False: AWAY_ADJ})
    def_venue = fx["home"].map({True: AWAY_ADJ, False: HOME_ADJ})
    opp_attack = fx["opp"].map(strengths["attack"]).fillna(1.0)
    est_lam = fx["team"].map(strengths["xgc90"]).fillna(strengths["xgc90"].mean())         * opp_attack * def_venue
    lam = fx["goals_against"].fillna(est_lam)
    return pd.DataFrame({
        "team": fx["team"],
        "n": 1.0,
        "A": (fx["goals_for"] / fx["team"].map(strengths["xg90"])).fillna(
            fx["opp"].map(strengths["weakness"]).fillna(1.0) * att_venue),
        "lam": lam,
        "p_cs": fx["cs"].fillna(np.exp(-lam)),
        "saves": lam * fx["opp"].map(save_rate).fillna(save_rate.mean()),
    })


def project_points(players: pd.DataFrame, fixtures: pd.DataFrame, gws_played: int,
                   odds: pd.DataFrame | None = None,
                   profile: pd.DataFrame | None = None,
                   overrides: pd.DataFrame | None = None,
                   forced: pd.DataFrame | None = None,
                   last_season: pd.DataFrame | None = None,
                   attackers: pd.DataFrame | None = None) -> pd.DataFrame:
    """Projected total points over the fixture window, in column `xp`.

    Per fixture, summed over the window (double gameweeks count twice, blanks zero):

      GK  = appearance + P(60+) * [4 * P(CS) - E(floor(GC / 2))]
            + E(floor(saves / 3)) + bonus
      DEF = appearance + P(60+) * [4 * P(CS) - E(floor(GC / 2))]
            + (m/90) * A * (6 * xG/90 + 3 * xA/90) + DC + bonus
      MID = appearance + (m/90) * A * (5 * xG/90 + 3 * xA/90) + P(60+) * P(CS) * 1 + DC + bonus
      FWD = appearance + (m/90) * A * (4 * xG/90 + 3 * xA/90) + DC + bonus

    m          = expected minutes = P(plays) * average minutes per appearance
    P(plays)   = availability * involvement (share of his team's games he plays in)
    appearance = 2 * P(60+ mins) + 1 * P(plays, under 60)
    Involvement, P(60+) and minutes come from `profile` (see minutes_profile). Without it
    they're estimated from season totals: starts / gws_played, and a starter whose
    typical start lasts 60+ minutes counts as reaching 60.
    A          = opponent's xG conceded per 90 / league average, x1.05 home, x0.95 away
    E(GC)      = own xG conceded per 90 x opponent's attack ratio (x0.95 home, x1.05 away)
    P(CS)      = exp(-E(GC))
    conceded   = GK and DEF lose 1 per 2 goals let in while on the pitch, however long they
                 play: P(plays) x E[floor(G / 2)], G Poisson with mean
                 E(GC) x (minutes per appearance / 90)
    DC         = 2 * P(plays) * P(defensive actions in a match >= threshold), Poisson
    saves      = Poisson; if he plays, its mean is
                 E(GC) x league saves per expected goal x opponent x keeper x (minutes / 90)
                 opponent = saves it has forced / saves its xG should have forced
                 keeper   = saves he has made / saves an average keeper would have made from
                            the xG he has faced, this season and last
                 Only full sets of 3 score.
    bonus      = bonus points per 90 x (m/90). For keepers the rate depends on the clean
                 sheet, since that's when they get bonus:
                 P(CS) x rate in clean sheets + (1 - P(CS)) x rate in other games
    Per-90 rates (xG, xA, defensive contributions, bonus) are shrunk toward the position
    average by PRIOR_MINUTES, so tiny samples don't dominate. For MID and FWD, xG,
    xA and bonus also count last season at LAST_SEASON_WEIGHT. Keepers' records and `forced`
    have their own, stronger settings (KEEPER_SAVES_PRIOR and so on).
    Where `odds` has bookmaker figures for a fixture, they replace A, E(GC) and P(CS) for
    that fixture (see fixture_terms).
    availability = chance_of_playing_next_round (0 if injured/suspended/gone).
    overrides  = manual expectations (columns id, start, minutes) that replace the minutes
                 model for those players: P(plays) = start, minutes per appearance =
                 minutes, and he reaches 60 if minutes >= 60. Pass one gameweek's rows.
    forced     = saves each team has forced (see saves_forced); without it all are average.
    last_season = keepers' totals from last season (see load_keepers), optional.
    attackers  = midfielders' and forwards' (see load_attackers), optional.
    """
    df = players.copy()
    gws = max(gws_played, 1)
    pos = df["position"]
    keeper = pos == "GKP"

    chance = df["chance_of_playing_next_round"]
    available = df["status"].isin(["a", "d"])
    df["availability"] = (chance.fillna(100) / 100.0).where(available, 0.0)

    # --- Minutes ---------------------------------------------------------------------
    if profile is not None and not profile.empty:
        prof = profile.reindex(df["id"])
        df["involvement"] = prof["involvement"].fillna(0.0).to_numpy()
        df["share_60"] = prof["p60"].fillna(0.0).to_numpy()
        df["app_minutes"] = prof["app_minutes"].fillna(0.0).to_numpy()
    else:   # season totals only
        starts = df["starts"]
        start_minutes = (df["minutes"] / starts.where(starts > 0)).clip(upper=90).fillna(0.0)
        df["involvement"] = (starts / gws).clip(upper=1.0)
        df["share_60"] = (start_minutes >= 60).astype(float)
        df["app_minutes"] = start_minutes
    if overrides is not None and not overrides.empty:
        o = overrides.set_index("id")
        rows = df["id"].isin(o.index)
        ids = df.loc[rows, "id"]
        df.loc[rows, "availability"] = 1.0
        df.loc[rows, "involvement"] = ids.map(o["start"]).to_numpy()
        df.loc[rows, "app_minutes"] = ids.map(o["minutes"]).to_numpy()
        df.loc[rows, "share_60"] = (ids.map(o["minutes"]) >= 60).astype(float).to_numpy()
    p_play = df["availability"] * df["involvement"]
    df["exp_minutes"] = p_play * df["app_minutes"]
    m90 = df["exp_minutes"] / 90
    p60 = p_play * df["share_60"]
    appearance = 2 * p60 + 1 * (p_play - p60)

    # --- Per-90 rates, shrunk toward the position average ----------------------------
    mins = df["minutes"]
    df["bonus_per_90"] = (df["bonus"] / mins.where(mins > 0) * 90).fillna(0.0)
    if attackers is None:
        attackers = pd.DataFrame(columns=ATTACKER_TOTALS, dtype=float)
    before = (attackers.reindex(df["code"]).fillna(0.0).set_axis(df.index)
              .where(pos.isin(["MID", "FWD"]), 0.0) * LAST_SEASON_WEIGHT)
    for col, total in (("expected_goals_per_90", "xg"), ("expected_assists_per_90", "xa"),
                       ("defensive_contribution_per_90", None), ("bonus_per_90", "bonus")):
        prior = (df[col] * mins).groupby(pos).sum() / mins.groupby(pos).sum()
        extra, extra_mins = (before[total] * 90, before["minutes"]) if total else (0.0, 0.0)
        df[col] = ((df[col] * mins + extra + pos.map(prior) * PRIOR_MINUTES)
                   / (mins + extra_mins + PRIOR_MINUTES))

    # --- Keepers ---------------------------------------------------------------------
    gk = df[keeper]
    if last_season is None:
        last_season = pd.DataFrame(columns=KEEPER_TOTALS, dtype=float)
    last = last_season.reindex(gk["code"]).fillna(0.0).set_axis(gk.index)
    # Saves: how he compares with an average keeper facing the same xG...
    per_goal = gk["saves"].sum() / gk["expected_goals_conceded"].sum()
    per_90 = gk["saves"].sum() / gk["minutes"].sum() * 90
    prior = per_90 * KEEPER_SAVES_PRIOR / 90
    faced = gk["expected_goals_conceded"] + last["xgc"]
    skill = (gk["saves"] + last["saves"] + prior) / (per_goal * faced + prior)
    # ...and how many each opponent forces, compared with what its xG should.
    strengths = team_strengths(df)
    save_rate = pd.Series(per_goal, index=strengths.index)
    if forced is not None and not forced.empty:
        f = forced.reindex(strengths.index).fillna(0.0)
        prior = per_90 * SAVES_FORCED_PRIOR
        save_rate *= (f["saves"] + prior) / (per_goal * strengths["xg90"] * f["matches"] + prior)

    # Bonus with and without a clean sheet. FPL doesn't split last season's, so it's all
    # counted as clean-sheet bonus, which nearly all of it is.
    df["bonus_cs_per_90"] = df["bonus_per_90"]
    if profile is not None and not profile.empty:
        prof = prof.fillna(0.0).set_axis(df.index)[keeper]
        for col, played, points in (
                ("bonus_cs_per_90", prof["cs_minutes"] + last["clean_sheets"] * 90,
                 prof["cs_bonus"] + last["bonus"]),
                ("bonus_per_90", prof["other_minutes"], prof["other_bonus"])):
            if played.sum() > 0:
                average = points.sum() / played.sum()     # bonus points per minute
                df.loc[keeper, col] = ((points + average * KEEPER_BONUS_PRIOR)
                                       / (played + KEEPER_BONUS_PRIOR) * 90)

    # --- Per-match terms that don't depend on the opponent ---------------------------
    threshold = pos.map(DC_THRESHOLD)
    dc_mu = df["defensive_contribution_per_90"] * df["app_minutes"] / 90
    dc = pd.Series(0.0, index=df.index)
    for k in set(DC_THRESHOLD.values()):
        rows = threshold == k
        dc[rows] = DC_PTS * p_play[rows] * poisson_at_least(dc_mu[rows], k)
    attack90 = pos.map(GOAL_PTS) * df["expected_goals_per_90"] \
        + ASSIST_PTS * df["expected_assists_per_90"]
    attack90 = attack90.where(~keeper, 0.0)   # the GK formula has no attacking term

    # --- Opponent-dependent terms, summed over each team's fixtures ------------------
    matches = fixture_terms(fixtures, strengths, odds, save_rate)
    fx = matches.groupby("team").sum()
    team = lambda col: df["team"].map(fx[col]).fillna(0.0)
    df["n_fixtures"] = team("n").astype(int)
    df["attack_factor"] = team("A")      # sum of A
    df["exp_conceded"] = team("lam")     # sum of E(GC)
    df["cs_chance"] = team("p_cs")       # sum of P(CS)

    # Per-match details for display (summed over fixtures when there are several). GKs
    # have no attacking term in the formula, so their xG and xA are 0.
    outfield = ~keeper
    df["exp_xg"] = (m90 * df["expected_goals_per_90"] * df["attack_factor"]).where(outfield, 0.0)
    df["exp_xa"] = (m90 * df["expected_assists_per_90"] * df["attack_factor"]).where(outfield, 0.0)
    df["dc_chance"] = (dc / DC_PTS).where(threshold.notna())   # P(plays and hits threshold)
    # Inputs to rebuild a single match's xP elsewhere (the website recomputes it when the
    # user overrides minutes, xG, xA, clean-sheet or DefCon chances): per-90 rates already
    # scaled for the opponent (s90 is saves, not points), and the minutes model.
    df["p_play"], df["p60"] = p_play, p60
    df["g90"] = (df["expected_goals_per_90"] * df["attack_factor"]).where(outfield, 0.0)
    df["a90"] = (df["expected_assists_per_90"] * df["attack_factor"]).where(outfield, 0.0)
    df["s90"] = (team("saves") * skill).fillna(0.0)
    df["dc_threshold"] = threshold

    # Goals conceded count against him for as long as he's on the pitch, with no 60-minute
    # rule. Worked out match by match: only full sets of 2 cost a point.
    backs = df.loc[pos.isin(["GKP", "DEF"]), ["id", "team", "app_minutes"]].merge(matches, on="team")
    lost = expected_full_sets(backs["lam"] * backs["app_minutes"] / 90, 2)
    conceded = p_play * df["id"].map(lost.groupby(backs["id"]).sum()).fillna(0.0)
    defence = p60 * pos.map(CS_PTS) * df["cs_chance"] - conceded
    # Save points are worked out match by match: they don't scale with the number of saves.
    each = gk[["id", "team"]].assign(share=skill * df["app_minutes"] / 90).merge(matches, on="team")
    save_pts = expected_full_sets(each["share"] * each["saves"], 3)
    saves = p_play * df["id"].map(save_pts.groupby(each["id"]).sum()).fillna(0.0)
    bonus = m90 * (df["n_fixtures"] * df["bonus_per_90"]
                   + df["cs_chance"] * (df["bonus_cs_per_90"] - df["bonus_per_90"]))

    df["xp"] = (df["n_fixtures"] * (appearance + dc)
                + m90 * attack90 * df["attack_factor"]
                + defence + saves + bonus).round(2)
    return df


def load_overrides(players: pd.DataFrame, path: Path = OVERRIDES_PATH) -> pd.DataFrame:
    """Manual minutes expectations: one row per player and gameweek.

    CSV columns: player (FPL web name, for readability), id (FPL element id), gw,
    start (chance he plays, 0-1, or a percentage) and minutes (expected minutes if he plays).
    """
    cols = ["id", "gw", "start", "minutes"]
    if not path.exists():
        return pd.DataFrame(columns=cols)
    df = pd.read_csv(path)
    unknown = set(df["id"]) - set(players["id"])
    if unknown:
        raise ValueError(f"{path.name}: unknown player ids {sorted(unknown)}")
    df["start"] = df["start"].where(df["start"] <= 1, df["start"] / 100)
    if not df["start"].between(0, 1).all() or not df["minutes"].between(0, 90).all():
        raise ValueError(f"{path.name}: start must be 0-1 (or 0-100%) and minutes 0-90")
    return df[cols]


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
    fx = fetch_fixtures()
    history = fetch_match_history(b, fx)
    players = project_points(load_players(b), fixture_table(fx, gw, 5), finished_gameweeks(b),
                             load_odds(b), minutes_profile(history),
                             forced=saves_forced(history), last_season=load_keepers(),
                             attackers=load_attackers())
    print(f"Loaded {len(players)} players; next gameweek GW{gw}\n")
    print(players.sort_values("xp", ascending=False)
          [["web_name", "team_name", "position", "price", "form", "points_per_game", "xp"]]
          .head(20).to_string(index=False))
