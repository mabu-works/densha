// 🚃 densha トップページ: 全国サマリー・新幹線・地域導線・路線検索を描画する。
// 取得はすべて自サイトの /api/ 経由（ブラウザから取得元へは直接行かない）。
// 描画は textContent ベース（取得元由来の文字列を HTML として解釈しないため）。
"use strict";

const SEVERITY = { suspended: 4, delay: 3, other: 2, resumed: 1, normal: 0, unknown: 0 };
let overviewIndex = [];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function chip(line) {
  return el("span", "chip " + (line.status || "unknown"), line.statusText || "");
}

function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Tokyo",
  });
}

// 📊 全国サマリー（件数カード）
function renderSummary(totals) {
  const grid = document.getElementById("summaryGrid");
  grid.textContent = "";
  const items = [
    ["normal", totals.normal, "平常運転"],
    ["delay", totals.delay, "遅延"],
    ["suspended", totals.suspended, "見合わせ・運休"],
    ["resumed", totals.resumed, "運転再開"],
    ["other", totals.other, "その他"],
  ];
  for (const [key, num, label] of items) {
    const card = el("div", "summary-card");
    const n = el("div", "num", String(num));
    n.style.color = "var(--" + key + ")";
    card.append(n, el("div", "label", label));
    grid.appendChild(card);
  }
  const total = el("p", null, "対象: 全国 " + totals.total + " 路線（Yahoo!路線情報の地域別一覧に基づく）");
  total.style.cssText = "font-size:12px;color:var(--muted);margin:8px 0 0";
  grid.after(total);
}

// 🚅 新幹線: 異常のある線は詳細つきカード、平常の線は一覧行で出す
function renderShinkansen(data) {
  const box = document.getElementById("shinkansenList");
  box.textContent = "";
  if (!data || !Array.isArray(data.lines) || data.lines.length === 0) {
    box.appendChild(el("div", "message error", "新幹線の運行情報を取得できませんでした。"));
    return;
  }
  const sorted = [...data.lines].sort(
    (a, b) => (SEVERITY[b.status] || 0) - (SEVERITY[a.status] || 0)
  );
  const normalList = el("div", "line-list");
  for (const line of sorted) {
    if (line.status !== "normal" && line.status !== "unknown") {
      box.appendChild(troubleCard(line, null));
    } else {
      const row = el("div", "line-row");
      row.append(el("span", "line-name", line.name), chip(line));
      const link = el("a", "ext", "Yahoo! ↗");
      link.href = line.yahooUrl;
      link.target = "_blank";
      link.rel = "noopener";
      row.appendChild(link);
      normalList.appendChild(row);
    }
  }
  if (normalList.childElementCount > 0) box.appendChild(normalList);
}

// ⚠️ 異常路線カード（詳細文・掲載時刻・出典リンクつき）
function troubleCard(line, areaSlug) {
  const card = el("div", "trouble-card " + (line.status || ""));
  const head = el("div", "tc-head");
  head.append(el("span", "tc-name", line.name), chip(line));
  if (line.company) head.append(el("span", "tc-company", line.company));
  card.appendChild(head);
  if (line.detail) card.appendChild(el("p", "tc-detail", line.detail));
  const meta = el("p", "tc-meta");
  const parts = [];
  if (line.publishedAt) parts.push(line.publishedAt + "掲載");
  parts.push("出典: Yahoo!路線情報");
  meta.textContent = parts.join(" / ");
  const link = el("a", null, "路線ページ ↗");
  link.href = line.yahooUrl;
  link.target = "_blank";
  link.rel = "noopener";
  meta.append(" ", link);
  if (areaSlug) {
    const toRegion = el("a", null, "地域ページへ");
    toRegion.href = "/region.html?area=" + encodeURIComponent(areaSlug);
    meta.append(" / ", toRegion);
  }
  card.appendChild(meta);
  return card;
}

