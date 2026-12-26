"""Streamlit front end for the FPL transfer planner.

Run with:  streamlit run app.py
All planning logic lives in planner.py; this file only gathers input and shows results.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pandas as pd
import requests
import streamlit as st

import fpl_data
import planner

CACHE_TTL = 60 * 60  # seconds; FPL data changes slowly outside deadlines
CONFIG_PATH = Path(__file__).parent / "config.json"

st.set_page_config(page_title="FPL Transfer Planner", page_icon="⚽", layout="wide")


# ---- Cached API calls ----------------------------------------------------------------
# st.cache_data keeps results in memory across reruns, so clicking buttons or changing
# settings doesn't hit the FPL API again. `refresh` bypasses fpl_data's on-disk cache.

def model_key() -> str:
    """Hash of the projection code and odds file, so editing either invalidates cached
    projections.

    Streamlit only drops a cache when the cached function's own source changes, not
    when code it calls in another module does.
    """
    files = [Path(fpl_data.__file__), Path(planner.__file__), fpl_data.ODDS_PATH,
             fpl_data.OVERRIDES_PATH, fpl_data.KEEPERS_PATH, fpl_data.ATTACKERS_PATH]
    src = b"".join(f.read_bytes() for f in files if f.exists())
    return hashlib.sha256(src).hexdigest()[:12]


@st.cache_data(ttl=CACHE_TTL, show_spinner="Fetching players and fixtures...")
def get_player_data(horizon: int, model: str, refresh: bool = False) -> planner.PlayerData:
    return planner.load_player_data(horizon, refresh)


@st.cache_data(ttl=CACHE_TTL, show_spinner="Fetching your team...")
def get_entry(team_id: int, _now_cost: dict[int, int], refresh: bool = False):
    # Leading underscore: Streamlit doesn't hash _now_cost into the cache key.
    return planner.load_entry(team_id, _now_cost, refresh)


def default_team_id() -> str:
    if CONFIG_PATH.exists():
        team_id = json.loads(CONFIG_PATH.read_text(encoding="utf-8")).get("team_id")
        return str(team_id) if team_id else ""
    return ""


def gbp(tenths: int | float) -> str:
    return f"£{tenths / 10:.1f}m"


# ---- Sidebar: settings ---------------------------------------------------------------

with st.sidebar:
    st.header("Settings")
    horizon = st.slider("Gameweeks to plan over", 1, 8, 5)
    max_transfers = st.slider("Most transfers to consider", 0, 4, 2)
    alternatives = st.slider("Options per transfer count", 1, 5, 3)
    override_ft = st.checkbox("Override free transfers",
                              help="Transfers made since the last deadline aren't in the public "
                                   "API yet. Set your real count here if it has changed.")
    free_transfers = st.number_input("Free transfers", 0, 5, 1, disabled=not override_ft)
    bench_weight = st.slider("Bench weight", 0.0, 1.0, 0.1, 0.05,
                             help="How much bench points count compared with starters.")
    st.divider()
    if st.button("Refresh FPL data", help="Clear the cache and fetch fresh data on the next run."):
        st.cache_data.clear()
        st.session_state["refresh"] = True
        st.toast("Cache cleared. The next run fetches fresh data.")


# ---- Main -----------------------------------------------------------------------

st.title("FPL Transfer Planner")
st.caption("Projects points from live FPL data and uses integer programming to find "
           "the best transfers for your squad.")


def render_database():
    """Every player's projection, filterable and sortable."""
    try:
        data = get_player_data(horizon, model_key(), st.session_state.get("refresh", False))
    except requests.RequestException as e:
        st.error(f"Couldn't load player data from the FPL API: {e}")
        return
    table = planner.players_table(data)
    st.caption(f"Projections for GW{data.gw}–GW{data.gw + data.horizon - 1}. Change the number "
               f"of gameweeks in the sidebar. Click a column header to sort.")

    c1, c2, c3, c4 = st.columns([2, 3, 2, 2])
    positions = c1.multiselect("Position", list(planner.POS_ORDER), placeholder="All")
    teams = c2.multiselect("Team", sorted(table["Team"].unique()), placeholder="All")
    max_price = c3.slider("Max price (£m)", 3.5, float(table["Price (£m)"].max()),
                          float(table["Price (£m)"].max()), 0.5)
    search = c4.text_input("Search player", placeholder="e.g. Salah, Haaland",
                           help="Separate names with commas to compare several players.")
    available = st.checkbox("Hide players projected 0 (injured, suspended or not playing)",
                            value=True)

    view = table[table["Price (£m)"] <= max_price]
    if positions:
        view = view[view["Pos"].isin(positions)]
    if teams:
        view = view[view["Team"].isin(teams)]
    terms = [t.strip() for t in search.split(",") if t.strip()]
    if terms:
        match = pd.Series(False, index=view.index)
        for t in terms:
            match |= view["Player"].str.contains(t, case=False, regex=False)
        view = view[match]
    if available:
        view = view[view["Total xP"] > 0]

    st.caption(f"{len(view)} of {len(table)} players")
    one_dp = st.column_config.NumberColumn(format="%.1f")
    st.dataframe(view, hide_index=True, width="stretch", height=600,
                 column_config={"Price (£m)": st.column_config.NumberColumn(format="£%.1fm"),
                                "Form": one_dp, "PPG": one_dp,
                                "Total xP": one_dp, "xP/GW": one_dp})


