import { proxyAssistServiceToApi } from "@/lib/assist-service-proxy";

import { getApiBaseUrl } from "@/lib/server/api-base-url";

// 远程协助 Phase B——镜像页零段裸路由(C1 首屏 DOA 的回归钉)。
//
// 定谳链路:iframe 首屏挂 /api/admin/assist/{sid}/service/,Next
// trailingSlash:false 默认 308 剥尾斜杠 → /service;cath-all [...path] 按
// 定义不匹配零段路径 → 404。首屏一发就死。本路由承接剥斜杠后的 /service
// 裸形态,与 [...path]/route.ts 同引 lib/assist-service-proxy.ts 的共享
// 处理器;上游 URL 恒以 /service/ 收尾(裸形态零段也保留尾斜杠),官网
// Go mux 的 {path...} 通配直配 200,不再吃 ServeMux 的 301 归一。
// 全方法导出与 catch-all 同口径(鉴权/方法白名单/点段守卫都在共享体内)。
type RouteContext = { params: Promise<{ sessionId: string }> };

async function proxyAssistService(request: Request, context: RouteContext) {
  const { sessionId } = await context.params;
  let apiBaseUrl: string;
  try {
    apiBaseUrl = getApiBaseUrl();
  } catch (error) {
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : "server misconfiguration" }),
      { status: 500, headers: { "content-type": "application/json" } },
    );
  }
  return proxyAssistServiceToApi(request, { sessionId, segments: [] }, apiBaseUrl);
}

export async function GET(request: Request, context: RouteContext) {
  return proxyAssistService(request, context);
}

export async function HEAD(request: Request, context: RouteContext) {
  return proxyAssistService(request, context);
}

export async function POST(request: Request, context: RouteContext) {
  return proxyAssistService(request, context);
}

export async function PUT(request: Request, context: RouteContext) {
  return proxyAssistService(request, context);
}

export async function PATCH(request: Request, context: RouteContext) {
  return proxyAssistService(request, context);
}

export async function DELETE(request: Request, context: RouteContext) {
  return proxyAssistService(request, context);
}
