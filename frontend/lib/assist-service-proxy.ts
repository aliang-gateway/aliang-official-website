// 远程协助 Phase B——镜像页流式代理的共享处理器(裸路由与 catch-all 同引)。
//
// 为什么必须有零段裸路由(C1 定谳):浏览器 iframe 首屏挂
// /api/admin/assist/{sessionId}/service(Next trailingSlash:false 默认),
// 带尾斜杠的 /service/ 会被 Next 308 剥斜杠,而 catch-all [...path] 按定义
// 不匹配零段路径 → 首屏必 404(DOA)。因此 /service 段由
// app/api/admin/assist/[sessionId]/service/route.ts(裸,零段)承接,
// /service/* 段由 [...path]/route.ts 承接,两者都调本模块的
// proxyAssistServiceToApi——上游 URL 恒以 /service/ 收尾(裸形态 rest 为空
// 也保留尾斜杠):官网 Go mux 的 {path...} 通配对「带尾斜杠零段」直配 200,
// 「不带尾斜杠零段」会被 ServeMux 301 到带斜杠形态,代理腿一旦透传 301 就
// 是一次无谓往返(还可能落出镜像子树)。
//
// 鉴权:浏览器 iframe(与操作页同源)挂在本子树,scoped cookie
// (assist_svc_{sessionId},由操作页在打开页面 Tab 时铺设,值为既有 admin
// JWT;iframe 子资源请求带不了 Authorization 头,cookie→Bearer 在本跳换装)。
// 链路:
//
//   iframe → 本处理器(流式 new Response(upstream.body))→ Go 流式 handler
//   → PS 流式反代 → 集群内网关(Host 伪装)→ 设备 core /assist/service/*
//   (五段闸)→ 设备本机 dashboard
//
// 四跳全流式施工铁律:逐写即 flush、零硬超时、不缓冲截断。本跳的流式形态照
// app/api/v1/usage/stats 的 new Response(upstream.body) 先例;fetch 必须
// cache:"no-store"(防 Data Cache 缓冲整段响应)、redirect:"manual"(3xx 交
// 回浏览器裁决,追链由各跳 Location 重写保证落回镜像子树)。

// jsonError 本模块统一的小错误响应形态(plain Response,不挂 next/server——
// 保持纯转发,node 测试零 Next 运行时依赖)。
function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

// 请求方向白名单转发头:内容协商类 + 条件请求族(m1:if-none-match /
// if-modified-since / if-unmodified-since 必须透传——浏览器 etag revalidation
// 不透传就退化成每次全量 200,四跳 WAN 链把页面 Tab 的加载时长成倍放大)。
// 浏览器 Authorization/Cookie 与其余自定义头一律不下行(凭据只以服务端
// awt_ 形态在 Go↔PS hop 之间流动)。
const FORWARD_REQUEST_HEADERS = [
  "accept",
  "content-type",
  "range",
  "user-agent",
  "if-none-match",
  "if-modified-since",
  "if-unmodified-since",
] as const;

// 响应方向白名单透传头:显式白名单而非整包透传——Node 侧 fetch(undici)对
// gzip/br 自动解压并摘除 content-encoding,整包透传会带出失配的
// content-length;set-cookie / 帧阻断头(X-Frame-Options/CSP)的剥除主责在
// Go/设备两腿,这里天然不会带上。cache-control 同属 m1:上游的缓存语义必须
// 原样到达浏览器,否则切 Tab 冷加载、镜像资产全部无缓存。
const FORWARD_RESPONSE_HEADERS = [
  "content-type",
  "content-length",
  "accept-ranges",
  "content-range",
  "etag",
  "last-modified",
  "cache-control",
] as const;

export type AssistServiceProxyParams = {
  sessionId: string;
  // 镜像子树内的其余段;裸路由(零段)传 []。
  segments?: string[];
};

// readScopedCookie 读操作页铺设的会话级 scoped cookie(assist_svc_{sessionId}),
// 兜底读 Authorization 头(便于非 iframe 的直连调试与既有 Bearer 形态兼容)。
function readCredential(request: Request, sessionId: string): string {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const wanted = `assist_svc_${sessionId}=`;
  for (const part of cookieHeader.split(";")) {
    const entry = part.trim();
    if (entry.startsWith(wanted)) {
      return decodeURIComponent(entry.slice(wanted.length));
    }
  }
  const bearer = request.headers.get("authorization");
  return bearer ? bearer.replace(/^Bearer\s+/i, "").trim() : "";
}

