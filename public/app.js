"use strict";

// ---------- Helpers ----------------------------------------------------------------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const f1 = (x) => Number(x).toFixed(1);
const signed = (x) => (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toFixed(1);
const money = (x) => `£${Number(x).toFixed(1)}m`;
const POS_LABEL = { GKP: "GK", DEF: "DEF", MID: "MID", FWD: "FWD" };

// Kit colours: [shirt, sleeves/trim].
const KITS = {
  ARS: ["#EF0107", "#ffffff"], AVL: ["#670E36", "#95BFE5"], BOU: ["#DA291C", "#111111"],
  BRE: ["#E30613", "#ffffff"], BHA: ["#0057B8", "#ffffff"], CHE: ["#034694", "#ffffff"],
  COV: ["#59CBE8", "#ffffff"], CRY: ["#1B458F", "#C4122E"], EVE: ["#003399", "#ffffff"],
  FUL: ["#ffffff", "#111111"], HUL: ["#F5A12D", "#111111"], IPS: ["#0044A9", "#ffffff"],
  LEE: ["#ffffff", "#1D428A"], LIV: ["#C8102E", "#ffffff"], MCI: ["#6CABDD", "#ffffff"],
  MUN: ["#DA291C", "#FBE122"], NEW: ["#241F20", "#ffffff"], NFO: ["#DD0000", "#ffffff"],
  TOT: ["#ffffff", "#132257"], SUN: ["#EB172B", "#ffffff"],
};
const GK_KIT = ["#2bd47d", "#0b1020"];

function shirt(team, pos) {
  const [body, trim] = pos === "GKP" ? GK_KIT : (KITS[team] || ["#64748b", "#ffffff"]);
  return `<svg class="shirt" viewBox="0 0 64 60" aria-hidden="true">
    <path d="M22 4 L10 9 L2 22 L11 28 L15 23 L15 57 L49 57 L49 23 L53 28 L62 22 L54 9 L42 4 Q32 12 22 4 Z"
      fill="${body}" stroke="rgba(0,0,0,.35)" stroke-width="1.5"/>
    <path d="M2 22 L11 28 L15 23 L13 15 Z M62 22 L53 28 L49 23 L51 15 Z" fill="${trim}" opacity=".9"/>
    <path d="M22 4 Q32 12 42 4" fill="none" stroke="${trim}" stroke-width="3"/>
  </svg>`;
}

function fixtureChips(fixtures, limit = 99) {
  if (!fixtures.length) return `<span class="muted">No fixtures</span>`;
  return `<div class="fx">${fixtures.slice(0, limit).map((f) =>
    `<span class="fdr-${f.fdr}" title="GW${f.gw}: ${esc(f.opp)} ${f.home ? "home" : "away"} · difficulty ${f.fdr}">${esc(f.opp)} ${f.home ? "H" : "A"}</span>`
  ).join("")}</div>`;
}

function statusFlag(p, cls = "flag") {
  if (p.status === "a") return "";
  const out = p.chance === 0 || ["i", "s", "u", "n"].includes(p.status) && p.chance == null;
  const label = out ? "!" : (p.chance != null ? "?" : "!");
  const title = out ? "Unavailable" : `${p.chance ?? "?"}% chance of playing`;
  return cls === "flag"
    ? `<span class="flag ${out ? "x" : "d"}" title="${title}">${label}</span>`
    : `<span class="status-dot ${out ? "x" : "d"}" title="${title}"></span>`;
}

async function api(path, options) {
  const res = await fetch(path, options);
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const detail = body && body.detail;
    throw new Error(typeof detail === "string" ? detail
      : Array.isArray(detail) ? detail.map((d) => d.msg).join("; ")
      : `Request failed (${res.status}). Please try again.`);
  }
  return body;
}

