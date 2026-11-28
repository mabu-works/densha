// 🗾 全国サマリー: /api/overview
// 8地域の運行状況の件数集計、新幹線の異常有無、路線検索用インデックスを返す。
const { getOverview, sendJson } = require("./_yahoo");

module.exports = async (req, res) => {
  try {
    const result = await getOverview();
    sendJson(res, 200, result);
  } catch (e) {
    sendJson(res, 500, { ok: false, error: "internal error" });
  }
};
