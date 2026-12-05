import { NextResponse } from "next/server";

import { getApiBaseUrl } from "@/lib/server/api-base-url";

// 远程协助(Phase A)——队列快照代理:浏览器 Bearer → Go backend
// (RequireAdmin)→ 官网 PS 的 admin console REST。纯透传,cache:no-store,
// Go 侧路径无 /api 前缀(对齐 packages/route.ts 形态)。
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

  const includeEnded = new URL(request.url).searchParams.get("include_ended");
  const query = includeEnded ? `?include_ended=${encodeURIComponent(includeEnded)}` : "";

  const upstream = await fetch(`${apiBaseUrl}/admin/assist/sessions${query}`, {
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