def render_planner():
    """Team ID form, then the planner results. Returns early when there is nothing to show."""
    with st.form("plan"):
        team_text = st.text_input("FPL team ID", value=default_team_id(), placeholder="e.g. 123456",
                                  help="The number in your FPL points page URL: "
                                       "fantasy.premierleague.com/entry/<team-id>/event/...")
        submitted = st.form_submit_button("Run planner", type="primary")

    if submitted:
        team_text = team_text.strip()
        if not team_text.isdigit():
            st.error("Enter your team ID as a number, e.g. 123456.")
            return
        refresh = st.session_state.pop("refresh", False)
        try:
            data = get_player_data(horizon, model_key(), refresh)
            entry = get_entry(int(team_text), planner.now_costs(data.players), refresh)
            with st.spinner("Optimising transfers..."):
                result = planner.plan_transfers(
                    data, entry, free_transfers if override_ft else None,
                    max_transfers, alternatives, bench_weight)
        except requests.HTTPError as e:
            code = e.response.status_code if e.response is not None else None
            if code == 404:
                st.error(f"No FPL team found with ID {team_text}.")
            elif code == 503:
                st.error("The FPL API is down, probably for a gameweek update. Try again later.")
            else:
                st.error(f"FPL API error: {e}")
            return
        except requests.RequestException as e:
            st.error(f"Couldn't reach the FPL API: {e}")
            return
        except RuntimeError as e:
            st.error(str(e))
            return
        # Keep the result so it stays on screen while the user changes settings. Tag it with
        # the model version: a code update (e.g. a redeploy) can keep the session alive, and
        # a result computed by the old model must not be shown as if it were current.
        st.session_state["result"] = (model_key(), data, result)

    saved = st.session_state.get("result")
    if saved is not None and (len(saved) != 3 or saved[0] != model_key()):
        del st.session_state["result"]
        st.info("The planner has been updated since your last run. "
                "Click **Run planner** to see fresh results.")
        return

    if saved is None:
        st.info("Enter your team ID and click **Run planner**.")
        return

    _, data, result = saved
    entry, roll, best = result.entry, result.roll, result.best
    h = data.horizon


    # ---- Summary ---------------------------------------------------------------------------

    st.subheader(f"Team {entry.team_id}: planning GW{data.gw}–GW{data.gw + h - 1}")
    c1, c2, c3, c4 = st.columns(4)
    c1.metric("Squad as of", f"GW{entry.current_gw}")
    c2.metric("Bank", gbp(entry.bank))
    c3.metric("Selling value", gbp(sum(entry.selling_price.values())))
    c4.metric("Free transfers", result.free_transfers,
              help="Overridden in the sidebar" if result.ft_overridden else "Computed from your history")
    with_odds, total = data.odds_fixtures
    if with_odds == total:
        st.caption(f"Clean sheets and goal expectations use bookmaker odds for all {total} matches.")
    elif with_odds:
        st.caption(f"Clean sheets and goal expectations use bookmaker odds for {with_odds} of "
                   f"{total} matches; the rest are estimated from xG.")
    else:
        st.caption("Clean sheets and goal expectations are estimated from xG (no bookmaker odds "
                   "for these gameweeks).")
    for w in entry.warnings:
        st.warning(w)

    money = st.column_config.NumberColumn(format="£%.1fm")
    one_dp = st.column_config.NumberColumn(format="%.1f")


    # ---- Current squad --------------------------------------------------------------------

    st.header("Current squad")
    xi_pts, bench_pts = planner.lineup_points(result.current)
    st.caption(f"Best lineup with no transfers ({planner.formation(result.current)}). "
               f"Price is your selling price. xP/GW is each player's average projected points "
               f"per gameweek over the next {h}. Projected {xi_pts:.1f} pts over {h} GWs for the XI "
               f"including captain ({xi_pts / h:.1f}/GW); bench {bench_pts:.1f}.")
    st.dataframe(planner.squad_table(result.current, data.fx_str, h, price_col="sell"),
                 hide_index=True, width="stretch",
                 column_config={"Price (£m)": money, "xP/GW": one_dp})


    # ---- Transfer options -------------------------------------------------------------------

    st.header("Transfer options")
    st.caption(f"Gain is projected lineup points compared with making no transfers, over {h} GWs. "
               "Net includes the −4 hit for each transfer beyond your free ones.")
    st.dataframe(planner.options_table(result), hide_index=True, width="stretch",
                 column_config={"Gain": st.column_config.NumberColumn(format="%+.1f"),
                                "Net": st.column_config.NumberColumn(format="%+.1f"),
                                "Bank after (£m)": money})


    # ---- Recommendation ---------------------------------------------------------------------

    st.header("Recommended transfers")
    if best.n_transfers == 0:
        st.success("**Roll your transfer.** No move beats doing nothing over this horizon.")
    else:
        s = "s" if best.n_transfers > 1 else ""
        nft = result.next_free_transfers
        st.success(f"**Make {best.n_transfers} transfer{s}**: net {best.net - roll.net:+.1f} pts "
                   f"over {h} GWs. You'll have {nft} free transfer{'s' if nft > 1 else ''} next week.")
        st.dataframe(planner.recommendation_table(result, data.fx_str, h), hide_index=True,
                     width="stretch",
                     column_config={"Sell (£m)": money, "Buy (£m)": money,
                                    "Out xP/GW": one_dp, "In xP/GW": one_dp})
        new_squad = best.squad.assign(value=best.squad["buy_cost"] / 10)
        xi_pts, bench_pts = planner.lineup_points(new_squad)
        with st.expander(f"New squad ({planner.formation(new_squad)}): {xi_pts:.1f} pts for the XI"):
            st.caption("Price is your selling price for players you keep and the buy price for new ones.")
            st.dataframe(planner.squad_table(new_squad, data.fx_str, h, price_col="value"),
                         hide_index=True, width="stretch",
                         column_config={"Price (£m)": money, "xP/GW": one_dp})


tab_plan, tab_db = st.tabs(["Transfer planner", "Player database"])
with tab_db:
    render_database()
with tab_plan:
    render_planner()
