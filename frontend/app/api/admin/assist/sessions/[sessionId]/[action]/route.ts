import { NextResponse } from "next/server";

import { getApiBaseUrl } from "@/lib/server/api-base-url";

// 协助会话生命周期动作代理(approve / reject / end)。
// action 走白名单,防止任意路径段被透传到上游;admin_email 由 Go backend
// 依据已认证管理员注入,这里只透传 body 原文。
const ASSIST_SESSION_ACTIONS = new Set(["approve", "reject", "end"]);

type RouteContext = { params: Promise<{ sessionId: string; action: string }> };

export async function POST(request: Request, context: RouteContext) {
  const { sessionId, action } = await context.params;
  if (!ASSIST_SESSION_ACTIONS.has(action)) {
    return NextResponse.json({ error: "unsupported assist session action" }, { status: 400 });
  }

  let apiBaseUrl: string;
  try {
    apiBaseUrl = getApiBaseUrl();
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "server misconfiguration" },
      { status: 500 },
    );
  }

  const requestBody = await request.text();
  const upstream = await fetch(
    `${apiBaseUrl}/admin/assist/sessions/${encodeURIComponent(sessionId)}/${action}`,
    {
      method: "POST",
      headers: {
        "content-type": request.headers.get("content-type") ?? "application/json",
        accept: request.headers.get("accept") ?? "application/json",
        Authorization: request.headers.get("Authorization") ?? "",
      },
      body: requestBody,
      cache: "no-store",
    },
  );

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