// ---------- Settings (remembered in this browser) --------------------------------------

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("fpl:" + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("fpl:" + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

function bindRange(id, onChange) {
  const input = $("#" + id);
  const out = $(`output[data-for="${id}"]`);
  input.value = store.get(id, input.value);
  const show = () => { if (out) out.textContent = input.value; };
  show();
  input.addEventListener("input", () => { show(); store.set(id, input.value); });
  if (onChange) input.addEventListener("change", onChange);
  return input;
}

// ---------- Tabs -------------------------------------------------------------------------

$$(".tab").forEach((tab) => tab.addEventListener("click", () => {
  $$(".tab").forEach((t) => t.classList.toggle("active", t === tab));
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + tab.dataset.view));
  if (tab.dataset.view === "players") loadPlayers();
  history.replaceState(null, "", tab.dataset.view === "players" ? "#players" : "#");
}));

// ---------- Planner ---------------------------------------------------------------------

const teamInput = $("#team-id");
teamInput.value = store.get("team-id", "");
const horizonIn = bindRange("horizon");
const maxTransfersIn = bindRange("max-transfers");
const alternativesIn = bindRange("alternatives");
const benchIn = bindRange("bench-weight");
const overrideFt = $("#override-ft");
const ftInput = $("#free-transfers");
overrideFt.addEventListener("change", () => { ftInput.disabled = !overrideFt.checked; });

$("#settings-toggle").addEventListener("click", (e) => {
  const open = $("#settings").hidden;
  $("#settings").hidden = !open;
  e.currentTarget.setAttribute("aria-expanded", String(open));
});

let plan = null;          // last plan response
let squadView = "current";

$("#plan-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = teamInput.value.trim();
  if (!/^\d+$/.test(id)) { showPlanError("Enter your team ID as a number, e.g. 123456."); return; }
  store.set("team-id", id);

  const btn = $("#run-btn");
  btn.disabled = true; btn.classList.add("busy");
  $("#plan-error").hidden = true;
  $("#plan-empty").hidden = true;
  $("#plan-results").hidden = true;
  $("#plan-loading").hidden = false;
  try {
    plan = await api("/api/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        team_id: Number(id),
        horizon: Number(horizonIn.value),
        max_transfers: Number(maxTransfersIn.value),
        alternatives: Number(alternativesIn.value),
        bench_weight: Number(benchIn.value),
        free_transfers: overrideFt.checked ? Number(ftInput.value) : null,
      }),
    });
    squadView = "current";
    renderPlan();
  } catch (err) {
    showPlanError(err.message);
    $("#plan-empty").hidden = !!plan;
    if (plan) $("#plan-results").hidden = false;
  } finally {
    btn.disabled = false; btn.classList.remove("busy");
    $("#plan-loading").hidden = true;
  }
});

function showPlanError(msg) {
  const el = $("#plan-error");
  el.textContent = msg;
  el.hidden = false;
}

function renderPlan() {
  const p = plan, h = p.horizon;
  $("#gw-label").textContent = `Planning GW${p.gw}–GW${p.gw + h - 1}`;

  const xi = p.current.xi_points;
  $("#stats").innerHTML = [
    ["Team", `#${p.team_id}`, `Squad as of GW${p.current_gw}`],
    ["Bank", money(p.bank), "Money in the bank"],
    ["Selling value", money(p.selling_value), "What your squad would sell for"],
    ["Free transfers", p.free_transfers, p.ft_overridden ? "Overridden in settings" : "From your history"],
    ["Projected XI", f1(xi / h), `pts/GW incl. captain · ${f1(xi)} over ${h}`],
  ].map(([label, value, sub]) => `
    <div class="stat"><div class="stat-label">${label}</div>
    <div class="stat-value">${esc(value)}</div><div class="stat-sub">${esc(sub)}</div></div>`).join("");

  $("#warnings").innerHTML = p.warnings.map((w) => `<div class="alert warn">${esc(w)}</div>`).join("");
  renderReco();
  renderSquad();
  renderOptions();
  $("#plan-results").hidden = false;
}

