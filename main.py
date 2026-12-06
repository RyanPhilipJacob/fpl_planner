"""FPL transfer planner: pull live data, project points, pick squads and transfers.

Usage:
    python main.py                          # transfers for the team in config.json
    python main.py --team 123456            # transfers for another team ID
    python main.py --fresh                  # best £100m squad from scratch instead
    python main.py --free-transfers 1 --max-transfers 3 --refresh
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import pandas as pd

import fpl_data
import fpl_entry
from optimizer import MAX_PER_CLUB, SQUAD_COUNTS, pick_squad, suggest_transfers

POS_ORDER = {"GKP": 0, "DEF": 1, "MID": 2, "FWD": 3}
CONFIG_PATH = Path(__file__).parent / "config.json"


def default_team_id() -> int | None:
    """Team ID saved in config.json, so plain `python main.py` plans your transfers."""
    if CONFIG_PATH.exists():
        return json.loads(CONFIG_PATH.read_text(encoding="utf-8")).get("team_id")
    return None


def m(tenths: int | float) -> str:
    return f"£{tenths / 10:.1f}m"


def sort_squad(squad: pd.DataFrame) -> pd.DataFrame:
    return squad.assign(pos_order=squad["position"].map(POS_ORDER)).sort_values(
        ["starter", "pos_order", "xp"], ascending=[False, True, False])


def show_table(rows: pd.DataFrame, title: str, fx_str: dict[int, str], price_col: str = "price"):
    print(title)
    print(f"  {'Pos':<4} {'Player':<18} {'Club':<5} {'Price':>6} {'Form':>5} {'PPG':>5} {'xP':>6}  Fixtures")
    for r in rows.itertuples():
        name = r.web_name + (" (C)" if getattr(r, "captain", False) else "")
        print(f"  {r.position:<4} {name:<18} {r.team_name:<5} £{getattr(r, price_col):>4.1f}m {r.form:>5.1f} "
              f"{r.points_per_game:>5.1f} {r.xp:>6.1f}  {fx_str.get(r.team, '-')}")
    print()


def show_lineup(squad: pd.DataFrame, fx_str: dict[int, str], horizon: int, price_col: str = "price"):
    squad = sort_squad(squad)
    xi, bench = squad[squad["starter"]], squad[~squad["starter"]]
    formation = "-".join(str((xi["position"] == p).sum()) for p in ("DEF", "MID", "FWD"))
    show_table(xi, f"STARTING XI ({formation})", fx_str, price_col)
    show_table(bench, "BENCH", fx_str, price_col)
    xi_pts = xi["xp"].sum() + squad.loc[squad["captain"], "xp"].sum()
    print(f"Projected:    {xi_pts:.1f} pts over {horizon} GWs for the XI incl. captain "
          f"({xi_pts / horizon:.1f}/GW); bench {bench['xp'].sum():.1f}")


def check_rules(squad: pd.DataFrame):
    """Sanity-check the rules the optimizer was asked to enforce."""
    assert len(squad) == 15
    assert squad["position"].value_counts().to_dict() == SQUAD_COUNTS
    assert squad["team"].value_counts().max() <= MAX_PER_CLUB
    assert squad["starter"].sum() == 11 and squad["captain"].sum() == 1


def run_squad_builder(args, players, fx_str):
    print(f"Budget £{args.budget:.1f}m\n")
    squad = pick_squad(players, budget=args.budget, bench_weight=args.bench_weight)
    check_rules(squad)
    show_lineup(squad, fx_str, args.horizon)
    cost = squad["price"].sum()
    assert cost <= args.budget + 1e-9
    print(f"Squad cost:   £{cost:.1f}m  (£{args.budget - cost:.1f}m in the bank)")
    print("Clubs:        " + ", ".join(f"{t} {n}" for t, n in squad["team_name"].value_counts().items()))
    print(f"Constraints:  15 players, 2/5/5/3, <= £{args.budget:.1f}m, <= {MAX_PER_CLUB} per club -> all OK")


def pair_moves(out: pd.DataFrame, into: pd.DataFrame) -> list[tuple]:
    """Pair each sold player with a bought player in the same position, for display."""
    pairs = []
    for pos in POS_ORDER:
        o = out[out["position"] == pos].sort_values("xp").itertuples()
        i = into[into["position"] == pos].sort_values("xp").itertuples()
        pairs += list(zip(o, i))
    return pairs


def run_transfer_planner(args, players, fx_str):
    now_cost = dict(zip(players["id"], players["now_cost"]))
    entry = fpl_entry.load_entry(args.team, now_cost, args.refresh)
    ft = args.free_transfers if args.free_transfers is not None else entry.free_transfers
    sell_value = sum(entry.selling_price.values())

    print(f"Team {entry.team_id}  |  squad as of GW{entry.current_gw}  |  bank {m(entry.bank)}  |  "
          f"selling value {m(sell_value)}  |  free transfers {ft}"
          f"{' (overridden)' if args.free_transfers is not None else ''}\n")
    for w in entry.warnings:
        print(f"  ! {w}")
    if entry.warnings:
        print()

    plans = suggest_transfers(players, entry.squad, entry.selling_price, entry.bank, ft,
                              max_transfers=args.max_transfers, alternatives=args.alternatives,
                              bench_weight=args.bench_weight)
    for p in plans:
        check_rules(p.squad)
        assert p.bank_after >= 0

    roll = plans[0]
    current = players[players["id"].isin(entry.squad)].copy()
    current["sell"] = current["id"].map(entry.selling_price) / 10
    current = current.merge(roll.squad[["id", "starter", "captain"]], on="id")
    print("CURRENT SQUAD - best lineup, no transfers (Price = your selling price)")
    show_lineup(current, fx_str, args.horizon, price_col="sell")
    print()

    print(f"TRANSFER OPTIONS (gain = projected lineup points vs. no transfers, over {args.horizon} GWs)")
    print(f"  {'#':>2}  {'Moves':<66} {'Gain':>6} {'Hit':>4} {'Net':>6}  Bank after")
    ranked = sorted(plans, key=lambda p: p.net, reverse=True)
    for rank, p in enumerate(ranked, 1):
        if p.n_transfers == 0:
            moves = f"Roll - no transfers (keep {ft} FT{'s' if ft != 1 else ''})"
        else:
            moves = ", ".join(f"{o.web_name} -> {i.web_name}" for o, i in pair_moves(p.out, p.into))
        gain = p.points - roll.points
        print(f"  {rank:>2}  {moves:<66} {gain:>+6.1f} {(-p.hit or ''):>4} {p.net - roll.net:>+6.1f}  {m(p.bank_after)}")
    print()

    best = ranked[0]
    if best.n_transfers == 0:
        print("RECOMMENDATION: roll your transfer(s) - no move beats doing nothing over this horizon.")
        return
    print(f"RECOMMENDATION: make {best.n_transfers} transfer{'s' if best.n_transfers > 1 else ''} "
          f"(net {best.net - roll.net:+.1f} pts over {args.horizon} GWs)")
    for o, i in pair_moves(best.out, best.into):
        print(f"  OUT {o.web_name:<16} {o.team_name} {o.position}  sell {m(entry.selling_price[o.id])}  xP {o.xp:5.1f}")
        print(f"  IN  {i.web_name:<16} {i.team_name} {i.position}  buy  {m(i.now_cost)}  xP {i.xp:5.1f}  {fx_str.get(i.team, '-')}")
    next_ft = min(fpl_entry.MAX_FREE_TRANSFERS, max(0, ft - best.n_transfers) + 1)
    print(f"  (you'll have {next_ft} free transfer{'s' if next_ft > 1 else ''} next week)")
    print()
    print("New squad (Price = selling price for players you keep, buy price for new ones):")
    show_lineup(best.squad.assign(value=best.squad["buy_cost"] / 10), fx_str, args.horizon,
                price_col="value")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--team", type=int, default=default_team_id(),
                    help="FPL team ID to plan transfers for (default: team_id in config.json)")
    ap.add_argument("--fresh", action="store_true", help="build the best squad from scratch instead")
    ap.add_argument("--budget", type=float, default=100.0, help="fresh-squad budget in £m (default 100)")
    ap.add_argument("--horizon", type=int, default=5, help="gameweeks to plan over (default 5)")
    ap.add_argument("--max-transfers", type=int, default=2, help="most transfers to consider (default 2)")
    ap.add_argument("--free-transfers", type=int, help="override the computed free-transfer count")
    ap.add_argument("--alternatives", type=int, default=3, help="options shown per transfer count (default 3)")
    ap.add_argument("--bench-weight", type=float, default=0.1,
                    help="how much bench points count vs starters (default 0.1)")
    ap.add_argument("--refresh", action="store_true", help="ignore the 1-hour API cache")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")  # player names include accents

    bootstrap = fpl_data.fetch_bootstrap(args.refresh)
    gw = fpl_data.next_gameweek(bootstrap)
    fixtures = fpl_data.fixture_table(fpl_data.fetch_fixtures(args.refresh), gw, args.horizon)
    players = fpl_data.project_points(fpl_data.load_players(bootstrap), fixtures,
                                      fpl_data.finished_gameweeks(bootstrap))
    fx_str = fpl_data.fixture_strings(bootstrap, fixtures)

    print(f"FPL planner  |  {len(players)} players  |  planning GW{gw}-GW{gw + args.horizon - 1}")
    if args.team and not args.fresh:
        run_transfer_planner(args, players, fx_str)
    else:
        run_squad_builder(args, players, fx_str)


if __name__ == "__main__":
    main()
