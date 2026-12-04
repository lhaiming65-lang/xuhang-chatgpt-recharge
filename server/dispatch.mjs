const routeAliases = {
  "/": "/index.html", "/admin": "/admin.html", "/admin/": "/admin.html",
  "/supplier": "/supplier.html", "/supplier/": "/supplier.html"
};
const contentTypes = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8", svg: "image/svg+xml"
};

export async function dispatch(request, env, api, assets) {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/")) {
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return new Response(null, { status: 403 });
    try {
      const response = await api(request, env);
      response.headers.set("Cache-Control", "no-store");
      response.headers.set("X-Content-Type-Options", "nosniff");
      return response;
    } catch {
      return Response.json({ error: "服务暂时不可用，请稍后重试。" }, {
        status: 503, headers: { "Cache-Control": "no-store" }
      });
    }
  }
  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const path = Object.hasOwn(routeAliases, url.pathname) ? routeAliases[url.pathname] : url.pathname;
  if (!Object.hasOwn(assets, path)) return new Response("页面不存在", { status: 404 });
  const ext = path.split(".").pop();
  const headers = {
    "Content-Type": contentTypes[ext],
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; form-action 'self'; base-uri 'none'; object-src 'none'",
    "Cache-Control": "no-cache",
    "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff"
  };
  return new Response(request.method === "HEAD" ? null : assets[path], { headers });
}
