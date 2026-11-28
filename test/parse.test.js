// 🧪 Yahoo!路線情報パーサの単体テスト。
// フィクスチャは 2026-11-28 に実際の Yahoo!路線情報ページから取得した HTML
// （line-suspended.html のみ、実ページの elmServiceStatus ブロックの文言を
// 運転見合わせに差し替えた合成フィクスチャ）。
// ネットワークにはアクセスしない（取得系のテストは fetch を差し替える）。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const lib = require("../api/_yahoo");

function fixture(name) {
  return fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");
}

test("classify: ステータス文言の分類", () => {
  assert.equal(lib.classify("平常運転"), "normal");
  assert.equal(lib.classify("列車遅延"), "delay");
  assert.equal(lib.classify("ダイヤ乱れ"), "delay");
  assert.equal(lib.classify("運転見合わせ"), "suspended");
  assert.equal(lib.classify("一部運休"), "suspended");
  assert.equal(lib.classify("運休"), "suspended");
  assert.equal(lib.classify("運転再開"), "resumed");
  assert.equal(lib.classify("その他"), "other");
  assert.equal(lib.classify(""), "unknown");
  assert.equal(lib.classify(null), "unknown");
});

test("parseAreaPage: 関東（実ページ）の会社・路線・ステータス", () => {
  const parsed = lib.parseAreaPage(fixture("area-kanto.html"));
  assert.ok(parsed);
  assert.equal(parsed.regionName, "関東");

  const jr = parsed.companies.find((c) => c.name === "JR東日本");
  assert.ok(jr, "JR東日本セクションがある");

  const takasaki = jr.lines.find((l) => l.name === "高崎線");
  assert.equal(takasaki.diainfoId, "48");
  assert.equal(takasaki.statusText, "列車遅延");
  assert.equal(lib.classify(takasaki.statusText), "delay");

  // 📝 ステータス表記のない路線は statusText: null（平常運転として扱う根拠は DESIGN.md）
  const yamanote = jr.lines.find((l) => l.name === "山手線");
  assert.equal(yamanote.statusText, null);

  const keihin = jr.lines.find((l) => l.name === "京浜東北根岸線");
  assert.equal(keihin.statusText, "平常運転");

  // 📝 先頭の「現在運行情報のある路線」セクションは重複として読み飛ばすため、
  // 高崎線は会社セクションに1回だけ現れる
  const all = parsed.companies.flatMap((c) => c.lines);
  assert.equal(all.filter((l) => l.name === "高崎線").length, 1);
  assert.ok(all.length >= 140, `関東の路線数: ${all.length}`);
});

test("parseAreaPage: 関東（実ページ）の新幹線サイドバー", () => {
  const parsed = lib.parseAreaPage(fixture("area-kanto.html"));
  assert.equal(parsed.shinkansen.length, 10);
  const sanyo = parsed.shinkansen.find((s) => s.name === "山陽新幹線");
  assert.equal(sanyo.diainfoId, "8");
  assert.equal(sanyo.trouble, true); // フィクスチャ取得時点では異常あり
  const tokaido = parsed.shinkansen.find((s) => s.name === "東海道新幹線");
  assert.equal(tokaido.trouble, false);
});

test("parseAreaPage: 北海道（実ページ）", () => {
  const parsed = lib.parseAreaPage(fixture("area-hokkaido.html"));
  assert.ok(parsed);
  assert.equal(parsed.regionName, "北海道");
  assert.ok(parsed.companies.length >= 3);
  assert.equal(parsed.shinkansen.length, 10);
});

test("parseAreaPage: 壊れた HTML は null", () => {
  assert.equal(lib.parseAreaPage("<html><body>hello</body></html>"), null);
  assert.equal(lib.parseAreaPage(""), null);
});

test("parseLinePage: 遅延（実ページ・高崎線）", () => {
  const parsed = lib.parseLinePage(fixture("line-takasaki-delay.html"));
  assert.equal(parsed.statusText, "列車遅延");
  assert.equal(lib.classify(parsed.statusText), "delay");
  assert.ok(parsed.detail.includes("線路内点検"));
  assert.equal(parsed.publishedAt, "11月28日 15時10分");
});

test("parseLinePage: 平常運転（実ページ・山手線）", () => {
  const parsed = lib.parseLinePage(fixture("line-yamanote-normal.html"));
  assert.equal(parsed.statusText, "平常運転");
  assert.equal(lib.classify(parsed.statusText), "normal");
  assert.ok(parsed.detail.includes("情報はありません"));
  assert.equal(parsed.publishedAt, null);
});

