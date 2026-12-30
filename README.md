# FPL Transfer Planner

A command-line tool for Fantasy Premier League. It pulls live player and fixture data from the official FPL API, projects points over the next few gameweeks, and uses integer programming to:

- **Suggest transfers** for your team: the best 0, 1 or 2 moves, accounting for your bank, selling prices, saved free transfers and the −4 point hit for extra transfers.
- **Build a squad from scratch**: the best 15 players under £100m, with 2 GK / 5 DEF / 5 MID / 3 FWD, at most 3 per club, plus the best starting XI and captain.

## Setup

Requires Python 3.10+.

```
pip install -r requirements.txt
cp config.example.json config.json   # then put your FPL team ID in it
```

Your team ID is the number in the URL of your FPL points page: `fantasy.premierleague.com/entry/<team-id>/event/...`

## Usage

```
python main.py                        # transfer suggestions for the team in config.json
python main.py --team 123456          # any other team
python main.py --fresh                # best £100m squad from scratch
python main.py --horizon 3            # plan over 3 gameweeks instead of 5
python main.py --free-transfers 1 --max-transfers 3 --alternatives 5
python main.py --refresh              # skip the 1-hour API cache
```

Run `python main.py --help` for all options.

## Website (Vercel)

The website is a player database: every player's projected points, form, price and ownership, plus his xP for each upcoming gameweek (shaded brighter for a better gameweek, with the opponent underneath), with sorting, filters and comma-separated search (e.g. `haaland, wirtz`). It's a FastAPI backend (`server.py`) with a hand-built front end in `public/`. To run it locally:

```
uvicorn server:app --reload
```

then open http://127.0.0.1:8000.

**Budget search** (above the database) finds the best players you can afford together: enter a budget such as £11.3m, pick how many of each position to buy (up to 4 players), and it lists the top 25 combinations by total xP over the next 5 gameweeks, with what each costs and leaves in the bank. Hover over (or tap) a player in the results to see his next 5 gameweeks: opponent, xP, xMins, xG, xA, clean-sheet and DefCon chances. It's exact (not just the top few players per position) and uses your overrides. With your team loaded it can skip players you already own, and **Compare** puts a combination's players into the database search.

Hover over a gameweek cell to see that match's expected minutes, xG, xA, clean-sheet chance and, for outfield players, the chance of earning defensive-contribution points.

Click a gameweek cell (or tap it on a phone) to override any of those five values for that match. xP, the player's total and the sorting update straight away; empty boxes keep the model's value, and setting xMins assumes he plays that long. To change a player for all 5 gameweeks at once, click his name (or use the **All 5 GWs** tab in the editor): those values apply to every match, and a value set for a single gameweek still wins for that gameweek. Setting xMins this way keeps each fixture's xG and xA difference; typing xG or xA sets that exact value for every match. Overrides are saved in your browser, edited cells get a corner mark, and **Reset all** clears them. Click "7 overrides active" to see them all in one list, where you can change or remove each one. Overrides for gameweeks that have been played are dropped automatically.

Enter your FPL team ID in **My FPL team ID** and click **Load my team** to highlight the 15 players in your squad; tick **My team only** to show just them. The site remembers your team ID in your browser, and a link like `/?team=123456` loads a team straight away.

