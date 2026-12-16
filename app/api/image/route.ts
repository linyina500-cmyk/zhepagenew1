import { NextResponse } from "next/server";
import { fetchPublicUrl } from "../../../lib/shared/fetchPublicUrl";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export async function GET(request: Request) {
  const source = new URL(request.url).searchParams.get("url") || "";
  try {
    const result = await fetchPublicUrl(source, "image");
    if (!result) return NextResponse.json({ error: "无效图片地址" }, { status: 400 });
    const { response } = result;
    const contentType = response.headers.get("content-type") || "";
    if (!response.ok || !contentType.startsWith("image/")) return NextResponse.json({ error: "图片读取失败" }, { status: 502 });
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_IMAGE_BYTES) return NextResponse.json({ error: "图片过大" }, { status: 413 });
    return new NextResponse(buffer, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=86400, s-maxage=604800",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch {
    return NextResponse.json({ error: "图片读取失败" }, { status: 502 });
  }
}
