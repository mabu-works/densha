// 🚃 Yahoo!路線情報の取得・解析ライブラリ（API ルート共通部品）。
// ブラウザから取得元へ直接アクセスさせないため、取得はすべてサーバーレス関数側で行う。
// 方式は旧 densha の api/train-info.js で実績のある「正規表現＋行テキストによる解析」を、
// 新サイト向けに地域ページ・路線別ページの構造へ合わせて再実装したもの。
// - 地域ページ（/diainfo/area/<id>）: 会社別セクションに全路線とステータスが並ぶ。
//   あわせてサイドバーに新幹線10線の一覧（異常時は colTrouble）がある。
// - 路線別ページ（/diainfo/<id>/0）: elmServiceStatus ブロックにステータスと詳細文がある。
// 取得結果は温かいインスタンス内で60秒メモ化し、取得失敗時は前回の成功結果を
// stale として返す（前回取得時刻を添える）。前回結果が無い場合だけ ok: false を返す。

// 🗾 地域定義: Yahoo! の area ID と地域名は、実際の地域ページを開いて確認したもの（2026-11-28）。
// Yahoo! 側の地域分けは8地域で、沖縄の路線（沖縄都市モノレール）は九州（area/7）に含まれる。
const REGIONS = [
  { slug: "hokkaido", name: "北海道", areaId: 2 },
  { slug: "tohoku", name: "東北", areaId: 3 },
  { slug: "kanto", name: "関東", areaId: 4 },
  { slug: "chubu", name: "中部", areaId: 5 },
  { slug: "kinki", name: "近畿", areaId: 6 },
  { slug: "chugoku", name: "中国", areaId: 8 },
  { slug: "shikoku", name: "四国", areaId: 9 },
  { slug: "kyushu", name: "九州・沖縄", areaId: 7 },
];

// 🚅 新幹線定義: diainfo ID は地域ページのサイドバー「新幹線の運行情報」の
// リンク先を開いて確認したもの（2026-11-28）。表示順は北から南。
const SHINKANSEN = [
  { slug: "hokkaido-shinkansen", name: "北海道新幹線", diainfoId: "637" },
  { slug: "tohoku-shinkansen", name: "東北新幹線", diainfoId: "1" },
  { slug: "akita-shinkansen", name: "秋田新幹線", diainfoId: "6" },
  { slug: "yamagata-shinkansen", name: "山形新幹線", diainfoId: "5" },
  { slug: "joetsu-shinkansen", name: "上越新幹線", diainfoId: "3" },
  { slug: "hokuriku-shinkansen", name: "北陸新幹線", diainfoId: "624" },
  { slug: "tokaido-shinkansen", name: "東海道新幹線", diainfoId: "7" },
  { slug: "sanyo-shinkansen", name: "山陽新幹線", diainfoId: "8" },
  { slug: "kyushu-shinkansen", name: "九州新幹線", diainfoId: "410" },
  { slug: "nishi-kyushu-shinkansen", name: "西九州新幹線", diainfoId: "640" },
];

const YAHOO_BASE = "https://transit.yahoo.co.jp";
const FETCH_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
const FETCH_TIMEOUT_MS = 8000;
const MEMO_TTL_MS = 60 * 1000;
// 📝 取得失敗直後に毎リクエスト再試行しないための間引き（この間は前回結果を返す）
const FAIL_BACKOFF_MS = 30 * 1000;
// 📝 地域ページで詳細文まで取りに行く異常路線の上限（大規模障害時の暴走防止）
const DETAIL_FETCH_CAP = 30;

function areaUrl(areaId) {
  return `${YAHOO_BASE}/diainfo/area/${areaId}`;
}

function lineUrl(diainfoId) {
  return `${YAHOO_BASE}/diainfo/${diainfoId}/0`;
}

