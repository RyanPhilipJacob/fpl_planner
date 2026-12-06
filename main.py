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

import planner
from optimizer import MAX_PER_CLUB

CONFIG_PATH = Path(__file__).parent / "config.json"


def default_team_id() -> int | None:
    """Team ID saved in config.json, so plain `python main.py` plans your transfers."""
    if CONFIG_PATH.exists():
        return json.loads(CONFIG_PATH.read_text(encoding="utf-8")).get("team_id")
    return None


def m(tenths: int | float) -> str:
    return f"£{tenths / 10:.1f}m"


def show_table(rows: pd.DataFrame, title: str, fx_str: dict[int, str], horizon: int,
               price_col: str = "price"):
    print(title)
    print(f"  {'Pos':<4} {'Player':<18} {'Club':<5} {'Price':>6} {'Form':>5} {'PPG':>5} {'xP/GW':>6}  Fixtures")
    for r in rows.itertuples():
        name = r.web_name + (" (C)" if getattr(r, "captain", False) else "")
        print(f"  {r.position:<4} {name:<18} {r.team_name:<5} £{getattr(r, price_col):>4.1f}m {r.form:>5.1f} "
              f"{r.points_per_game:>5.1f} {r.xp / horizon:>6.1f}  {fx_str.get(r.team, '-')}")
    print()


def show_lineup(squad: pd.DataFrame, fx_str: dict[int, str], horizon: int, price_col: str = "price"):
    squad = planner.sort_squad(squad)
    xi, bench = squad[squad["starter"]], squad[~squad["starter"]]
    show_table(xi, f"STARTING XI ({planner.formation(squad)})", fx_str, horizon, price_col)
    show_table(bench, "BENCH", fx_str, horizon, price_col)
    xi_pts, bench_pts = planner.lineup_points(squad)
    print(f"Projected:    {xi_pts:.1f} pts over {horizon} GWs for the XI incl. captain "
          f"({xi_pts / horizon:.1f}/GW); bench {bench_pts:.1f}")


def run_squad_builder(args, data: planner.PlayerData):
    print(f"Budget £{args.budget:.1f}m\n")
    squad = planner.build_squad(data, budget=args.budget, bench_weight=args.bench_weight)
    show_lineup(squad, data.fx_str, args.horizon)
    cost = squad["price"].sum()
    print(f"Squad cost:   £{cost:.1f}m  (£{max(args.budget - cost, 0.0):.1f}m in the bank)")
    print("Clubs:        " + ", ".join(f"{t} {n}" for t, n in squad["team_name"].value_counts().items()))
    print(f"Constraints:  15 players, 2/5/5/3, <= £{args.budget:.1f}m, <= {MAX_PER_CLUB} per club -> all OK")


def run_transfer_planner(args, data: planner.PlayerData):
    entry = planner.load_entry(args.team, planner.now_costs(data.players), args.refresh)
    res = planner.plan_transfers(data, entry, args.free_transfers, args.max_transfers,
                                 args.alternatives, args.bench_weight)
    fx_str, ft = data.fx_str, res.free_transfers
    sell_value = sum(entry.selling_price.values())

    print(f"Team {entry.team_id}  |  squad as of GW{entry.current_gw}  |  bank {m(entry.bank)}  |  "
          f"selling value {m(sell_value)}  |  free transfers {ft}"
          f"{' (overridden)' if res.ft_overridden else ''}\n")
    for w in entry.warnings:
        print(f"  ! {w}")
    if entry.warnings:
        print()

    print("CURRENT SQUAD - best lineup, no transfers (Price = your selling price)")
    show_lineup(res.current, fx_str, args.horizon, price_col="sell")
    print()

    print(f"TRANSFER OPTIONS (gain = projected lineup points vs. no transfers, over {args.horizon} GWs)")
    print(f"  {'#':>2}  {'Moves':<66} {'Gain':>6} {'Hit':>4} {'Net':>6}  Bank after")
    for r in planner.options_table(res).itertuples():
        print(f"  {r.Rank:>2}  {r.Moves:<66} {r.Gain:>+6.1f} {(r.Hit or ''):>4} {r.Net:>+6.1f}  "
              f"£{r[7]:.1f}m")
    print()

    best = res.best
    if best.n_transfers == 0:
        print("RECOMMENDATION: roll your transfer(s) - no move beats doing nothing over this horizon.")
        return
    print(f"RECOMMENDATION: make {best.n_transfers} transfer{'s' if best.n_transfers > 1 else ''} "
          f"(net {best.net - res.roll.net:+.1f} pts over {args.horizon} GWs)")
    for o, i in planner.pair_moves(best.out, best.into):
        print(f"  OUT {o.web_name:<16} {o.team_name} {o.position}  sell {m(entry.selling_price[o.id])}  xP/GW {o.xp / args.horizon:4.1f}")
        print(f"  IN  {i.web_name:<16} {i.team_name} {i.position}  buy  {m(i.now_cost)}  xP/GW {i.xp / args.horizon:4.1f}  {fx_str.get(i.team, '-')}")
    nft = res.next_free_transfers
    print(f"  (you'll have {nft} free transfer{'s' if nft > 1 else ''} next week)")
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

    data = planner.load_player_data(args.horizon, args.refresh)

    with_odds, total = data.odds_fixtures
    print(f"FPL planner  |  {len(data.players)} players  |  planning GW{data.gw}-GW{data.gw + args.horizon - 1}"
          f"  |  bookmaker odds for {with_odds}/{total} matches")
    if args.team and not args.fresh:
        run_transfer_planner(args, data)
    else:
        run_squad_builder(args, data)


if __name__ == "__main__":
    main()
