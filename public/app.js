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

function fixtureChips(fixtures) {
  if (!fixtures.length) return `<span class="muted">No fixtures</span>`;
  return `<div class="fx">${fixtures.map((f) =>
    `<span class="fdr-${f.fdr}" title="GW${f.gw}: ${esc(f.opp)} ${f.home ? "home" : "away"} · difficulty ${f.fdr}">${esc(f.opp)} ${f.home ? "H" : "A"}</span>`
  ).join("")}</div>`;
}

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

const db = { data: null, horizon: null, sort: { key: "xp", asc: false }, pos: new Set() };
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
          <div class="pl-name">${esc(x.name)}${statusDot(x)}</div>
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

loadPlayers();
