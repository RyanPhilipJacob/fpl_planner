"""Planner logic shared by the CLI (main.py) and the web app (app.py).

Everything here returns data (DataFrames and dataclasses) and never prints, so any
front end can display the results its own way.
"""
from __future__ import annotations

from dataclasses import dataclass

import pandas as pd

import fpl_data
import fpl_entry
from optimizer import MAX_PER_CLUB, SQUAD_COUNTS, TransferPlan, pick_squad, suggest_transfers

POS_ORDER = {"GKP": 0, "DEF": 1, "MID": 2, "FWD": 3}


@dataclass
class PlayerData:
    players: pd.DataFrame      # every player with xP over the window
    fx_str: dict[int, str]     # team id -> fixtures in the window, e.g. "CHE(H) bou(a)"
    gw: int                    # first gameweek of the window
    horizon: int               # gameweeks in the window
    odds_fixtures: tuple[int, int] = (0, 0)   # (matches with bookmaker odds, matches in window)
    fixtures: pd.DataFrame | None = None      # team, gw, opp_name, home, difficulty
    gw_xp: pd.DataFrame | None = None         # player id x gameweek -> xP in that gameweek
    detail: pd.DataFrame | None = None        # per player and match: id, gw, slot, xmin, xg, xa, cs, dc, plus xP inputs


@dataclass
class TransferResult:
    entry: fpl_entry.Entry
    free_transfers: int        # used for planning (computed or overridden)
    ft_overridden: bool
    roll: TransferPlan         # the no-transfer plan
    ranked: list[TransferPlan] # every plan, best net points first
    current: pd.DataFrame      # current squad with its best lineup and selling prices

    @property
    def best(self) -> TransferPlan:
        return self.ranked[0]

    @property
    def next_free_transfers(self) -> int:
        used = self.best.n_transfers
        return min(fpl_entry.MAX_FREE_TRANSFERS, max(0, self.free_transfers - used) + 1)


def load_player_data(horizon: int = 5, refresh: bool = False) -> PlayerData:
    """Fetch players and fixtures, and project points over the next `horizon` gameweeks."""
    bootstrap = fpl_data.fetch_bootstrap(refresh)
    gw = fpl_data.next_gameweek(bootstrap)
    all_fixtures = fpl_data.fetch_fixtures(refresh)
    fixtures = fpl_data.fixture_table(all_fixtures, gw, horizon)
    odds = fpl_data.load_odds(bootstrap)
    history = fpl_data.fetch_match_history(bootstrap, all_fixtures, refresh)
    profile = fpl_data.minutes_profile(history)
    extra = {"forced": fpl_data.saves_forced(history), "last_season": fpl_data.load_keepers(),
             "attackers": fpl_data.load_attackers()}
    base, played = fpl_data.load_players(bootstrap), fpl_data.finished_gameweeks(bootstrap)
    overrides = fpl_data.load_overrides(base)
    players = fpl_data.project_points(base, fixtures, played, odds, profile, **extra)
    # The projection is a sum over fixtures, so projecting one match at a time splits the
    # total exactly. `slot` numbers a team's matches within a gameweek (0, and 1 in a
    # double gameweek). Manual minutes overrides apply per gameweek, so the total is the
    # sum of the matches.
    fixtures = fixtures.sort_values("gw", kind="stable")
    fixtures = fixtures.assign(slot=fixtures.groupby(["team", "gw"]).cumcount())
    ids = players["id"].to_numpy()
    gw_xp = pd.DataFrame(0.0, index=ids, columns=range(gw, gw + horizon))
    details = []
    for (g, slot), fx in fixtures.groupby(["gw", "slot"]):
        p = fpl_data.project_points(base, fx, played, odds, profile,
                                    overrides[overrides["gw"] == g], **extra)
        gw_xp[g] += p["xp"].to_numpy()
        playing = p["n_fixtures"] > 0          # only players whose team plays in this slot
        details.append(pd.DataFrame({
            "id": p.loc[playing, "id"], "gw": g, "slot": slot,
            "xmin": p.loc[playing, "exp_minutes"], "xg": p.loc[playing, "exp_xg"],
            "xa": p.loc[playing, "exp_xa"], "cs": p.loc[playing, "cs_chance"],
            "dc": p.loc[playing, "dc_chance"],
            # Inputs the website needs to recompute xP when the user overrides a value.
            "pp": p.loc[playing, "p_play"], "p60": p.loc[playing, "p60"],
            "am": p.loc[playing, "app_minutes"], "g90": p.loc[playing, "g90"],
            "a90": p.loc[playing, "a90"], "b90": p.loc[playing, "bonus_per_90"],
            "bcs90": p.loc[playing, "bonus_cs_per_90"],
            "s90": p.loc[playing, "s90"], "dc90": p.loc[playing, "defensive_contribution_per_90"],
            "thr": p.loc[playing, "dc_threshold"], "lam": p.loc[playing, "exp_conceded"],
            "xp": p.loc[playing, "xp"]}))
    players["xp"] = gw_xp.sum(axis=1).round(2).to_numpy()
    detail = (pd.concat(details, ignore_index=True) if details
              else pd.DataFrame(columns=["id", "gw", "slot", "xmin", "xg", "xa", "cs", "dc"]))
    names = {t["id"]: t["short_name"] for t in bootstrap["teams"]}
    return PlayerData(players, fpl_data.fixture_strings(bootstrap, fixtures), gw, horizon,
                      fpl_data.odds_coverage(fixtures, odds),
                      fixtures.assign(opp_name=fixtures["opp"].map(names)),
                      gw_xp, detail)


