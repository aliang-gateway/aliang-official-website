import { proxyAssistServiceToApi } from "@/lib/assist-service-proxy";

import { getApiBaseUrl } from "@/lib/server/api-base-url";

// 远程协助 Phase B——镜像页 /service/* 多段路径的 catch-all 入口。处理器
// 主体在 lib/assist-service-proxy.ts(与零段裸路由同引,见该模块头注的
// C1 定谳与流式铁律);本文件只做参数解包 + apiBaseUrl 解析。
type RouteContext = { params: Promise<{ sessionId: string; path?: string[] }> };

async function proxyAssistService(request: Request, context: RouteContext) {
  const { sessionId, path } = await context.params;
  let apiBaseUrl: string;
  try {
    apiBaseUrl = getApiBaseUrl();
  } catch (error) {
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : "server misconfiguration" }),
      { status: 500, headers: { "content-type": "application/json" } },
    );
  }
  return proxyAssistServiceToApi(request, { sessionId, segments: path ?? [] }, apiBaseUrl);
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
