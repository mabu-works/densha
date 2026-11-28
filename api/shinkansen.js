// 🚅 新幹線の運行情報: /api/shinkansen
// 新幹線10線それぞれの路線別ページから、ステータスと詳細文を返す。
const { getShinkansen, sendJson } = require("./_yahoo");

module.exports = async (req, res) => {
  try {
    const result = await getShinkansen();
    sendJson(res, 200, result);
  } catch (e) {
    sendJson(res, 500, { ok: false, error: "internal error" });
  }
};