To deploy, import the GitHub repo at [vercel.com/new](https://vercel.com/new) and keep the default settings. `pyproject.toml` tells Vercel to serve `server:app`, and Vercel serves `public/` from its CDN. Every push to `main` redeploys.

The **Team odds** tab (or `/#odds`) shows every team's clean-sheet chance and expected goals for each of the next 5 gameweeks, from the bookmaker odds in `odds.csv`, as a heatmap you can sort by gameweek or by the 5-gameweek total, plus the top 5 defences and attacks. Each club has its official badge and a little mascot of our own that animates when you hover (or tap) the team: Arsenal's cannon fires, the Liver bird flaps, City's ship sets sail and so on.

The main API endpoints: `GET /api/players` returns every player's projection for the next 5 gameweeks; `GET /api/team/123456` returns the player ids in that manager's latest squad, and `GET /api/team/123456/money` their bank, free transfers and selling prices (used by the "Who to transfer out" chart); `GET /api/teams` returns each team's matches and odds over the next 5 gameweeks; `GET /api/form` returns the most in-form players by position over their last 6 gameweeks. The gameweek being played counts for a player once his club's match is over, and the home page checks for changes every 2 minutes.

The transfer planner is still available in the command-line version and the Streamlit app.

## Streamlit app

The same planner also runs as a Streamlit app:

```
streamlit run app.py
```

It opens at http://localhost:8501. Enter your team ID (pre-filled from `config.json` if you have one) and click **Run planner** to see your current squad, every transfer option considered and the recommended moves. The sidebar has the same settings as the command-line flags.

The **Player database** tab lists every player with team, position, price, form, points per game, total and per-gameweek xP and upcoming fixtures. You can sort by any column and filter by position, team, maximum price or name. It doesn't need a team ID.

API responses are cached for an hour, so re-running or changing settings doesn't refetch. Use **Refresh FPL data** in the sidebar to fetch fresh data.

## How points are projected

Each player's **xP** is their projected total over the planning window (default: the next 5 gameweeks). The app and tables show it as an average per gameweek (**xP/GW**). It's worked out per fixture and summed, so a double gameweek counts twice and a blank counts zero:

```
GK  = appearance + P(60+) × 4 × P(CS) − conceded + E(⌊saves / 3⌋) + bonus
DEF = appearance + P(60+) × 4 × P(CS) − conceded + (m/90) × A × (6 × xG/90 + 3 × xA/90) + DC + bonus
MID = appearance + (m/90) × A × (5 × xG/90 + 3 × xA/90) + P(60+) × P(CS) × 1 + DC + bonus
FWD = appearance + (m/90) × A × (4 × xG/90 + 3 × xA/90) + DC + bonus
```

- **Minutes** come from each player's match-by-match record (FPL's per-gameweek live data):
  - **Involvement**: the share of his team's finished matches he played in. Matches before his first appearance (signed later, injured at the start) and runs of 3+ missed matches he came back from (injuries) aren't counted. Single missed matches are (rotation, unused sub), and so is a run he hasn't come back from yet.
  - **P(plays)** = availability × involvement, where availability is FPL's chance-of-playing figure (0 for injured or suspended players).
  - **P(60+)** = P(plays) × the share of his appearances that lasted 60+ minutes.
  - **m (expected minutes)** = P(plays) × his average minutes per appearance.
  - For outfielders, recent matches count more in all of these: one from 3 matches ago counts half as much as the latest, 6 ago a quarter, and so on. Keepers' matches all count the same.
- **Appearance**: 2 × P(60+) + 1 × P(plays under 60).
- **A (attacking fixture multiplier)**: the opponent's xG conceded per 90 ÷ the league average, ×1.05 at home and ×0.95 away. Above 1 is a soft opponent.
- **E(GC) (expected goals conceded)**: the team's own xG conceded per 90 × the opponent's attack (its xG per 90 ÷ the league average), ×0.95 at home and ×1.05 away.
- **P(CS) (clean sheet)**: e^−E(GC), treating goals conceded as a Poisson count.
- **conceded**: the expected goals-conceded deduction, P(plays) × E(⌊G / 2⌋), where G is the goals let in while he is on the pitch (average E(GC) × his minutes per appearance / 90). Unlike clean sheets it has no 60-minute rule. FPL takes 1 point per 2 goals conceded, so 1 goal costs nothing and 3 cost the same as 2. With goals conceded as a Poisson count, a full match costs 0.28 points at 1 expected goal and 0.76 at 2.
- **DC (defensive contribution)**: 2 × P(plays) × P(reaching the threshold in a match): 10 clearances, blocks, interceptions and tackles for defenders, 12 including recoveries for midfielders and forwards (rare for forwards, but it counts). The match count is treated as Poisson, with its average taken from his defensive contributions per 90 over a typical start.
- **E(⌊saves / 3⌋)**: the expected save points. FPL gives 1 point per 3 saves, so 5 saves score the same as 3. The number of saves is treated as Poisson, with an average of:

  ```
  E(GC) × league saves per expected goal × opponent × keeper × m/90
  ```

  - **Opponent**: the saves it has forced this season ÷ the saves its xG should have forced. Some teams shoot a lot from distance and keep keepers busy.
  - **Keeper**: the saves he has made ÷ the saves an average keeper would have made from the xG he faced, over this season and last. Comparing with the xG he faced means a leaky defence isn't counted twice.
