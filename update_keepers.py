"""Rebuild keepers.csv: every keeper's totals from last season, used by the keeper formula.

Last season's numbers never change, so this only needs running once a season, or when a
keeper with earlier FPL seasons joins the game:

    python update_keepers.py
"""
from concurrent.futures import ThreadPoolExecutor

import pandas as pd

import fpl_data


def main():
    bootstrap = fpl_data.fetch_bootstrap()
    year = int(bootstrap["events"][0]["deadline_time"][:4])      # the season's first year
    last = f"{year - 1}/{year % 100:02d}"
    keepers = [e for e in bootstrap["elements"] if fpl_data.POSITIONS[e["element_type"]] == "GKP"]

    def totals(e):
        past = fpl_data._get(f"element-summary/{e['id']}/", f"player_{e['id']}.json")["history_past"]
        return next(({"code": e["code"], "player": e["web_name"], "minutes": s["minutes"],
                      "saves": s["saves"], "xgc": float(s["expected_goals_conceded"]),
                      "clean_sheets": s["clean_sheets"], "bonus": s["bonus"]}
                     for s in past if s["season_name"] == last and s["minutes"] > 0), None)

    with ThreadPoolExecutor(6) as pool:
        rows = [r for r in pool.map(totals, keepers) if r]
    pd.DataFrame(rows).sort_values("minutes", ascending=False).to_csv(
        fpl_data.KEEPERS_PATH, index=False, encoding="utf-8", lineterminator="\n")
    print(f"{fpl_data.KEEPERS_PATH.name}: {len(rows)} keepers with minutes in {last}")


if __name__ == "__main__":
    main()