// 📝 HTML 実体参照の最小デコード＋空白の正規化（タグは呼び出し側で除去済みの前提）
function decodeText(s) {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

// 🚃 ステータスの深刻度（大きいほど悪い）。並び替えと代表判定に使う。
const STATUS_SEVERITY = { suspended: 4, delay: 3, other: 2, resumed: 1, normal: 0, unknown: 0 };

// 🚃 ステータス文言を分類する。判定順序が重要で、重い状態から順に判定する
// （「運転再開」など複合語を取り違えないため）。
function classify(statusText) {
  if (!statusText) return "unknown";
  if (statusText.includes("見合わせ") || statusText.includes("運休")) return "suspended";
  if (
    statusText.includes("遅延") ||
    statusText.includes("遅れ") ||
    statusText.includes("乱れ")
  ) {
    return "delay";
  }
  if (statusText.includes("再開")) return "resumed";
  if (statusText.includes("平常")) return "normal";
  return "other";
}

// 🗾 地域ページの解析: 会社別セクションと路線一覧、新幹線サイドバーを返す。
// 先頭の「現在運行情報のある路線」セクションは会社別セクションと重複するため読み飛ばす。
// ステータス表記のない路線は statusText: null で返す（意味づけは呼び出し側）。
// 会社が1つも取れない場合は null（ページ構造が変わった可能性があり、失敗として扱う）。
function parseAreaPage(html) {
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, "");
  const h1 = /<h1 class="title">運行情報 - ([^<]+)<\/h1>/.exec(cleaned);
  const regionName = h1 ? decodeText(h1[1]) : null;

  const start = cleaned.indexOf("elmExpandList");
  if (start < 0) return null;
  const end = cleaned.indexOf('<section id="allinf"', start);
  const block = cleaned.slice(start, end >= 0 ? end : start + 600000);

  const companies = [];
  let current = null;
  const tokenRe =
    /<dt class="title[^"]*"><span class="icnExpand[^"]*"><\/span>([^<]+)|<a href="\/diainfo\/(\d+)\/0"><dl><dt class="title[^"]*">([^<]+)<\/dt>(?:<dd class="subText (col[A-Za-z]+)"><span class="[^"]*"><\/span>([^<]*)<\/dd>)?<\/dl><\/a>/g;
  let m;
  while ((m = tokenRe.exec(block)) !== null) {
    if (m[1] !== undefined) {
      const name = decodeText(m[1]);
      if (name === "現在運行情報のある路線") {
        current = null; // ⚠️ 異常路線セクションは重複なので読み飛ばす
      } else {
        current = { name, lines: [] };
        companies.push(current);
      }
    } else if (current) {
      current.lines.push({
        diainfoId: m[2],
        name: decodeText(m[3]),
        statusClass: m[4] || null,
        statusText: m[5] !== undefined ? decodeText(m[5]) : null,
      });
    }
  }
  if (companies.length === 0) return null;

  // 🚅 サイドバー「新幹線の運行情報」: 全10線が並び、異常時は dt に colTrouble が付く
  const shinkansen = [];
  const sideIdx = cleaned.indexOf("新幹線の運行情報");
  if (sideIdx >= 0) {
    const seg = cleaned.slice(sideIdx, sideIdx + 20000);
    const sideRe = /<a href="\/diainfo\/(\d+)\/0"><dl><dt class="(title[^"]*)">([^<]+)/g;
    let sm;
    while ((sm = sideRe.exec(seg)) !== null) {
      shinkansen.push({
        diainfoId: sm[1],
        name: decodeText(sm[3]),
        trouble: sm[2].includes("colTrouble"),
      });
      if (shinkansen.length >= 12) break;
    }
  }

  return { regionName, companies, shinkansen };
}

// 🚃 路線別ページの解析: elmServiceStatus ブロックからステータス・詳細文・掲載時刻を返す。
// 詳細文末尾の「（M月D日 H時M分掲載）」は publishedAt として分離する。
function parseLinePage(html) {
  const m =
    /<div class="elmServiceStatus"><dl><dt><span class="[^"]*"><\/span>([^<]+)<\/dt><dd class="[^"]*"><p>([\s\S]*?)<\/p><\/dd>/.exec(
      html
    );
  if (!m) return null;
  const statusText = decodeText(m[1]);
  let inner = m[2];
  let publishedAt = null;
  const pub = /<span>（([^<]*?)掲載）<\/span>/.exec(inner);
  if (pub) {
    publishedAt = decodeText(pub[1]);
    inner = inner.replace(pub[0], "");
  }
  const detail = decodeText(inner.replace(/<[^>]+>/g, ""));
  return { statusText, detail, publishedAt };
}

// 🌐 取得（タイムアウト付き）。失敗時は例外を投げる（呼び出し側でフォールバックする）。
async function fetchText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": FETCH_UA, Accept: "text/html" },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// ⏱️ メモ: 温かいインスタンス内だけの簡易キャッシュ（旧 densha と同じ考え方）。
// 成功結果は TTL の間そのまま返し、期限切れ後の取得失敗時は前回結果を stale で返す。
const areaMemo = new Map(); // areaId -> { parsed, at, nextTryAt }
const lineMemo = new Map(); // diainfoId -> { detail, at, nextTryAt }