// 🗾 地域カード
function renderRegions(regions) {
  const grid = document.getElementById("regionGrid");
  grid.textContent = "";
  for (const r of regions) {
    const card = el("a", "region-card");
    card.href = "/region.html?area=" + encodeURIComponent(r.slug);
    card.appendChild(el("div", "region-name", r.name));
    const counts = el("div", "region-counts");
    if (!r.ok || !r.counts) {
      counts.textContent = "取得できませんでした";
    } else {
      const bad = r.counts.suspended + r.counts.other;
      const warn = r.counts.delay + r.counts.resumed;
      counts.append(document.createTextNode("全" + r.counts.total + "路線 "));
      if (bad > 0) {
        const s = el("span", "bad", "異常 " + bad);
        counts.append(s);
      }
      if (warn > 0) {
        const s = el("span", "warn", "遅延等 " + warn);
        counts.append(document.createTextNode(" "), s);
      }
      if (bad === 0 && warn === 0) counts.append(document.createTextNode("平常運転"));
      if (r.stale) counts.append(document.createTextNode("（前回取得分）"));
    }
    card.appendChild(counts);
    grid.appendChild(card);
  }
}

// 🔍 路線検索（全国インデックスの部分一致）
function renderSearch(keyword) {
  const box = document.getElementById("searchResults");
  box.textContent = "";
  const kw = keyword.trim();
  if (!kw) return;
  const hits = overviewIndex
    .filter((l) => l.name.includes(kw) || (l.company || "").includes(kw))
    .slice(0, 30);
  if (hits.length === 0) {
    box.appendChild(el("div", "message", "該当する路線が見つかりませんでした。"));
    return;
  }
  const list = el("div", "line-list");
  for (const line of hits) {
    const row = el("div", "line-row");
    const name = el("span", "line-name", line.name);
    const region = REGION_NAMES[line.area] || line.area || "";
    name.appendChild(el("span", "line-company", (line.company || "") + " / " + region));
    row.append(name, chip(line));
    const link = el("a", "ext", "地域ページ");
    link.href = "/region.html?area=" + encodeURIComponent(line.area) + "#line-" + line.id;
    row.appendChild(link);
    list.appendChild(row);
  }
  box.appendChild(list);
}

const REGION_NAMES = {
  hokkaido: "北海道",
  tohoku: "東北",
  kanto: "関東",
  chubu: "中部",
  kinki: "近畿",
  chugoku: "中国",
  shikoku: "四国",
  kyushu: "九州・沖縄",
};

async function load() {
  const fetchedAt = document.getElementById("fetchedAt");
  fetchedAt.textContent = "読み込み中…";
  const [overviewRes, shinkansenRes] = await Promise.allSettled([
    fetch("/api/overview").then((r) => r.json()),
    fetch("/api/shinkansen").then((r) => r.json()),
  ]);

  if (overviewRes.status === "fulfilled" && overviewRes.value) {
    const ov = overviewRes.value;
    overviewIndex = Array.isArray(ov.index) ? ov.index : [];
    if (ov.ok) {
      renderSummary(ov.totals);
      renderRegions(ov.regions);
    } else {
      document.getElementById("summaryGrid").textContent = "";
      document
        .getElementById("summaryGrid")
        .appendChild(el("div", "message error", "運行情報を取得できませんでした。時間をおいて再度開いてください。"));
      renderRegions(ov.regions || []);
    }
    const times = (ov.regions || [])
      .filter((r) => r.fetchedAt)
      .map((r) => r.fetchedAt)
      .sort();
    const anyStale = (ov.regions || []).some((r) => r.stale);
    fetchedAt.textContent = times.length
      ? "情報取得: " + formatTime(times[0]) + " 時点"
      : "取得できませんでした";
    if (anyStale) {
      const badge = el("span", "stale-badge", "前回取得分を表示中");
      fetchedAt.after(badge);
    }
  } else {
    fetchedAt.textContent = "取得できませんでした";
    document.getElementById("summaryGrid").textContent = "";
    document
      .getElementById("summaryGrid")
      .appendChild(el("div", "message error", "運行情報を取得できませんでした。時間をおいて再度開いてください。"));
  }

  if (shinkansenRes.status === "fulfilled") {
    renderShinkansen(shinkansenRes.value);
  } else {
    renderShinkansen(null);
  }
}

document.getElementById("refreshBtn").addEventListener("click", load);
document.getElementById("searchInput").addEventListener("input", (e) => renderSearch(e.target.value));
load();
