// 🗾 densha 地域ページ: /api/region の内容を、異常路線カード＋会社別一覧で描画する。
// 描画は textContent ベース（取得元由来の文字列を HTML として解釈しないため）。
"use strict";

const SEVERITY = { suspended: 4, delay: 3, other: 2, resumed: 1, normal: 0, unknown: 0 };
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

let regionData = null;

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

function matches(line, keyword, troubleOnly) {
  if (troubleOnly && line.status === "normal") return false;
  if (keyword && !line.name.includes(keyword) && !(line.company || "").includes(keyword)) return false;
  return true;
}

// ⚠️ 異常路線カード（詳細文つき）
function troubleCard(line) {
  const card = el("div", "trouble-card " + (line.status || ""));
  const head = el("div", "tc-head");
  head.append(el("span", "tc-name", line.name), chip(line));
  if (line.company) head.append(el("span", "tc-company", line.company));
  card.appendChild(head);
  if (line.detail) {
    card.appendChild(el("p", "tc-detail", line.detail));
  } else {
    card.appendChild(el("p", "tc-detail", "詳細は路線ページで確認してください。"));
  }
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
  card.appendChild(meta);
  return card;
}

function render() {
  const keyword = document.getElementById("filterInput").value.trim();
  const troubleOnly = document.getElementById("troubleOnly").checked;
  const troubleBox = document.getElementById("troubleList");
  const troubleSection = document.getElementById("troubleSection");
  const companyBox = document.getElementById("companyList");
  troubleBox.textContent = "";
  companyBox.textContent = "";

  if (!regionData) return;
  if (!regionData.ok) {
    companyBox.appendChild(
      el("div", "message error", "この地域の運行情報を取得できませんでした。時間をおいて再度開いてください。")
    );
    troubleSection.hidden = true;
    return;
  }

  // ⚠️ 異常のある路線（深刻な順）
  const troubled = regionData.lines
    .filter((l) => l.status !== "normal" && matches(l, keyword, false))
    .sort((a, b) => (SEVERITY[b.status] || 0) - (SEVERITY[a.status] || 0));
  troubleSection.hidden = troubled.length === 0;
  for (const line of troubled) troubleBox.appendChild(troubleCard(line));

  // 🚃 会社別一覧（会社内では異常のある路線を先に並べる）
  let shown = 0;
  for (const company of regionData.companies) {
    const lines = company.lines
      .filter((l) => matches(l, keyword, troubleOnly))
      .sort((a, b) => (SEVERITY[b.status] || 0) - (SEVERITY[a.status] || 0));
    if (lines.length === 0) continue;
    companyBox.appendChild(el("h3", "company-name", company.name));
    const list = el("div", "line-list");
    for (const line of lines) {
      shown += 1;
      const row = el("div", "line-row");
      row.id = "line-" + line.id;
      row.append(el("span", "line-name", line.name), chip(line));
      const link = el("a", "ext", "Yahoo! ↗");
      link.href = line.yahooUrl;
      link.target = "_blank";
      link.rel = "noopener";
      row.appendChild(link);
      list.appendChild(row);
    }
    companyBox.appendChild(list);
  }
  if (shown === 0) {
    companyBox.appendChild(el("div", "message", "条件に合う路線がありません。"));
  }
  document.getElementById("countText").textContent =
    "全" + regionData.lines.length + "路線中 " + shown + "路線を表示";
}

async function load() {
  const slug = new URLSearchParams(location.search).get("area") || "";
  const name = REGION_NAMES[slug];
  document.getElementById("regionTitle").textContent = name
    ? name + "の運行情報"
    : "地域の運行情報";
  document.title = (name || "地域") + "の運行情報 | densha";
  const fetchedAt = document.getElementById("fetchedAt");
  fetchedAt.textContent = "読み込み中…";
  try {
    const res = await fetch("/api/region?area=" + encodeURIComponent(slug));
    regionData = await res.json();
  } catch (e) {
    regionData = { ok: false, lines: [], companies: [] };
  }
  if (regionData && regionData.fetchedAt) {
    fetchedAt.textContent = "情報取得: " + formatTime(regionData.fetchedAt) + " 時点";
    if (regionData.stale) {
      const badge = el("span", "stale-badge", "取得に失敗したため前回取得分を表示中");
      fetchedAt.after(badge);
    }
  } else {
    fetchedAt.textContent = "取得できませんでした";
  }
  render();
  // 🔗 検索結果などから #line-<id> で来た場合は該当行へスクロール
  if (location.hash) {
    const target = document.querySelector(location.hash);
    if (target) target.scrollIntoView({ block: "center" });
  }
}

document.getElementById("refreshBtn").addEventListener("click", load);
document.getElementById("filterInput").addEventListener("input", render);
document.getElementById("troubleOnly").addEventListener("change", render);
load();
