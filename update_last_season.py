"""Rebuild keepers.csv and attackers.csv: last season's totals for keepers, and for
midfielders and forwards.

Last season's numbers never change, so this only needs running once a season, or when a
player with earlier FPL seasons joins the game:

    python update_last_season.py
"""
from concurrent.futures import ThreadPoolExecutor

import pandas as pd

import fpl_data

# our column -> FPL's name for it
COLUMNS = {"minutes": "minutes", "saves": "saves", "xgc": "expected_goals_conceded",
           "clean_sheets": "clean_sheets", "bonus": "bonus",
           "xg": "expected_goals", "xa": "expected_assists"}


def main():
    bootstrap = fpl_data.fetch_bootstrap()
    year = int(bootstrap["events"][0]["deadline_time"][:4])      # the season's first year
    last = f"{year - 1}/{year % 100:02d}"

    def totals(e):
        past = fpl_data._get(f"element-summary/{e['id']}/", f"player_{e['id']}.json")["history_past"]
        return next(({"code": e["code"], "player": e["web_name"],
                      **{ours: float(s[fpl]) for ours, fpl in COLUMNS.items()}}
                     for s in past if s["season_name"] == last and s["minutes"] > 0), None)

    for path, columns, positions in (
            (fpl_data.KEEPERS_PATH, fpl_data.KEEPER_TOTALS, {"GKP"}),
            (fpl_data.ATTACKERS_PATH, fpl_data.ATTACKER_TOTALS, {"MID", "FWD"})):
        players = [e for e in bootstrap["elements"]
                   if fpl_data.POSITIONS[e["element_type"]] in positions]
        with ThreadPoolExecutor(6) as pool:
            rows = [r for r in pool.map(totals, players) if r]
        whole = {c: int for c in columns if c not in ("xgc", "xg", "xa")}
        pd.DataFrame(rows)[["code", "player", *columns]].astype(whole).sort_values(
            "minutes", ascending=False).to_csv(
            path, index=False, encoding="utf-8", lineterminator="\n")
        print(f"{path.name}: {len(rows)} players with minutes in {last}")


if __name__ == "__main__":
    main()