def now_costs(players: pd.DataFrame) -> dict[int, int]:
    return dict(zip(players["id"], players["now_cost"]))


def load_entry(team_id: int, now_cost: dict[int, int], refresh: bool = False) -> fpl_entry.Entry:
    return fpl_entry.load_entry(team_id, now_cost, refresh)


def sort_squad(squad: pd.DataFrame) -> pd.DataFrame:
    """Starters first, then by position (GK, DEF, MID, FWD), then by xP."""
    return squad.assign(pos_order=squad["position"].map(POS_ORDER)).sort_values(
        ["starter", "pos_order", "xp"], ascending=[False, True, False])


def check_rules(squad: pd.DataFrame):
    """Sanity-check the rules the optimizer was asked to enforce."""
    assert len(squad) == 15
    assert squad["position"].value_counts().to_dict() == SQUAD_COUNTS
    assert squad["team"].value_counts().max() <= MAX_PER_CLUB
    assert squad["starter"].sum() == 11 and squad["captain"].sum() == 1


def pair_moves(out: pd.DataFrame, into: pd.DataFrame) -> list[tuple]:
    """Pair each sold player with a bought player in the same position, for display."""
    pairs = []
    for pos in POS_ORDER:
        o = out[out["position"] == pos].sort_values("xp").itertuples()
        i = into[into["position"] == pos].sort_values("xp").itertuples()
        pairs += list(zip(o, i))
    return pairs


def lineup_points(squad: pd.DataFrame) -> tuple[float, float]:
    """(XI points including the captain's double, bench points)."""
    xi = squad[squad["starter"]]
    return (xi["xp"].sum() + squad.loc[squad["captain"], "xp"].sum(),
            squad.loc[~squad["starter"], "xp"].sum())


def formation(squad: pd.DataFrame) -> str:
    xi = squad[squad["starter"]]
    return "-".join(str((xi["position"] == p).sum()) for p in ("DEF", "MID", "FWD"))


def build_squad(data: PlayerData, budget: float = 100.0, bench_weight: float = 0.1) -> pd.DataFrame:
    """Best 15-man squad from scratch, with starting XI and captain flagged."""
    squad = pick_squad(data.players, budget=budget, bench_weight=bench_weight)
    check_rules(squad)
    assert squad["price"].sum() <= budget + 1e-9
    return squad


