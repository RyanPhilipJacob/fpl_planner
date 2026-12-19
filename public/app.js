"use strict";

// ---------- Helpers ----------------------------------------------------------------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const f1 = (x) => Number(x).toFixed(1);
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

// One cell per gameweek: the player's xP, shaded brighter for a better gameweek, with the
// opponent(s) underneath. Blank gameweeks show a dash.
const HEAT_LOW = 3.5, HEAT_HIGH = 7.5;   // xP that maps to the darkest / brightest shade
function gwCell(xp, fixtures, pid, gw) {
  if (!fixtures.length) return `<td class="gw blank">–</td>`;
  const t = Math.min(1, Math.max(0, (xp - HEAT_LOW) / (HEAT_HIGH - HEAT_LOW)));
  const opp = fixtures.map((f) => `${esc(f.opp)} ${f.home ? "H" : "A"}`).join(" + ");
  return `<td class="gw${t > 0.6 ? " hot" : ""}" style="--t:${t.toFixed(3)}" data-pid="${pid}" data-gw="${gw}">
    <b>${f1(xp)}</b><span>${opp}</span></td>`;
}

// ---------- Match details box (hover a gameweek cell, or tap it on a phone) ------------

const pct = (x) => `${Math.round(x * 100)}%`;
const tip = document.createElement("div");
tip.className = "tip";
tip.hidden = true;
document.body.appendChild(tip);

function tipHtml(player, gw) {
  const i = db.data.gws.indexOf(gw);
  const matches = player.fixtures.filter((f) => f.gw === gw);
  return `<div class="tip-head"><b>${esc(player.name)}</b> · GW${gw}<span>${f1(player.gw_xp[i])} xP</span></div>` +
    matches.map((f) => `
      <div class="tip-match">${esc(f.opp)} (${f.home ? "H" : "A"}) <i class="fdr-${f.fdr}">FDR ${f.fdr}</i></div>
      ${f.xmin == null ? "" : `<dl>
        <dt>xMins</dt><dd>${f.xmin}</dd>
        <dt>xG</dt><dd>${f.xg.toFixed(2)}</dd>
        <dt>xA</dt><dd>${f.xa.toFixed(2)}</dd>
        <dt>Clean sheet</dt><dd>${pct(f.cs)}</dd>
        ${f.dc == null ? "" : `<dt>DefCon hit</dt><dd>${pct(f.dc)}</dd>`}
      </dl>`}`).join("");
}