// 🗾 地域ページを取得・解析する。戻り値: { ok, parsed, fetchedAt, stale, error }
async function getAreaParsed(areaId) {
  const now = Date.now();
  const memo = areaMemo.get(areaId);
  if (memo && now - memo.at < MEMO_TTL_MS) {
    return { ok: true, parsed: memo.parsed, fetchedAt: memo.at, stale: false, error: null };
  }
  if (memo && now < memo.nextTryAt) {
    return { ok: true, parsed: memo.parsed, fetchedAt: memo.at, stale: true, error: memo.error || null };
  }
  try {
    const parsed = parseAreaPage(await fetchText(areaUrl(areaId)));
    if (!parsed) throw new Error("parse error");
    areaMemo.set(areaId, { parsed, at: now, nextTryAt: 0, error: null });
    return { ok: true, parsed, fetchedAt: now, stale: false, error: null };
  } catch (e) {
    if (memo) {
      memo.nextTryAt = now + FAIL_BACKOFF_MS;
      memo.error = String(e && e.message ? e.message : e);
      return { ok: true, parsed: memo.parsed, fetchedAt: memo.at, stale: true, error: memo.error };
    }
    return { ok: false, parsed: null, fetchedAt: null, stale: false, error: String(e && e.message ? e.message : e) };
  }
}

// 🚃 路線別ページを取得・解析する（詳細文用）。失敗時は前回結果か null を返す。
async function getLineDetail(diainfoId) {
  const now = Date.now();
  const memo = lineMemo.get(diainfoId);
  if (memo && memo.detail && now - memo.at < MEMO_TTL_MS) return memo.detail;
  if (memo && now < memo.nextTryAt) return memo.detail || null;
  try {
    const parsed = parseLinePage(await fetchText(lineUrl(diainfoId)));
    if (!parsed) throw new Error("parse error");
    const detail = { ...parsed, fetchedAt: now };
    lineMemo.set(diainfoId, { detail, at: now, nextTryAt: 0 });
    return detail;
  } catch (e) {
    lineMemo.set(diainfoId, {
      detail: memo ? memo.detail : null,
      at: memo ? memo.at : 0,
      nextTryAt: now + FAIL_BACKOFF_MS,
    });
    return memo ? memo.detail : null;
  }
}

// 📊 路線オブジェクトの共通形に整える。
// 地域ページでステータス表記のない路線は、路線別ページで「平常運転」と明示されることを
// 実ページで確認済み（2026-11-28、山手線・湘南新宿ライン・東海道本線）のため、
// 平常運転として扱い statusListed: false で区別できるようにする。
function toLine(raw, company) {
  const listed = raw.statusText !== null && raw.statusText !== "";
  return {
    id: raw.diainfoId,
    name: raw.name,
    company: company || null,
    status: listed ? classify(raw.statusText) : "normal",
    statusText: listed ? raw.statusText : "平常運転",
    statusListed: listed,
    detail: null,
    publishedAt: null,
    yahooUrl: lineUrl(raw.diainfoId),
  };
}

function countStatuses(lines) {
  const counts = { total: lines.length, normal: 0, delay: 0, suspended: 0, resumed: 0, other: 0 };
  for (const l of lines) {
    if (counts[l.status] !== undefined) counts[l.status] += 1;
    else counts.other += 1;
  }
  return counts;
}

// 🗾 1地域分の組み立て: 地域ページの全路線＋異常路線の詳細文（上限つき並行取得）。
async function getRegion(slug) {
  const region = REGIONS.find((r) => r.slug === slug);
  if (!region) return null;
  const area = await getAreaParsed(region.areaId);
  const base = {
    slug: region.slug,
    name: region.name,
    areaId: region.areaId,
    yahooUrl: areaUrl(region.areaId),
  };
  if (!area.ok) {
    return { ...base, ok: false, stale: false, fetchedAt: null, error: area.error, companies: [], lines: [], counts: null };
  }

  const companies = area.parsed.companies.map((c) => ({
    name: c.name,
    lines: c.lines.map((l) => toLine(l, c.name)),
  }));
  const lines = companies.flatMap((c) => c.lines);

  // 📝 異常のある路線は路線別ページから詳細文を取る（深刻な順に上限まで）。
  // 詳細が取れた路線は、路線別ページ側の新しいステータス文言で更新する。
  const troubled = lines
    .filter((l) => l.status !== "normal")
    .sort((a, b) => (STATUS_SEVERITY[b.status] || 0) - (STATUS_SEVERITY[a.status] || 0))
    .slice(0, DETAIL_FETCH_CAP);
  await Promise.all(
    troubled.map(async (line) => {
      const d = await getLineDetail(line.id);
      if (!d) return;
      line.detail = d.detail || null;
      line.publishedAt = d.publishedAt || null;
      if (d.statusText) {
        line.statusText = d.statusText;
        line.status = classify(d.statusText);
        line.statusListed = true;
      }
    })
  );

  return {
    ...base,
    ok: true,
    stale: area.stale,
    fetchedAt: new Date(area.fetchedAt).toISOString(),
    error: area.stale ? area.error : null,
    companies,
    lines,
    counts: countStatuses(lines),
  };
}

