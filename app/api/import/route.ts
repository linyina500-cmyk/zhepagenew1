import { NextResponse } from "next/server";
import { fetchPublicUrl } from "../../../lib/shared/fetchPublicUrl";

const MAX_HTML_BYTES = 6 * 1024 * 1024;

export async function POST(request: Request) {
  try {
    const body = await request.json() as { url?: string };
    const result = await fetchPublicUrl(body.url, "html");
    if (!result) return NextResponse.json({ error: "请输入有效的公开文章地址" }, { status: 400 });
    const { response, finalUrl } = result;
    if (!response.ok) return NextResponse.json({ error: `文章站点返回 ${response.status}` }, { status: 502 });
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) return NextResponse.json({ error: "这个地址不是可识别的网页文章" }, { status: 415 });
    const html = await response.text();
    if (new TextEncoder().encode(html).byteLength > MAX_HTML_BYTES) return NextResponse.json({ error: "文章内容过大，请改用 HTML 粘贴" }, { status: 413 });
    return NextResponse.json({ html, finalUrl });
  } catch {
    return NextResponse.json({ error: "暂时无法读取该文章，请尝试粘贴 HTML" }, { status: 502 });
  }
}
