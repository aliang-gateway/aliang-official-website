import { NextResponse } from "next/server";

import { getApiBaseUrl } from "@/lib/server/api-base-url";

// 协助操作页终端流凭据代理:由 Go backend 提供 assist 代理面共用的一枚
// awt_ 管理会话(服务端缓存复用到临期——剩余不足 5 分钟才重铸,不是每请求
// 现铸)并回传 { ps_ws_base_url, token, expires_at },浏览器据此直连手机
// 服务端 /ws/admin。前端不落盘。
export async function GET(request: Request) {
  let apiBaseUrl: string;
  try {
    apiBaseUrl = getApiBaseUrl();
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "server misconfiguration" },
      { status: 500 },
    );
  }

  const upstream = await fetch(`${apiBaseUrl}/admin/assist/session-token`, {
    method: "GET",
    headers: {
      accept: request.headers.get("accept") ?? "application/json",
      Authorization: request.headers.get("Authorization") ?? "",
    },
    cache: "no-store",
  });

  try {
    const payload = await upstream.json();
    return NextResponse.json(payload, { status: upstream.status });
  } catch {
    return NextResponse.json(
      { error: "invalid json response from upstream" },
      { status: 502 },
    );
  }
}