function moveSide(pl, side, h) {
  return `<div class="mplayer ${side}">
    ${shirt(pl.team, pl.pos)}
    <div class="mp-main">
      <div class="mp-tag">${side === "out" ? "OUT" : "IN"}</div>
      <div class="mp-name">${esc(pl.name)}</div>
      <div class="mp-meta">${esc(pl.team)} · ${POS_LABEL[pl.pos]} · ${side === "out" ? "sell" : "buy"} ${money(pl.price)}</div>
      ${fixtureChips(pl.fixtures, h)}
    </div>
    <div class="mp-xp"><b>${f1(pl.xp_gw)}</b><span>xP/GW</span></div>
  </div>`;
}

function renderReco() {
  const p = plan, best = p.best, h = p.horizon;
  const odds = p.odds[0] === p.odds[1] && p.odds[1]
    ? `Bookmaker odds for all ${p.odds[1]} matches.`
    : p.odds[0] ? `Bookmaker odds for ${p.odds[0]} of ${p.odds[1]} matches, the rest from xG.`
    : "Clean sheets and goals estimated from xG.";

  if (best.transfers === 0) {
    $("#reco").innerHTML = `
      <div class="reco-head"><div>
        <div class="reco-eyebrow">Recommendation</div>
        <div class="reco-title">Roll your transfer</div>
      </div></div>
      <p class="roll">No move beats doing nothing over the next ${h} gameweeks. ${odds}</p>`;
    return;
  }
  const n = best.transfers, nft = p.next_free_transfers;
  $("#reco").innerHTML = `
    <div class="reco-head">
      <div>
        <div class="reco-eyebrow">Recommendation</div>
        <div class="reco-title">Make ${n} transfer${n > 1 ? "s" : ""}</div>
        <p class="muted">You'll have ${nft} free transfer${nft > 1 ? "s" : ""} next week. ${odds}</p>
      </div>
      <div class="net-badge">${signed(best.net)}<small>pts over ${h} GWs</small></div>
    </div>
    <div class="moves">${best.moves.map((m) => `
      <div class="move">${moveSide(m.out, "out", h)}<div class="move-arrow">→</div>${moveSide(m.in, "in", h)}</div>`
    ).join("")}</div>`;
}

$$("#squad-toggle button").forEach((b) => b.addEventListener("click", () => {
  if (b.disabled) return;
  squadView = b.dataset.squad;
  renderSquad();
}));

function pitchCard(pl, isNew) {
  const next = pl.fixtures[0];
  return `<div class="pcard${isNew ? " new" : ""}" title="${esc(pl.name)} · ${esc(pl.team)} · ${money(pl.price)}">
    ${pl.captain ? `<span class="badge-c">C</span>` : ""}${statusFlag(pl)}
    ${shirt(pl.team, pl.pos)}
    <div class="pname">${esc(pl.name)}</div>
    <div class="pinfo"><b>${f1(pl.xp_gw)}</b><span>${next ? `${esc(next.opp)} ${next.home ? "H" : "A"}` : "–"}</span></div>
  </div>`;
}

function renderSquad() {
  const p = plan, h = p.horizon;
  const hasMoves = p.best.transfers > 0;
  const view = hasMoves ? squadView : "current";
  const squad = view === "best" ? p.best.squad : p.current;
  const currentIds = new Set(p.current.players.map((x) => x.id));

  $$("#squad-toggle button").forEach((b) => {
    b.classList.toggle("active", b.dataset.squad === view);
    if (b.dataset.squad === "best") b.disabled = !hasMoves;
  });
  $("#squad-caption").textContent =
    `${view === "best" ? "After the recommended transfers" : "Best lineup with no transfers"} · ` +
    `${squad.formation} · ${f1(squad.xi_points)} pts over ${h} GWs incl. captain · bench ${f1(squad.bench_points)}. ` +
    `Numbers are xP per gameweek.`;

  const starters = squad.players.filter((x) => x.starter);
  $("#pitch").innerHTML = ["GKP", "DEF", "MID", "FWD"].map((pos) =>
    `<div class="prow">${starters.filter((x) => x.pos === pos)
      .map((x) => pitchCard(x, view === "best" && !currentIds.has(x.id))).join("")}</div>`).join("");
  $("#bench").innerHTML = squad.players.filter((x) => !x.starter)
    .map((x) => pitchCard(x, view === "best" && !currentIds.has(x.id))).join("");
}

