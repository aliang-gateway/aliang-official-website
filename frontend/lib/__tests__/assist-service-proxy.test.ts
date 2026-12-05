import { afterEach, describe, expect, it, vi } from "vitest";

import { proxyAssistServiceToApi } from "@/lib/assist-service-proxy";

// 镜像页流式代理共享体的契约钉(裸路由 + catch-all 同引):
//   C1:零段裸请求必须转发到带尾斜杠的 /service/ 挂载——官网 Go mux 的
//       {path...} 通配对「带尾斜杠零段」直配 200,「不带尾斜杠」会被
//       ServeMux 301,首屏一发就死/吃无谓 301 都在此钉住;
//   m1:条件请求族(if-none-match/if-modified-since/if-unmodified-since)
//       逐字透传,cache-control 响应头原样回到浏览器;
//   m3:非 GET 纯流穿(request.body 直传 + duplex half),不整段 arrayBuffer
//       缓冲;凭据只认 scoped cookie/Bearer,浏览器 Cookie 头绝不下行;
//   重挂:三跳 Location 形状(PS/Go/设备)全部重挂回 iframe 镜像前缀。

const API_BASE = "http://backend.test";
const SESSION_ID = "assist-9f2";

type FetchCall = { url: string; init: RequestInit };

function stubFetch(response: Response): { calls: FetchCall[]; restore: () => void } {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, restore: () => vi.unstubAllGlobals() };
}

function mirrorRequest(url: string, init?: RequestInit): Request {
  return new Request(`https://www.aliang.one${url}`, init);
}

function cookieFor(sessionId: string): string {
  return `assist_svc_${sessionId}=${encodeURIComponent("jwt-browser-token")}`;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("proxyAssistServiceToApi — 零段裸路由(C1 首屏 DOA 回归钉)", () => {
  it("零段请求转发到带尾斜杠的 /service/(Go mux 直配 200,不吃 301)", async () => {
    const stub = stubFetch(new Response("<html><body>mirror</body></html>", { status: 200 }));
    const response = await proxyAssistServiceToApi(
      mirrorRequest(`/api/admin/assist/${SESSION_ID}/service`, {
        headers: { cookie: cookieFor(SESSION_ID) },
      }),
      { sessionId: SESSION_ID, segments: [] },
      API_BASE,
    );
    expect(response.status).toBe(200);
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0].url).toBe(`${API_BASE}/admin/assist/sessions/${SESSION_ID}/service/`);
  });

  it("多段请求逐段转发,query 原样保留", async () => {
    const stub = stubFetch(new Response("{}", { status: 200 }));
    await proxyAssistServiceToApi(
      mirrorRequest(`/api/admin/assist/${SESSION_ID}/service/assets/app.js?v=2`, {
        headers: { cookie: cookieFor(SESSION_ID) },
      }),
      { sessionId: SESSION_ID, segments: ["assets", "app.js"] },
      API_BASE,
    );
    expect(stub.calls[0].url).toBe(
      `${API_BASE}/admin/assist/sessions/${SESSION_ID}/service/assets/app.js?v=2`,
    );
  });

  it("上游 3xx 原样透传(redirect: manual),不代理腿内跟随", async () => {
    const stub = stubFetch(
      new Response(null, {
        status: 302,
        headers: { location: `${API_BASE}/admin/assist/sessions/${SESSION_ID}/service/login` },
      }),
    );
    const response = await proxyAssistServiceToApi(
      mirrorRequest(`/api/admin/assist/${SESSION_ID}/service`, {
        headers: { cookie: cookieFor(SESSION_ID) },
      }),
      { sessionId: SESSION_ID, segments: [] },
      API_BASE,
    );
    expect(response.status).toBe(302);
    expect(stub.calls[0].init.redirect).toBe("manual");
    expect(stub.calls[0].init.cache).toBe("no-store");
  });
});

