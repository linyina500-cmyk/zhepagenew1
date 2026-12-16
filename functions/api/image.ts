import { fetchPublicUrl } from "../../lib/shared/fetchPublicUrl";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function json(data: unknown, status = 200) {
  return Response.json(data, { status });
}

export const onRequestGet = async (context: { request: Request }) => {
  const source = new URL(context.request.url).searchParams.get("url") || "";
  try {
    const result = await fetchPublicUrl(source, "image");
    if (!result) return json({ error: "无效图片地址" }, 400);
    const { response } = result;
    const contentType = response.headers.get("content-type") || "";
    if (!response.ok || !contentType.startsWith("image/")) return json({ error: "图片读取失败" }, 502);
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_IMAGE_BYTES) return json({ error: "图片过大" }, 413);
    return new Response(buffer, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=86400, s-maxage=604800",
      },
    });
  } catch {
    return json({ error: "图片读取失败" }, 502);
  }
};