function renderOptions() {
  const p = plan, h = p.horizon;
  $("#options-caption").textContent =
    `Gain is projected lineup points versus making no transfers over ${h} GWs. ` +
    `Net includes the −4 hit for each transfer beyond your free ones.`;
  const maxAbs = Math.max(1, ...p.options.map((o) => Math.abs(o.net)));
  $("#options").innerHTML = `
    <thead><tr><th>#</th><th>Moves</th><th class="num">Transfers</th><th class="num">Gain</th>
      <th class="num">Hit</th><th class="num">Net</th><th class="num">Bank after</th></tr></thead>
    <tbody>${p.options.map((o, i) => {
      const w = Math.abs(o.net) / maxAbs * 50;
      const bar = o.net >= 0
        ? `<i style="left:50%;width:${w}%;background:var(--green)"></i>`
        : `<i style="right:50%;width:${w}%;background:var(--pink)"></i>`;
      const moves = o.transfers === 0
        ? `<span class="muted">Roll · keep ${p.free_transfers} free transfer${p.free_transfers === 1 ? "" : "s"}</span>`
        : o.moves.map((m) => `<span class="neg-val">${esc(m.out)}</span> → <span class="pos-val">${esc(m.in)}</span>`).join(", &nbsp;");
      return `<tr class="${i === 0 ? "best-row" : ""}">
        <td>${o.rank}</td><td>${moves}</td><td class="num">${o.transfers}</td>
        <td class="num">${signed(o.gain)}</td><td class="num">${o.hit ? "−" + o.hit : "–"}</td>
        <td class="num"><div class="net-cell"><span class="${o.net >= 0 ? "pos-val" : "neg-val"}">${signed(o.net)}</span><div class="bar">${bar}</div></div></td>
        <td class="num">${money(o.bank_after)}</td></tr>`;
    }).join("")}</tbody>`;
}

// ---------- Player database ---------------------------------------------------------------

const db = { data: null, loading: null, horizon: null, sort: { key: "xp", asc: false }, pos: new Set() };
const dbHorizon = bindRange("db-horizon", () => loadPlayers(true));
const dbPrice = $("#db-price");
const dbPriceOut = $('output[data-for="db-price"]');

async function loadPlayers(force = false) {
  const h = Number(dbHorizon.value);
  if (!force && db.data && db.horizon === h) return;
  if (db.loading && db.horizon === h) return db.loading;
  db.horizon = h;
  $("#db-caption").textContent = "Loading players…";
  $("#db-table").innerHTML = `<tbody><tr><td><div class="loading"><div class="ball"></div><p>Loading projections…</p></div></td></tr></tbody>`;
  db.loading = api(`/api/players?horizon=${h}`).then((data) => {
    if (db.horizon !== h) return;  // a newer request superseded this one
    db.data = data;
    $("#gw-label").textContent = `Planning GW${data.gw}–GW${data.gw + data.horizon - 1}`;
    const teams = [...new Set(data.players.map((x) => x.team))].sort();
    const sel = $("#db-team"), cur = sel.value;
    sel.innerHTML = `<option value="">All teams</option>` + teams.map((t) => `<option>${esc(t)}</option>`).join("");
    sel.value = cur;
    const maxPrice = Math.ceil(Math.max(...data.players.map((x) => x.price)) * 2) / 2;
    const atMax = Number(dbPrice.value) >= Number(dbPrice.max);
    dbPrice.max = maxPrice;
    if (atMax || Number(dbPrice.value) > maxPrice) dbPrice.value = maxPrice;
    renderPlayers();
  }).catch((err) => {
    $("#db-caption").textContent = err.message;
    $("#db-table").innerHTML = "";
  }).finally(() => { db.loading = null; });
  return db.loading;
}

