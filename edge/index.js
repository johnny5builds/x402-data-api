// Edge proxy: gives the API a non-ephemeral hostname (the origin is a tailnet funnel).
const ORIGIN = "https://desktop-ngod2vj.tail76f3df.ts.net:8443";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const target = new URL(ORIGIN);
    target.pathname = url.pathname;
    target.search = url.search;

    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.set("x-forwarded-host", url.host);
    headers.set("x-public-host", url.host);
    headers.set("x-forwarded-proto", "https");

    const init = {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      redirect: "manual",
    };
    const res = await fetch(target.toString(), init);
    const out = new Response(res.body, res);
    out.headers.set("x-served-by", "johnny5-edge");
    return out;
  },
};