function showTip(cell, x, y) {
  const player = db.byId.get(Number(cell.dataset.pid));
  if (!player) return;
  tip.innerHTML = tipHtml(player, Number(cell.dataset.gw));
  tip.hidden = false;
  const pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
  let left = x + pad, top = y + pad;
  if (left + w > innerWidth - 8) left = x - w - pad;
  if (top + h > innerHeight - 8) top = y - h - pad;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, top)}px`;
}

const table = document.getElementById("db-table");
table.addEventListener("mousemove", (e) => {
  const cell = e.target.closest("td.gw[data-pid]");
  if (cell) showTip(cell, e.clientX, e.clientY); else tip.hidden = true;
});
table.addEventListener("mouseleave", () => { tip.hidden = true; });
// Touch screens: tap a cell to show its box, tap anywhere else to hide it.
document.addEventListener("click", (e) => {
  const cell = e.target.closest("td.gw[data-pid]");
  if (cell) showTip(cell, e.clientX, e.clientY); else tip.hidden = true;
});
addEventListener("scroll", () => { tip.hidden = true; }, true);

function statusDot(p) {
  if (p.status === "a") return "";
  const out = p.chance === 0 || (["i", "s", "u", "n"].includes(p.status) && p.chance == null);
  const title = out ? "Unavailable" : `${p.chance ?? "?"}% chance of playing`;
  return `<span class="status-dot ${out ? "x" : "d"}" title="${title}"></span>`;
}

async function api(path) {
  const res = await fetch(path);
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const detail = body && body.detail;
    throw new Error(typeof detail === "string" ? detail : `Request failed (${res.status}). Please try again.`);
  }
  return body;
}

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("fpl:" + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("fpl:" + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// ---------- Player database ---------------------------------------------------------------

const db = { data: null, horizon: null, sort: { key: "xp", asc: false }, pos: new Set(), mine: new Set() };
const dbHorizon = $("#db-horizon");
const dbHorizonOut = $('output[data-for="db-horizon"]');
const dbPrice = $("#db-price");
const dbPriceOut = $('output[data-for="db-price"]');

dbHorizon.value = store.get("db-horizon", dbHorizon.value);
dbHorizonOut.textContent = dbHorizon.value;
dbHorizon.addEventListener("input", () => {
  dbHorizonOut.textContent = dbHorizon.value;
  store.set("db-horizon", dbHorizon.value);
});
dbHorizon.addEventListener("change", () => loadPlayers());

async function loadPlayers() {
  const h = Number(dbHorizon.value);
  db.horizon = h;
  $("#db-caption").textContent = "Loading players…";
  $("#db-table").innerHTML = `<tbody><tr><td><div class="loading"><div class="ball"></div><p>Loading projections…</p></div></td></tr></tbody>`;
  try {
    const data = await api(`/api/players?horizon=${h}`);
    if (db.horizon !== h) return;  // a newer request superseded this one
    db.data = data;
    db.byId = new Map(data.players.map((x) => [x.id, x]));
    $("#gw-label").textContent = `Projections for GW${data.gw}–GW${data.gw + data.horizon - 1}`;
    const teams = [...new Set(data.players.map((x) => x.team))].sort();
    const sel = $("#db-team"), cur = sel.value;
    sel.innerHTML = `<option value="">All teams</option>` + teams.map((t) => `<option>${esc(t)}</option>`).join("");
    sel.value = cur;
    const maxPrice = Math.ceil(Math.max(...data.players.map((x) => x.price)) * 2) / 2;
    const atMax = Number(dbPrice.value) >= Number(dbPrice.max);
    dbPrice.max = maxPrice;
    if (atMax || Number(dbPrice.value) > maxPrice) dbPrice.value = maxPrice;
    renderPlayers();
  } catch (err) {
    if (db.horizon !== h) return;
    $("#db-caption").textContent = err.message;
    $("#db-table").innerHTML = "";
  }
}

function filteredPlayers() {
  const terms = $("#db-search").value.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  const team = $("#db-team").value;
  const maxPrice = Number(dbPrice.value);
  const hideZero = $("#db-hide").checked;
  // "My team only" shows your whole squad, even injured or expensive players the
  // price and "projected 0" filters would hide.
  const mineOnly = db.mine.size > 0 && $("#myteam-only").checked;
  const rows = db.data.players.filter((x) =>
    (mineOnly ? db.mine.has(x.id) : x.price <= maxPrice && (!hideZero || x.xp > 0)) &&
    (!db.pos.size || db.pos.has(x.pos)) &&
    (!team || x.team === team) &&
    (!terms.length || terms.some((t) => x.name.toLowerCase().includes(t))));
  const { key, asc } = db.sort;
  const value = (x) => key.startsWith("gw:") ? x.gw_xp[Number(key.slice(3))] : x[key];
  return rows.sort((a, b) => {
    const va = value(a), vb = value(b);
    const cmp = typeof va === "string" ? va.localeCompare(vb) : va - vb;
    return asc ? cmp : -cmp;
  });
}

const BASE_COLS = [
  ["name", "Player"], ["price", "Price", true], ["form", "Form", true],
  ["ppg", "PPG", true], ["selected", "Sel %", true], ["xp", "Total xP", true],
  ["xp_gw", "xP/GW", true],
];

function renderPlayers() {
  if (!db.data) return;
  dbPriceOut.textContent = money(dbPrice.value);
  const rows = filteredPlayers();
  const d = db.data;
  const odds = d.odds[0] === d.odds[1] && d.odds[1] ? ` · bookmaker odds for all ${d.odds[1]} matches` : "";
  $("#db-caption").textContent =
    `${rows.length} of ${d.players.length} players · projections for GW${d.gw}–GW${d.gw + d.horizon - 1}${odds}. Click a column to sort.`;
  const { key, asc } = db.sort;
  const cols = [...BASE_COLS, ...d.gws.map((g, i) => [`gw:${i}`, `GW${g}`, "gw"])];
  const fixturesIn = (x, g) => x.fixtures.filter((f) => f.gw === g);

  $("#db-table").innerHTML = `
    <thead><tr>${cols.map(([k, label, kind]) =>
      `<th data-key="${k}" class="${kind === "gw" ? "gw" : kind ? "num" : ""} ${k === key ? "sorted" + (asc ? " asc" : "") : ""}">${label}</th>`
    ).join("")}</tr></thead>
    <tbody>${rows.length ? rows.map((x) => `
      <tr class="${db.mine.has(x.id) ? "mine" : ""}">
        <td><div class="pl">${shirt(x.team, x.pos)}<div>
          <div class="pl-name">${esc(x.name)}${statusDot(x)}${db.mine.has(x.id) ? `<span class="mine-badge">MINE</span>` : ""}</div>
          <div class="pl-team"><span class="pos pos-${x.pos}">${POS_LABEL[x.pos]}</span> ${esc(x.team)}</div></div></div></td>
        <td class="num">${money(x.price)}</td>
        <td class="num">${f1(x.form)}</td>
        <td class="num">${f1(x.ppg)}</td>
        <td class="num">${f1(x.selected)}%</td>
        <td class="num"><b>${f1(x.xp)}</b></td>
        <td class="num">${f1(x.xp_gw)}</td>
        ${d.gws.map((g, i) => gwCell(x.gw_xp[i], fixturesIn(x, g), x.id, g)).join("")}
      </tr>`).join("")
      : `<tr><td colspan="${cols.length}" class="muted" style="text-align:center;padding:30px">No players match these filters.</td></tr>`}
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