function filteredPlayers() {
  const terms = $("#db-search").value.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  const team = $("#db-team").value;
  const maxPrice = Number(dbPrice.value);
  const hideZero = $("#db-hide").checked;
  const rows = db.data.players.filter((x) =>
    x.price <= maxPrice &&
    (!db.pos.size || db.pos.has(x.pos)) &&
    (!team || x.team === team) &&
    (!hideZero || x.xp > 0) &&
    (!terms.length || terms.some((t) => x.name.toLowerCase().includes(t))));
  const { key, asc } = db.sort;
  return rows.sort((a, b) => {
    const va = a[key], vb = b[key];
    const cmp = typeof va === "string" ? va.localeCompare(vb) : va - vb;
    return asc ? cmp : -cmp;
  });
}

const DB_COLS = [
  ["name", "Player"], ["pos", "Pos"], ["price", "Price", true], ["form", "Form", true],
  ["ppg", "PPG", true], ["selected", "Sel %", true], ["xp", "Total xP", true],
  ["xp_gw", "xP/GW", true], [null, "Fixtures"],
];

function renderPlayers() {
  if (!db.data) return;
  dbPriceOut.textContent = money(dbPrice.value);
  const rows = filteredPlayers();
  const d = db.data;
  const odds = d.odds[0] === d.odds[1] && d.odds[1] ? ` · bookmaker odds for all ${d.odds[1]} matches` : "";
  $("#db-caption").textContent =
    `${rows.length} of ${d.players.length} players · projections for GW${d.gw}–GW${d.gw + d.horizon - 1}${odds}. Click a column to sort.`;
  const maxXp = Math.max(0.01, ...d.players.map((x) => x.xp_gw));
  const { key, asc } = db.sort;

  $("#db-table").innerHTML = `
    <thead><tr>${DB_COLS.map(([k, label, num]) =>
      `<th ${k ? `data-key="${k}"` : ""} class="${num ? "num" : ""} ${k === key ? "sorted" + (asc ? " asc" : "") : ""}">${label}</th>`
    ).join("")}</tr></thead>
    <tbody>${rows.length ? rows.map((x) => `
      <tr>
        <td><div class="pl">${shirt(x.team, x.pos)}<div>
          <div class="pl-name">${esc(x.name)}${statusFlag(x, "dot")}</div>
          <div class="pl-team">${esc(x.team)}</div></div></div></td>
        <td><span class="pos pos-${x.pos}">${POS_LABEL[x.pos]}</span></td>
        <td class="num">${money(x.price)}</td>
        <td class="num">${f1(x.form)}</td>
        <td class="num">${f1(x.ppg)}</td>
        <td class="num">${f1(x.selected)}%</td>
        <td class="num"><b>${f1(x.xp)}</b></td>
        <td class="num"><div class="xpbar"><i style="width:${Math.max(0, x.xp_gw) / maxXp * 60}px"></i><b>${f1(x.xp_gw)}</b></div></td>
        <td>${fixtureChips(x.fixtures)}</td>
      </tr>`).join("")
      : `<tr><td colspan="9" class="muted" style="text-align:center;padding:30px">No players match these filters.</td></tr>`}
    </tbody>`;
}

$("#db-table").addEventListener("click", (e) => {
  const th = e.target.closest("th[data-key]");
  if (!th) return;
  const k = th.dataset.key;
  db.sort = db.sort.key === k ? { key: k, asc: !db.sort.asc } : { key: k, asc: k === "name" || k === "pos" };
  renderPlayers();
});
$$("#db-pos button").forEach((b) => b.addEventListener("click", () => {
  const pos = b.dataset.pos;
  db.pos.has(pos) ? db.pos.delete(pos) : db.pos.add(pos);
  b.classList.toggle("active", db.pos.has(pos));
  renderPlayers();
}));
let searchTimer;
$("#db-search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderPlayers, 120); });
["#db-team", "#db-hide"].forEach((s) => $(s).addEventListener("change", renderPlayers));
dbPrice.addEventListener("input", renderPlayers);

// Open the database directly from a #players link; ?team=123456 runs the planner at once.
const linkedTeam = new URLSearchParams(location.search).get("team");
if (location.hash === "#players") {
  $('.tab[data-view="players"]').click();
} else if (linkedTeam && /^\d+$/.test(linkedTeam)) {
  teamInput.value = linkedTeam;
  $("#plan-form").requestSubmit();
}