// rewriteLocation 把上游回传的 Location 重写进 iframe 镜像前缀。三跳各自
// 回不同的挂载形状,逐一重挂:
//   - PS 形状 /api/admin/assist/sessions/{sid}/service/*(PS 反代腿的
//     rewriteAssistLocation 产物)
//   - Go 形状 /admin/assist/sessions/{sid}/service/*(官网 Go mux 自身的
//     301 归一形态,防御性兜住——正常链路 Go 不产 3xx)
//   - 设备形状 /assist/service/*(设备腿重挂形态漏网的兜底)
// 不重写则追链落到官网 origin 的不存在路径、逃出镜像子树。query 原样保留,
// 失败原样返回(代理腿不吞重定向)。
function rewriteLocation(location: string, sessionId: string): string {
  try {
    const parsed = new URL(location, "http://mirror.invalid");
    let path = parsed.pathname;
    const nextMount = `/api/admin/assist/${sessionId}/service`;
    const psMount = `/api/admin/assist/sessions/${sessionId}/service`;
    const goMount = `/admin/assist/sessions/${sessionId}/service`;
    if (path.startsWith(psMount)) {
      path = nextMount + path.slice(psMount.length);
    } else if (path.startsWith(goMount)) {
      path = nextMount + path.slice(goMount.length);
    } else if (path.startsWith("/assist/service")) {
      path = nextMount + path.slice("/assist/service".length);
    } else {
      // 三形状都不命中(绝对外域/未知路径):原样透传——代理腿不吞、不改写
      // 重定向,更不把绝对 Location 拆成裸 path(改写 origin 会造出假同源追链)。
      return location;
    }
    return path + parsed.search;
  } catch {
    return location;
  }
}

// proxyAssistServiceToApi 镜像页流式代理共享体:不做任何 body 解析/缓冲,
// 请求方向只转白名单头,响应方向白名单透传 + Location 重挂。apiBaseUrl 由
// 调用方(路由文件)解析并折算错误——本模块保持纯转发,不触 env/config。
export async function proxyAssistServiceToApi(
  request: Request,
  params: AssistServiceProxyParams,
  apiBaseUrl: string,
): Promise<Response> {
  const { sessionId, segments } = params;
  const method = request.method.toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return jsonError(405, "method not allowed");
  }
  if (!sessionId) {
    return jsonError(400, "missing session id");
  }

  // 点段守卫(与设备腿同防):浏览器解析相对 URL 后不会产出点段,零误杀;
  // 兜人造路径形态进上游后的 cleanPath 301 自拨放大。
  const pathSegments = segments ?? [];
  if (pathSegments.some((segment) => segment === "." || segment === "..")) {
    return jsonError(400, "invalid assist service path");
  }

  const credential = readCredential(request, sessionId);
  if (!credential) {
    // iframe 内 401 → 操作页据此提示重新登录(pageAuthFailed 词条)。
    return jsonError(401, "assist_mirror_unauthorized");
  }

  const headers = new Headers();
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) {
      headers.set(name, value);
    }
  }
  headers.set("Authorization", `Bearer ${credential}`);

  // body 纯流穿(m3):非 GET 直接把 request.body(undici 的 web
  // ReadableStream)交给上游 fetch,duplex:"half" 半双工声明。整段
  // arrayBuffer() 缓冲会把大 POST 堆进 Next 进程内存,失去流式;镜像上传
  // 面没有「先量长再转发」的刚需,content-length 缺席时各跳按 chunked 逐段
  // 透传(Go 腿 ContentLength<0 → 不退化,PS 腿 req.pipe 背压直通)。
  const body: BodyInit | undefined =
    method === "GET" || method === "HEAD" ? undefined : (request.body ?? undefined);
  // duplex 是 undici 对 ReadableStream body 的必填声明,DOM 的 RequestInit
  // 类型还没收编,交叉类型补齐。
  const fetchInit = {
    method,
    headers,
    body,
    cache: "no-store",
    redirect: "manual",
    ...(body ? { duplex: "half" as const } : {}),
  } satisfies RequestInit & { duplex?: "half" };

  // 上游恒以 /service/ 收尾:零段(bare)rest 为空也保留尾斜杠——Go mux 的
  // {path...} 通配只认带尾斜杠的零段(不带斜杠会被 ServeMux 301,代理腿
  // 透传 301 = 无谓往返),见模块头注。
  const query = new URL(request.url).search;
  const rest = pathSegments.map((segment) => encodeURIComponent(segment)).join("/");
  const upstream = await fetch(
    `${apiBaseUrl}/admin/assist/sessions/${encodeURIComponent(sessionId)}/service/${rest}${query}`,
    fetchInit,
  );

  const responseHeaders = new Headers();
  for (const name of FORWARD_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) {
      responseHeaders.set(name, value);
    }
  }
  const location = upstream.headers.get("location");
  if (location) {
    responseHeaders.set("location", rewriteLocation(location, sessionId));
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}
