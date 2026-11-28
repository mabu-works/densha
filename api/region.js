// 🗾 地域別の運行情報: /api/region?area=<slug>
// Yahoo!路線情報の地域ページから、その地域の全路線のステータスを返す。
// 異常のある路線には路線別ページから取得した詳細文も付ける。
const { getRegion, sendJson } = require("./_yahoo");

module.exports = async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const slug = url.searchParams.get("area") || "";
    const region = await getRegion(slug);
    if (!region) {
      sendJson(res, 400, { ok: false, error: "unknown area: " + slug });
      return;
    }
    sendJson(res, 200, region);
  } catch (e) {
    sendJson(res, 500, { ok: false, error: "internal error" });
  }
};
