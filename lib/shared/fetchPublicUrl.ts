const headers = {
  image: { "User-Agent": "Mozilla/5.0", Accept: "image/*" },
  html: {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/138 Safari/537.36",
    Accept: "text/html,application/xhtml+xml",
  },
};

function isPublicHttpUrl(value: string) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return false;
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.includes(":") || host === "0.0.0.0" || host === "127.0.0.1") return false;
    if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

// Only an invalid initial URL maps to 400. Redirect failures are upstream errors.
export async function fetchPublicUrl(initialUrl: string | undefined, kind: "image" | "html") {
  if (!initialUrl || !isPublicHttpUrl(initialUrl)) return null;

  let currentUrl = initialUrl;
  for (let redirect = 0; redirect <= 4; redirect += 1) {
    const response = await fetch(currentUrl, { redirect: "manual", headers: headers[kind] });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error("无效跳转");
      const nextUrl = new URL(location, currentUrl).href;
      if (!isPublicHttpUrl(nextUrl)) throw new Error("不安全跳转");
      currentUrl = nextUrl;
      continue;
    }
    return { response, finalUrl: currentUrl };
  }
  throw new Error("跳转次数过多");
}