describe("proxyAssistServiceToApi — 条件请求与缓存语义(m1)", () => {
  it("if-none-match / if-modified-since / if-unmodified-since 逐字透传", async () => {
    const stub = stubFetch(new Response(null, { status: 304 }));
    const response = await proxyAssistServiceToApi(
      mirrorRequest(`/api/admin/assist/${SESSION_ID}/service/assets/app.css`, {
        headers: {
          cookie: cookieFor(SESSION_ID),
          "if-none-match": '"etag-1"',
          "if-modified-since": "Thu, 04 Dec 2026 00:00:00 GMT",
          "if-unmodified-since": "Thu, 04 Dec 2026 12:00:00 GMT",
        },
      }),
      { sessionId: SESSION_ID, segments: ["assets", "app.css"] },
      API_BASE,
    );
    expect(response.status).toBe(304);
    const upstreamHeaders = stub.calls[0].init.headers as Headers;
    expect(upstreamHeaders.get("if-none-match")).toBe('"etag-1"');
    expect(upstreamHeaders.get("if-modified-since")).toBe("Thu, 04 Dec 2026 00:00:00 GMT");
    expect(upstreamHeaders.get("if-unmodified-since")).toBe("Thu, 04 Dec 2026 12:00:00 GMT");
    // 浏览器 Cookie 只用于本跳换装,绝不下行。
    expect(upstreamHeaders.get("cookie")).toBeNull();
    expect(upstreamHeaders.get("authorization")).toBe("Bearer jwt-browser-token");
  });

  it("上游 cache-control 原样回到浏览器(切 Tab 不再冷加载)", async () => {
    stubFetch(
      new Response("<html></html>", {
        status: 200,
        headers: { "cache-control": "public, max-age=60", etag: '"etag-9"' },
      }),
    );
    const response = await proxyAssistServiceToApi(
      mirrorRequest(`/api/admin/assist/${SESSION_ID}/service`, {
        headers: { cookie: cookieFor(SESSION_ID) },
      }),
      { sessionId: SESSION_ID, segments: [] },
      API_BASE,
    );
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    expect(response.headers.get("etag")).toBe('"etag-9"');
  });
});

describe("proxyAssistServiceToApi — body 流穿(m3)", () => {
  it("非 GET 把 request.body 直传上游(duplex half),不整段缓冲", async () => {
    const stub = stubFetch(new Response("{}", { status: 200 }));
    const payload = JSON.stringify({ action: "save", value: "中文" });
    const request = mirrorRequest(`/api/admin/assist/${SESSION_ID}/service/api/config`, {
      method: "POST",
      body: payload,
      headers: { cookie: cookieFor(SESSION_ID), "content-type": "application/json" },
    });
    expect(request.body).toBeInstanceOf(ReadableStream);
    const response = await proxyAssistServiceToApi(
      request,
      { sessionId: SESSION_ID, segments: ["api", "config"] },
      API_BASE,
    );
    expect(response.status).toBe(200);
    const init = stub.calls[0].init as RequestInit & { duplex?: "half" };
    expect(init.body).toBe(request.body);
    expect(init.duplex).toBe("half");
  });

  it("GET/HEAD 不携带 body", async () => {
    const stub = stubFetch(new Response("ok", { status: 200 }));
    await proxyAssistServiceToApi(
      mirrorRequest(`/api/admin/assist/${SESSION_ID}/service`, {
        method: "HEAD",
        headers: { cookie: cookieFor(SESSION_ID) },
      }),
      { sessionId: SESSION_ID, segments: [] },
      API_BASE,
    );
    expect(stub.calls[0].init.method).toBe("HEAD");
    expect(stub.calls[0].init.body).toBeUndefined();
  });
});