// ---------- My team ---------------------------------------------------------------------

const myTeamInput = $("#myteam-id");
const myStatus = $("#myteam-status");

function setMyStatus(text, cls = "") {
  myStatus.textContent = text;
  myStatus.className = "myteam-status " + cls;
}

async function loadMyTeam(id) {
  const btn = $("#myteam-load");
  btn.disabled = true;
  setMyStatus("Loading your squad…");
  try {
    const team = await api(`/api/team/${id}`);
    db.mine = new Set(team.players);
    store.set("myteam-id", id);
    setMyStatus(`${team.name} · your ${team.players.length} players are highlighted`, "ok");
    $("#myteam-only-wrap").hidden = false;
    $("#myteam-clear").hidden = false;
    renderPlayers();
  } catch (err) {
    setMyStatus(err.message, "err");
  } finally {
    btn.disabled = false;
  }
}

$("#myteam-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const id = myTeamInput.value.trim();
  if (!/^\d+$/.test(id)) { setMyStatus("Enter your team ID as a number, e.g. 123456.", "err"); return; }
  loadMyTeam(id);
});
$("#myteam-only").addEventListener("change", (e) => {
  store.set("myteam-only", e.target.checked);
  renderPlayers();
});
$("#myteam-clear").addEventListener("click", () => {
  db.mine = new Set();
  store.set("myteam-id", null);
  myTeamInput.value = "";
  $("#myteam-only").checked = false;
  $("#myteam-only-wrap").hidden = true;
  $("#myteam-clear").hidden = true;
  setMyStatus("");
  renderPlayers();
});

// Remember the team between visits and load it straight away; ?team=123456 also works.
const linkedTeam = new URLSearchParams(location.search).get("team");
const savedTeam = linkedTeam && /^\d+$/.test(linkedTeam) ? linkedTeam : store.get("myteam-id", null);
$("#myteam-only").checked = store.get("myteam-only", false);
if (savedTeam) {
  myTeamInput.value = savedTeam;
  loadMyTeam(savedTeam);
}

loadPlayers();
