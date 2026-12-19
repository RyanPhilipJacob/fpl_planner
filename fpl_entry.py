"""Load a manager's current FPL squad, bank, free transfers and selling prices by team ID.

Uses only public endpoints (no login):
  entry/{id}/                     -> current gameweek, started event
  entry/{id}/event/{gw}/picks/    -> the 15 players and bank after that gameweek
  entry/{id}/history/             -> transfers made / hits taken each week, chips played
  entry/{id}/transfers/           -> purchase prices (for selling-price calculation)
  element-summary/{player}/       -> price history (purchase price of initial-squad players)
"""
from __future__ import annotations

from dataclasses import dataclass, field

from fpl_data import _get

MAX_FREE_TRANSFERS = 5   # game_settings.max_extra_free_transfers (4) + 1
HIT_COST = 4


@dataclass
class Entry:
    team_id: int
    current_gw: int                    # last gameweek whose deadline has passed
    bank: int                          # tenths of £m
    free_transfers: int
    squad: list[int]                   # 15 element ids
    purchase_price: dict[int, int]     # tenths of £m
    selling_price: dict[int, int]      # tenths of £m
    warnings: list[str] = field(default_factory=list)


def selling_price(purchase: int, now: int) -> int:
    """FPL keeps half of any rise (rounded down to £0.1m); falls are taken in full."""
    return now if now <= purchase else purchase + (now - purchase) // 2


def compute_free_transfers(history: dict, started_event: int, current_gw: int) -> tuple[int, list[str]]:
    """Replay the season to find free transfers available for the next deadline.

    Rules: 1 FT per week, unused ones roll over (max 5). Transfers beyond your FTs cost
    4 points each. A Wildcard or Free Hit keeps your saved FTs but doesn't add the
    weekly +1. The replay is checked against the hits FPL actually charged.
    """
    chips = {c["event"]: c["name"] for c in history["chips"]}
    weeks = {h["event"]: h for h in history["current"]}
    ft, warnings = 0, []
    for gw in range(started_event, current_gw + 1):
        h = weeks.get(gw)
        if gw == started_event:          # building the initial squad is unlimited/free
            ft = 1
            continue
        if chips.get(gw) in ("wildcard", "freehit"):
            continue                     # FTs kept, no +1
        made = h["event_transfers"] if h else 0
        expected_cost = HIT_COST * max(0, made - ft)
        if h and h["event_transfers_cost"] != expected_cost:
            warnings.append(f"GW{gw}: replay expected a {expected_cost}-pt hit, FPL charged "
                            f"{h['event_transfers_cost']} - free-transfer count may be off "
                            f"(override with --free-transfers)")
        ft = min(MAX_FREE_TRANSFERS, max(0, ft - made) + 1)
    return ft, warnings


def load_entry(team_id: int, now_cost: dict[int, int], refresh: bool = False) -> Entry:
    """now_cost: current price of every player id (from bootstrap), in tenths of £m."""
    info = _get(f"entry/{team_id}/", f"entry_{team_id}.json", refresh)
    gw = info["current_event"]
    if gw is None:
        raise RuntimeError(f"Team {team_id} hasn't played a gameweek yet")
    started = info["started_event"]

    history = _get(f"entry/{team_id}/history/", f"entry_{team_id}_history.json", refresh)
    chips = {c["event"]: c["name"] for c in history["chips"]}

    # A Free Hit squad reverts afterwards, so read the squad from the week before.
    squad_gw = gw - 1 if chips.get(gw) == "freehit" and gw > started else gw
    picks = _get(f"entry/{team_id}/event/{squad_gw}/picks/",
                 f"entry_{team_id}_picks_{squad_gw}.json", refresh)
    squad = [p["element"] for p in picks["picks"]]
    bank = picks["entry_history"]["bank"]

    ft, warnings = compute_free_transfers(history, started, gw)

    # Purchase price = cost at the most recent transfer in (ignoring Free Hit weeks),
    # else the player's price in the gameweek the team started (initial squad).
    transfers = _get(f"entry/{team_id}/transfers/", f"entry_{team_id}_transfers.json", refresh)
    bought: dict[int, int] = {}
    for t in sorted(transfers, key=lambda t: t["time"]):
        if chips.get(t["event"]) != "freehit":
            bought[t["element_in"]] = t["element_in_cost"]

    purchase, selling = {}, {}
    for pid in squad:
        if pid in bought:
            purchase[pid] = bought[pid]
        else:
            summary = _get(f"element-summary/{pid}/", f"element_{pid}.json", refresh)
            rows = [r for r in summary["history"] if r["round"] >= started]
            if rows:
                purchase[pid] = min(rows, key=lambda r: r["round"])["value"]
            else:
                purchase[pid] = now_cost[pid]
                warnings.append(f"No price history for player {pid}; using current price")
        selling[pid] = selling_price(purchase[pid], now_cost[pid])

    return Entry(team_id, gw, bank, ft, squad, purchase, selling, warnings)


def load_squad(team_id: int, refresh: bool = False) -> tuple[str, int, list[int]]:
    """(team name, gameweek, 15 player ids) of a manager's latest squad. Cheaper than
    load_entry: no prices or transfer history beyond what's needed for a Free Hit."""
    info = _get(f"entry/{team_id}/", f"entry_{team_id}.json", refresh)
    gw = info["current_event"]
    if gw is None:
        raise RuntimeError(f"Team {team_id} hasn't played a gameweek yet")
    history = _get(f"entry/{team_id}/history/", f"entry_{team_id}_history.json", refresh)
    chips = {c["event"]: c["name"] for c in history["chips"]}
    # A Free Hit squad reverts afterwards, so read the squad from the week before.
    squad_gw = gw - 1 if chips.get(gw) == "freehit" and gw > info["started_event"] else gw
    picks = _get(f"entry/{team_id}/event/{squad_gw}/picks/",
                 f"entry_{team_id}_picks_{squad_gw}.json", refresh)
    return info["name"], gw, [p["element"] for p in picks["picks"]]