def plan_transfers(data: PlayerData, entry: fpl_entry.Entry, free_transfers: int | None = None,
                   max_transfers: int = 2, alternatives: int = 3,
                   bench_weight: float = 0.1) -> TransferResult:
    """Score the best 0..max_transfers transfer plans for a manager's squad."""
    ft = free_transfers if free_transfers is not None else entry.free_transfers
    plans = suggest_transfers(data.players, entry.squad, entry.selling_price, entry.bank, ft,
                              max_transfers=max_transfers, alternatives=alternatives,
                              bench_weight=bench_weight)
    for p in plans:
        check_rules(p.squad)
        assert p.bank_after >= 0

    roll = plans[0]
    current = data.players[data.players["id"].isin(entry.squad)].copy()
    current["sell"] = current["id"].map(entry.selling_price) / 10
    current = current.merge(roll.squad[["id", "starter", "captain"]], on="id")
    ranked = sorted(plans, key=lambda p: p.net, reverse=True)
    return TransferResult(entry, ft, free_transfers is not None, roll, ranked, current)


def describe_moves(plan: TransferPlan, free_transfers: int) -> str:
    if plan.n_transfers == 0:
        return f"Roll - no transfers (keep {free_transfers} FT{'s' if free_transfers != 1 else ''})"
    return ", ".join(f"{o.web_name} -> {i.web_name}" for o, i in pair_moves(plan.out, plan.into))


# ---- Display tables -------------------------------------------------------------------

def squad_table(squad: pd.DataFrame, fx_str: dict[int, str], horizon: int,
                price_col: str = "price") -> pd.DataFrame:
    """One row per player, starters first, ready to show. xP is averaged per gameweek."""
    s = sort_squad(squad)
    return pd.DataFrame({
        "Role": ["Starter" if x else "Bench" for x in s["starter"]],
        "Pos": s["position"],
        "Player": [n + (" (C)" if c else "") for n, c in zip(s["web_name"], s["captain"])],
        "Club": s["team_name"],
        "Price (£m)": s[price_col],
        "Form": s["form"],
        "PPG": s["points_per_game"],
        "xP/GW": s["xp"] / horizon,
        "Fixtures": s["team"].map(fx_str).fillna("-"),
    }).reset_index(drop=True)


def players_table(data: PlayerData) -> pd.DataFrame:
    """Every player with his projection over the window, best total xP first."""
    p = data.players.assign(pos_order=data.players["position"].map(POS_ORDER)).sort_values(
        ["xp", "pos_order"], ascending=[False, True])
    return pd.DataFrame({
        "Player": p["web_name"],
        "Team": p["team_name"],
        "Pos": p["position"],
        "Price (£m)": p["price"],
        "Form": p["form"],
        "PPG": p["points_per_game"],
        "Total xP": p["xp"],
        "xP/GW": p["xp"] / data.horizon,
        "Fixtures": p["team"].map(data.fx_str).fillna("-"),
    }).reset_index(drop=True)


def options_table(result: TransferResult) -> pd.DataFrame:
    """Every plan considered, ranked by net points gained versus rolling."""
    roll = result.roll
    return pd.DataFrame([{
        "Rank": rank,
        "Moves": describe_moves(p, result.free_transfers),
        "Transfers": p.n_transfers,
        "Gain": p.points - roll.points,
        "Hit": -p.hit,
        "Net": p.net - roll.net,
        "Bank after (£m)": p.bank_after / 10,
    } for rank, p in enumerate(result.ranked, 1)])


def recommendation_table(result: TransferResult, fx_str: dict[int, str],
                         horizon: int) -> pd.DataFrame:
    """The recommended plan's moves, one row per OUT/IN pair. Empty if rolling is best."""
    best, sell = result.best, result.entry.selling_price
    return pd.DataFrame([{
        "Pos": o.position,
        "Out": o.web_name,
        "Out club": o.team_name,
        "Sell (£m)": sell[o.id] / 10,
        "Out xP/GW": o.xp / horizon,
        "In": i.web_name,
        "In club": i.team_name,
        "Buy (£m)": i.now_cost / 10,
        "In xP/GW": i.xp / horizon,
        "In fixtures": fx_str.get(i.team, "-"),
    } for o, i in pair_moves(best.out, best.into)],
        columns=["Pos", "Out", "Out club", "Sell (£m)", "Out xP/GW", "In", "In club",
                 "Buy (£m)", "In xP/GW", "In fixtures"])