// 🚅 新幹線10線の組み立て: 各線の路線別ページからステータスと詳細文を取る。
async function getShinkansen() {
  const lines = await Promise.all(
    SHINKANSEN.map(async (def) => {
      const d = await getLineDetail(def.diainfoId);
      const base = {
        id: def.diainfoId,
        slug: def.slug,
        name: def.name,
        company: null,
        yahooUrl: lineUrl(def.diainfoId),
      };
      if (!d) {
        return { ...base, ok: false, status: "unknown", statusText: "取得できませんでした", detail: null, publishedAt: null };
      }
      return {
        ...base,
        ok: true,
        status: classify(d.statusText),
        statusText: d.statusText,
        detail: d.detail || null,
        publishedAt: d.publishedAt || null,
      };
    })
  );
  const fetched = lines
    .map((l) => l.publishedAt)
    .filter(Boolean);
  return {
    ok: lines.some((l) => l.ok),
    lines,
    fetchedAt: new Date().toISOString(),
    publishedNote: fetched.length > 0 ? fetched[0] : null,
  };
}

// 🗾 全国サマリーの組み立て: 8地域分の件数集計＋新幹線の異常有無＋路線検索用インデックス。
// 詳細文は取らない（地域ページの解析だけで済ませ、取得を軽く保つ）。
async function getOverview() {
  const results = await Promise.all(
    REGIONS.map(async (region) => {
      const area = await getAreaParsed(region.areaId);
      if (!area.ok) {
        return {
          region: { slug: region.slug, name: region.name, ok: false, stale: false, fetchedAt: null, error: area.error, counts: null },
          lines: [],
          shinkansen: [],
        };
      }
      const lines = area.parsed.companies.flatMap((c) => c.lines.map((l) => ({ ...toLine(l, c.name), area: region.slug })));
      return {
        region: {
          slug: region.slug,
          name: region.name,
          ok: true,
          stale: area.stale,
          fetchedAt: new Date(area.fetchedAt).toISOString(),
          error: area.stale ? area.error : null,
          counts: countStatuses(lines),
        },
        lines,
        shinkansen: area.parsed.shinkansen,
      };
    })
  );

  const regions = results.map((r) => r.region);
  const index = results.flatMap((r) => r.lines);
  // 🚅 新幹線サイドバーは全地域ページで同一内容のため、取れた地域のものを採用する
  const sideSource = results.find((r) => r.shinkansen && r.shinkansen.length > 0);
  const shinkansen = sideSource
    ? sideSource.shinkansen.map((s) => {
        const def = SHINKANSEN.find((d) => d.diainfoId === s.diainfoId);
        return {
          id: s.diainfoId,
          slug: def ? def.slug : null,
          name: s.name,
          trouble: s.trouble,
          yahooUrl: lineUrl(s.diainfoId),
        };
      })
    : [];

  const totals = { total: 0, normal: 0, delay: 0, suspended: 0, resumed: 0, other: 0 };
  for (const r of regions) {
    if (!r.counts) continue;
    for (const k of Object.keys(totals)) totals[k] += r.counts[k] || 0;
  }

  return {
    ok: regions.some((r) => r.ok),
    fetchedAt: new Date().toISOString(),
    regions,
    totals,
    shinkansen,
    index,
  };
}

function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=60");
  res.end(JSON.stringify(obj));
}

module.exports = {
  REGIONS,
  SHINKANSEN,
  STATUS_SEVERITY,
  classify,
  parseAreaPage,
  parseLinePage,
  getAreaParsed,
  getLineDetail,
  getRegion,
  getShinkansen,
  getOverview,
  sendJson,
  areaUrl,
  lineUrl,
  // 🧪 テスト用: メモを初期化する
  _resetMemo() {
    areaMemo.clear();
    lineMemo.clear();
  },
};
