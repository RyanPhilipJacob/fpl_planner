"""Integer-programming squad and transfer optimizer for FPL."""
from __future__ import annotations

from dataclasses import dataclass

import pandas as pd
import pulp

SQUAD_COUNTS = {"GKP": 2, "DEF": 5, "MID": 5, "FWD": 3}
# Valid starting XI: exactly 1 GK, and these min/max outfield counts.
XI_LIMITS = {"GKP": (1, 1), "DEF": (3, 5), "MID": (2, 5), "FWD": (1, 3)}
MAX_PER_CLUB = 3


def _build_model(df: pd.DataFrame, bench_weight: float, score_col: str):
    """Squad/XI/captain model with all FPL lineup rules except the budget.

    Objective = XI points + captain's points again (double) + bench_weight * bench points.
    Valuing the XI separately stops the solver wasting money on an expensive bench.
    """
    idx = list(df.index)
    score = df[score_col].to_dict()

    prob = pulp.LpProblem("fpl", pulp.LpMaximize)
    squad = pulp.LpVariable.dicts("squad", idx, cat="Binary")
    start = pulp.LpVariable.dicts("start", idx, cat="Binary")
    capt = pulp.LpVariable.dicts("capt", idx, cat="Binary")

    points = pulp.lpSum(
        score[i] * (start[i] + capt[i] + bench_weight * (squad[i] - start[i])) for i in idx
    )
    prob += points

    for pos, n in SQUAD_COUNTS.items():
        members = df.index[df["position"] == pos]
        prob += pulp.lpSum(squad[i] for i in members) == n
        lo, hi = XI_LIMITS[pos]
        prob += pulp.lpSum(start[i] for i in members) >= lo
        prob += pulp.lpSum(start[i] for i in members) <= hi

    for team in df["team"].unique():
        prob += pulp.lpSum(squad[i] for i in df.index[df["team"] == team]) <= MAX_PER_CLUB

    prob += pulp.lpSum(start[i] for i in idx) == 11
    prob += pulp.lpSum(capt[i] for i in idx) == 1
    for i in idx:
        prob += start[i] <= squad[i]
        prob += capt[i] <= start[i]
    return prob, squad, start, capt, points


def _solve(prob) -> bool:
    status = prob.solve(pulp.PULP_CBC_CMD(msg=False))
    return pulp.LpStatus[status] == "Optimal"


def _extract(df, squad, start, capt) -> pd.DataFrame:
    chosen = df[[squad[i].value() > 0.5 for i in df.index]].copy()
    chosen["starter"] = [start[i].value() > 0.5 for i in chosen.index]
    chosen["captain"] = [capt[i].value() > 0.5 for i in chosen.index]
    return chosen


def pick_squad(players: pd.DataFrame, budget: float = 100.0, bench_weight: float = 0.1,
               score_col: str = "xp") -> pd.DataFrame:
    """Choose the 15-man squad, starting XI and captain that maximise projected points."""
    df = players.reset_index(drop=True)
    prob, squad, start, capt, _ = _build_model(df, bench_weight, score_col)
    # Budget, in tenths of £m to avoid float issues.
    prob += pulp.lpSum(df.at[i, "now_cost"] * squad[i] for i in df.index) <= round(budget * 10)
    if not _solve(prob):
        raise RuntimeError(f"Solver failed: {pulp.LpStatus[prob.status]}")
    return _extract(df, squad, start, capt)


@dataclass
class TransferPlan:
    n_transfers: int
    out: pd.DataFrame          # players sold
    into: pd.DataFrame         # players bought
    squad: pd.DataFrame        # resulting 15 with starter/captain flags
    points: float              # projected lineup points (XI + captain + weighted bench)
    hit: int                   # points deducted for extra transfers
    bank_after: int            # tenths of £m

    @property
    def net(self) -> float:
        return self.points - self.hit


def suggest_transfers(players: pd.DataFrame, owned: list[int], selling_price: dict[int, int],
                      bank: int, free_transfers: int, max_transfers: int = 2,
                      hit_cost: int = 4, alternatives: int = 3, bench_weight: float = 0.1,
                      score_col: str = "xp") -> list[TransferPlan]:
    """Best plans making exactly 0, 1, ... max_transfers transfers.

    Owned players are valued at their selling price; everyone else at the current price,
    so the budget is simply: cost of new squad <= bank + selling value of current squad.
    For each transfer count > 0, returns up to `alternatives` plans, each bringing in a
    different set of players. Plans are scored net of the hit for transfers beyond FTs.
    """
    df = players.reset_index(drop=True)
    owned_set = set(owned)
    missing = owned_set - set(df["id"])
    if missing:
        raise ValueError(f"Owned players not in player pool: {sorted(missing)}")
    df["is_owned"] = df["id"].isin(owned_set)
    df["buy_cost"] = [selling_price[pid] if own else cost
                      for pid, own, cost in zip(df["id"], df["is_owned"], df["now_cost"])]
    funds = bank + sum(selling_price[pid] for pid in owned)
    owned_idx = list(df.index[df["is_owned"]])

    plans = []
    for n in range(max_transfers + 1):
        prob, squad, start, capt, points = _build_model(df, bench_weight, score_col)
        prob += pulp.lpSum(df.at[i, "buy_cost"] * squad[i] for i in df.index) <= funds
        prob += pulp.lpSum(squad[i] for i in owned_idx) == 15 - n
        hit = hit_cost * max(0, n - free_transfers)

        for _ in range(1 if n == 0 else alternatives):
            if not _solve(prob):
                break
            new = _extract(df, squad, start, capt)
            into = new[~new["is_owned"]]
            plans.append(TransferPlan(
                n_transfers=n,
                out=df[df["is_owned"] & ~df["id"].isin(new["id"])],
                into=into,
                squad=new,
                points=pulp.value(points),
                hit=hit,
                bank_after=funds - int(new["buy_cost"].sum()),
            ))
            # Exclude this exact set of incoming players to get a genuinely different option.
            prob += pulp.lpSum(squad[i] for i in into.index) <= len(into) - 1
    return plans