describe("proxyAssistServiceToApi — 鉴权与守卫", () => {
  it("缺凭据(无 scoped cookie/Bearer)回 401 assist_mirror_unauthorized", async () => {
    const stub = stubFetch(new Response("{}", { status: 200 }));
    const response = await proxyAssistServiceToApi(
      mirrorRequest(`/api/admin/assist/${SESSION_ID}/service`),
      { sessionId: SESSION_ID, segments: [] },
      API_BASE,
    );
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "assist_mirror_unauthorized" });
    expect(stub.calls).toHaveLength(0);
  });

  it("点段路径 400,零上游调用", async () => {
    const stub = stubFetch(new Response("{}", { status: 200 }));
    const response = await proxyAssistServiceToApi(
      mirrorRequest(`/api/admin/assist/${SESSION_ID}/service/a/../secret`, {
        headers: { cookie: cookieFor(SESSION_ID) },
      }),
      { sessionId: SESSION_ID, segments: ["a", "..", "secret"] },
      API_BASE,
    );
    expect(response.status).toBe(400);
    expect(stub.calls).toHaveLength(0);
  });

  it("TRACE 405;Bearer 头兜底鉴权可用", async () => {
    const stub = stubFetch(new Response("{}", { status: 200 }));
    // undici 拒绝构造 TRACE Request,方法闸判形用最小 duck-type 即可(405
    // 在读 headers 之前短路)。
    const blocked = await proxyAssistServiceToApi(
      {
        method: "TRACE",
        headers: new Headers({ cookie: cookieFor(SESSION_ID) }),
      } as unknown as Request,
      { sessionId: SESSION_ID, segments: [] },
      API_BASE,
    );
    expect(blocked.status).toBe(405);

    const ok = await proxyAssistServiceToApi(
      mirrorRequest(`/api/admin/assist/${SESSION_ID}/service`, {
        headers: { authorization: "Bearer jwt-browser-token" },
      }),
      { sessionId: SESSION_ID, segments: [] },
      API_BASE,
    );
    expect(ok.status).toBe(200);
    // TRACE 被 405 短路,上游唯一一次调用来自 Bearer 兜底形态。
    expect(stub.calls).toHaveLength(1);
    expect((stub.calls[0].init.headers as Headers).get("authorization")).toBe(
      "Bearer jwt-browser-token",
    );
  });
});

describe("proxyAssistServiceToApi — Location 三形状重挂", () => {
  const cases: Array<[string, string, string]> = [
    [
      "PS 形状",
      `/api/admin/assist/sessions/${SESSION_ID}/service/login?next=1`,
      `/api/admin/assist/${SESSION_ID}/service/login?next=1`,
    ],
    [
      "Go 形状",
      `/admin/assist/sessions/${SESSION_ID}/service/`,
      `/api/admin/assist/${SESSION_ID}/service/`,
    ],
    [
      "设备形状",
      "/assist/service/settings",
      `/api/admin/assist/${SESSION_ID}/service/settings`,
    ],
  ];
  for (const [label, upstreamLocation, expected] of cases) {
    it(`${label} 重挂回 iframe 镜像前缀(${upstreamLocation})`, async () => {
      stubFetch(new Response(null, { status: 302, headers: { location: upstreamLocation } }));
      const response = await proxyAssistServiceToApi(
        mirrorRequest(`/api/admin/assist/${SESSION_ID}/service`, {
          headers: { cookie: cookieFor(SESSION_ID) },
        }),
        { sessionId: SESSION_ID, segments: [] },
        API_BASE,
      );
      expect(response.headers.get("location")).toBe(expected);
    });
  }

  it("绝对 Location 与未知前缀原样透传(代理腿不吞重定向)", async () => {
    stubFetch(
      new Response(null, {
        status: 302,
        headers: { location: "https://elsewhere.example/destination" },
      }),
    );
    const response = await proxyAssistServiceToApi(
      mirrorRequest(`/api/admin/assist/${SESSION_ID}/service`, {
        headers: { cookie: cookieFor(SESSION_ID) },
      }),
      { sessionId: SESSION_ID, segments: [] },
      API_BASE,
    );
    expect(response.headers.get("location")).toBe("https://elsewhere.example/destination");
  });
});