test("parseLinePage: その他（実ページ・山陽新幹線）", () => {
  const parsed = lib.parseLinePage(fixture("line-sanyo-other.html"));
  assert.equal(parsed.statusText, "その他");
  assert.equal(lib.classify(parsed.statusText), "other");
  assert.ok(parsed.detail.includes("地震災害"));
  assert.equal(parsed.publishedAt, "11月28日 5時0分");
});

test("parseLinePage: 運転見合わせ（合成フィクスチャ）", () => {
  const parsed = lib.parseLinePage(fixture("line-suspended.html"));
  assert.equal(parsed.statusText, "運転見合わせ");
  assert.equal(lib.classify(parsed.statusText), "suspended");
  assert.ok(parsed.detail.includes("運転を見合わせています"));
});

test("parseLinePage: 壊れた HTML は null", () => {
  assert.equal(lib.parseLinePage("<html></html>"), null);
});

// 🌐 ここから取得系（fetch をフィクスチャ応答に差し替える）
function stubFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => {
    globalThis.fetch = original;
  };
}

function htmlResponse(html) {
  return { ok: true, status: 200, text: async () => html };
}

test("getRegion: 取得できれば異常路線に詳細文が付く", async () => {
  lib._resetMemo();
  const restore = stubFetch(async (url) => {
    if (url.includes("/diainfo/area/")) return htmlResponse(fixture("area-kanto.html"));
    if (url.includes("/diainfo/48/0")) return htmlResponse(fixture("line-takasaki-delay.html"));
    return htmlResponse(fixture("line-yamanote-normal.html"));
  });
  try {
    const region = await lib.getRegion("kanto");
    assert.equal(region.ok, true);
    assert.equal(region.stale, false);
    assert.equal(region.counts.total, region.lines.length);
    assert.ok(region.counts.delay >= 1);
    const takasaki = region.lines.find((l) => l.name === "高崎線");
    assert.equal(takasaki.status, "delay");
    assert.ok(takasaki.detail.includes("線路内点検"));
    assert.equal(takasaki.publishedAt, "11月28日 15時10分");
    const yamanote = region.lines.find((l) => l.name === "山手線");
    assert.equal(yamanote.status, "normal");
    assert.equal(yamanote.statusText, "平常運転");
    assert.equal(yamanote.statusListed, false);
  } finally {
    restore();
    lib._resetMemo();
  }
});

test("getRegion: 未知の slug は null、初回取得失敗は ok: false", async () => {
  lib._resetMemo();
  assert.equal(await lib.getRegion("nowhere"), null);
  const restore = stubFetch(async () => {
    throw new Error("network down");
  });
  try {
    const region = await lib.getRegion("kanto");
    assert.equal(region.ok, false);
    assert.equal(region.lines.length, 0);
  } finally {
    restore();
    lib._resetMemo();
  }
});

test("getRegion: 取得成功後はメモが効き、再取得失敗でも前回結果を返す", async () => {
  lib._resetMemo();
  let calls = 0;
  const restore = stubFetch(async (url) => {
    calls += 1;
    if (calls <= 1) return htmlResponse(fixture("area-kanto.html"));
    throw new Error("network down");
  });
  try {
    const first = await lib.getRegion("kanto");
    assert.equal(first.ok, true);
    const second = await lib.getRegion("kanto"); // メモ内なので再取得しない
    assert.equal(second.ok, true);
    assert.equal(second.counts.total, first.counts.total);
  } finally {
    restore();
    lib._resetMemo();
  }
});

test("getShinkansen: 10線分が組み立てられる", async () => {
  lib._resetMemo();
  const restore = stubFetch(async () => htmlResponse(fixture("line-sanyo-other.html")));
  try {
    const result = await lib.getShinkansen();
    assert.equal(result.ok, true);
    assert.equal(result.lines.length, 10);
    assert.equal(result.lines[0].name, "北海道新幹線");
    assert.equal(result.lines[7].name, "山陽新幹線");
    assert.equal(result.lines[7].status, "other");
  } finally {
    restore();
    lib._resetMemo();
  }
});

test("getOverview: 8地域の集計と検索インデックス", async () => {
  lib._resetMemo();
  const restore = stubFetch(async () => htmlResponse(fixture("area-kanto.html")));
  try {
    const result = await lib.getOverview();
    assert.equal(result.ok, true);
    assert.equal(result.regions.length, 8);
    assert.ok(result.totals.total > 0);
    assert.equal(result.index.length, result.totals.total);
    assert.equal(result.shinkansen.length, 10);
    const hit = result.index.find((l) => l.name === "高崎線" && l.area === "kanto");
    assert.ok(hit);
    assert.equal(hit.status, "delay");
  } finally {
    restore();
    lib._resetMemo();
  }
});