- **Bonus**: bonus points per 90 × m/90. Keepers get nearly all of theirs in clean sheets, so they have two rates, one for games with a clean sheet (this season and last) and one for games without, weighted by P(CS).
- **Small samples**: every per-90 rate (xG, xA, defensive contributions, bonus) is pulled toward the position average as if the player had also played 180 minutes at that average. A player back from injury with one 90-minute game is mostly average; a regular with 1,200 minutes is barely affected.
- **Last season**: midfielders' and forwards' xG, xA and bonus also count last season, with each minute worth half of one from this season, so a hot or cold start doesn't decide everything. The totals are in `attackers.csv`. Players who weren't in the league only have this season.
- **Keepers**: saves and bonus depend much more on the match than on the keeper, so their records are pulled toward average harder: 5,500 minutes for saves, 10,000 clean-sheet minutes for bonus, and 20 matches for the saves an opponent forces. These were tuned so the keeper order is close to a reference projection set, and checked against this season's results.

  Last season's totals are in `keepers.csv`. Run `python update_last_season.py` to rebuild it each season, or when a keeper with FPL history joins.

### Manual minutes overrides (file)

The website's overrides (above) are the easy way. To change the model for everyone, including the command-line planner and the Streamlit app, you can also add rows to an `overrides.csv` file:

```
player,id,gw,start,minutes
Calafiori,8,17,1,72
```

`start` is the chance he plays (0–1, or a percentage) and `minutes` is how long he plays if he does. Each row replaces the minutes model for that player in that gameweek only; other gameweeks are unchanged. `id` is the FPL element id (`player` is only for readability).

### Bookmaker odds

If `odds.csv` has bookmaker figures for a fixture, they replace the xG estimates for that fixture:

| Term | From the odds |
|---|---|
| P(CS) | the team's clean-sheet probability |
| E(GC) | the opponent's expected goals |
| A | the team's expected goals ÷ its season xG per 90, so a player's xG and xA scale to the bookmakers' view of his team |

Fixtures with no odds use the xG estimates, so a horizon past the last gameweek in the file still works. The file has one row per team per match:

```
gw,team,opp,home,goals,cs
15,BOU,ARS,A,0.94,0.14
15,ARS,BOU,H,1.91,0.38
```

Team names are FPL short names, `goals` is that team's expected goals and `cs` its clean-sheet probability (0–1, or a percentage). Update it each week as the odds move. The command-line output and the app say how many matches use odds.

Team figures are built from players, since FPL has no team-level xG: a team's goalkeepers give its xG conceded and matches played, and all its players' xG gives its attack. The weights are hand-picked defaults, not fitted to data. The model lives in `project_points` in `fpl_data.py` and can be swapped out without touching the optimizer.

## Files

| File | What it does |
|---|---|
| `main.py` | Command-line entry point and output |
| `server.py` | JSON API for the player database website (FastAPI, deployed on Vercel) |
| `public/` | Website front end (HTML, CSS, JavaScript) |
| `app.py` | Streamlit web app |
| `planner.py` | Planning logic shared by the CLI and web app |
| `fpl_data.py` | Fetches and caches API data, builds xP projections |
| `fpl_entry.py` | Loads a team's squad, bank, free transfers and selling prices |
| `optimizer.py` | Squad and transfer optimizer (PuLP / CBC) |

## Limitations

- Transfers made before the upcoming deadline aren't visible in the public API until the deadline passes. Use `--free-transfers` if your count has changed.
- The planner keeps one starting XI for the whole window rather than changing the lineup each week.
- Selling prices are reconstructed from transfer history, since the public API doesn't publish them.
- It doesn't value saving a free transfer for later weeks.

This project is not affiliated with or endorsed by the Premier League or Fantasy Premier League.

## Celebration clips

The home page's "Most in-form" cards play a player's celebration clip when there is one,
and show his photo otherwise. Players level on points share the card and take turns on it. To add a clip, put a short MP4 in `public/celebrations/`
named after the player's FPL photo `code` (in `/api/form`), e.g. `517052.mp4`, and list it
in `public/celebrations/clips.json`: `{"517052": "517052.mp4"}`.
