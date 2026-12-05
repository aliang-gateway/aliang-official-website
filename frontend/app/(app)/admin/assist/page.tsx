"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { describeAssistError } from "@/lib/assist-result-codes";

const SESSION_TOKEN_STORAGE_KEY = "session_token";

// 设备侧权威的协助会话镜像(snake_case 对齐手机服务端公开形态)。
type AssistSession = {
  session_id: string;
  device_id: string;
  user_id?: string | number;
  device_name?: string;
  message?: string;
  state: string;
  end_reason?: string;
  requested_at?: string;
  active_at?: string;
  ended_at?: string;
  approved_by?: string;
};

type AssistSessionsResponse = {
  sessions?: AssistSession[];
  error?: string;
};

type SessionTokenResponse = {
  ps_ws_base_url?: string;
  token?: string;
  expires_at?: string;
  error?: string;
};

function formatTime(value?: string) {
  if (!value) return "--";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString();
}

// PS 结果码词表走 lib/assist-result-codes;这里只注入翻译函数与兜底文案。
function describeActionError(t: ReturnType<typeof useTranslations>, fallback: string, raw?: string) {
  return describeAssistError((key) => t(key), fallback, raw);
}

export default function AdminAssistQueuePage() {
  const t = useTranslations("assist");

  const [sessions, setSessions] = useState<AssistSession[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [wsLive, setWsLive] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const tokenRef = useRef<{ baseUrl: string; token: string } | null>(null);

  const loadSessions = useCallback(async (showSpinner: boolean) => {
    const sessionToken = localStorage.getItem(SESSION_TOKEN_STORAGE_KEY) ?? "";
    if (!sessionToken) {
      setError("Missing session token. Please login first.");
      setIsLoading(false);
      return;
    }
    if (showSpinner) setIsRefreshing(true);
    try {
      const response = await fetch("/api/admin/assist/sessions", {
        method: "GET",
        headers: { accept: "application/json", Authorization: `Bearer ${sessionToken}` },
        cache: "no-store",
      });
      const payload = (await response.json()) as AssistSessionsResponse;
      if (!response.ok) {
        throw new Error(describeAssistError((key) => t(key), t("loadFailed"), payload.error));
      }
      setSessions(Array.isArray(payload.sessions) ? payload.sessions : []);
      setError(null);
    } catch (fetchError) {
      setError(fetchError instanceof Error ? fetchError.message : t("loadFailed"));
    } finally {
      setIsLoading(false);
      if (showSpinner) setIsRefreshing(false);
    }
  }, [t]);

  const postSessionAction = useCallback(
    async (sessionId: string, action: "approve" | "reject") => {
      const sessionToken = localStorage.getItem(SESSION_TOKEN_STORAGE_KEY) ?? "";
      if (!sessionToken) return;
      setBusyId(sessionId);
      try {
        const response = await fetch(`/api/admin/assist/sessions/${encodeURIComponent(sessionId)}/${action}`, {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json", Authorization: `Bearer ${sessionToken}` },
          body: JSON.stringify({}),
          cache: "no-store",
        });
        const payload = (await response.json()) as { session?: AssistSession; error?: string };
        if (!response.ok) {
          throw new Error(describeActionError(t, t("approveFailed"), payload.error));
        }
        await loadSessions(false);
      } catch (actionError) {
        setError(actionError instanceof Error ? actionError.message : t("approveFailed"));
      } finally {
        setBusyId(null);
      }
    },
    [loadSessions, t],
  );

  // 从 Go backend 取 assist 面共用的 awt_ 凭据(服务端缓存复用到临期,临期才
  // 重铸);失效(1008)后置空,下次重连重取。
  const fetchChannelToken = useCallback(async (): Promise<{ baseUrl: string; token: string } | null> => {
    if (tokenRef.current) return tokenRef.current;
    const sessionToken = localStorage.getItem(SESSION_TOKEN_STORAGE_KEY) ?? "";
    if (!sessionToken) return null;
    try {
      const response = await fetch("/api/admin/assist/session-token", {
        method: "GET",
        headers: { accept: "application/json", Authorization: `Bearer ${sessionToken}` },
        cache: "no-store",
      });
      const payload = (await response.json()) as SessionTokenResponse;
      if (!response.ok || !payload.ps_ws_base_url || !payload.token) {
        throw new Error(payload.error ?? "Failed to fetch assist channel token");
      }
      const entry = { baseUrl: payload.ps_ws_base_url, token: payload.token };
      tokenRef.current = entry;
      return entry;
    } catch {
      return null;
    }
  }, []);

  // 队列信令:浏览器直连手机服务端既有 /ws/admin,queue 模式订阅。
  // 断线 1.5s 重连;连接不在位时由下方 10s 轮询兜底。
  useEffect(() => {
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = async () => {
      const entry = await fetchChannelToken();
      if (disposed) return;
      if (!entry) {
        reconnectTimer = setTimeout(() => void connect(), 3000);
        return;
      }
      // PS 公开 WS 基址(构建期烘焙)优先——session-token 返回的可能是集群内
      // service DNS,浏览器解析不了(Phase A 评审遗留的部署形态坑)。
      const configuredBase = process.env.NEXT_PUBLIC_PS_WS_BASE;
      const wsBase = (configuredBase || entry.baseUrl).replace(/^http/, "ws");
      let socket: WebSocket;
      try {
        socket = new WebSocket(`${wsBase}/ws/admin?token=${encodeURIComponent(entry.token)}`);
      } catch {
        reconnectTimer = setTimeout(() => void connect(), 1500);
        return;
      }
      wsRef.current = socket;
      socket.addEventListener("open", () => {
        if (wsRef.current !== socket) return;
        setWsLive(true);
        socket.send(JSON.stringify({ type: "assist.subscribe" }));
        // 重连成功即补一拍快照:断连窗口内漏掉的 assist.session.* 帧在这里
        // 兜住(PS 侧另有 queue 订阅快照兜底,双保险)。
        void loadSessions(false);
      });
      socket.addEventListener("message", (event) => {
        if (wsRef.current !== socket) return;
        try {
          const message = JSON.parse(String(event.data)) as { type?: string };
          if (typeof message.type === "string" && message.type.startsWith("assist.session.")) {
            void loadSessions(false);
          }
        } catch {
          // 非 JSON 帧忽略
        }
      });
      socket.addEventListener("close", (event) => {
        if (wsRef.current !== socket) return;
        wsRef.current = null;
        setWsLive(false);
        if (disposed) return;
        // 1008 invalid_admin_token = awt_ 失效,丢弃缓存凭据,下次重连现铸新 token。
        if (event.code === 1008 && event.reason === "invalid_admin_token") {
          tokenRef.current = null;
        }
        reconnectTimer = setTimeout(() => void connect(), 1500);
      });
      socket.addEventListener("error", () => {
        if (wsRef.current !== socket) return;
        setWsLive(false);
      });
    };

    void connect();

    // 断线回退:10s 轮询兜底刷新。
    const pollTimer = setInterval(() => {
      if (wsRef.current?.readyState !== WebSocket.OPEN) {
        void loadSessions(false);
      }
    }, 10000);

    return () => {
      disposed = true;
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      clearInterval(pollTimer);
      const socket = wsRef.current;
      wsRef.current = null;
      socket?.close();
    };
  }, [fetchChannelToken, loadSessions]);

  useEffect(() => {
    void loadSessions(false);
  }, [loadSessions]);

  const requested = sessions.filter((session) => session.state === "requested");
  const active = sessions.filter((session) => session.state === "active");

  const renderCard = (session: AssistSession) => (
    <div key={session.session_id} className="rounded-xl bg-[var(--portal-clay)] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1">
          <div className="text-base font-semibold text-[var(--portal-ink)]">
            {session.device_name || t("operation.unknownDevice")}
          </div>
          <div className="font-mono text-xs text-[var(--portal-muted)]">{session.session_id}</div>
        </div>
        <div className="text-xs text-[var(--portal-muted)]">
          {session.state === "requested"
            ? `${t("requestedAtLabel")} ${formatTime(session.requested_at)}`
            : `${t("startedAtLabel")} ${formatTime(session.active_at)}`}
        </div>
      </div>

      <div className="text-sm text-[var(--portal-ink)]">
        <span className="text-[var(--portal-muted)]">{t("messageLabel")}：</span>
        {session.message?.trim() ? session.message : <span className="text-[var(--portal-muted)]">{t("noMessage")}</span>}
      </div>

      {/* 授权边界:必含文案,用户可全程观看 */}
      <div className="rounded-lg border border-amber-400/45 bg-amber-500/10 p-3 text-xs text-amber-700 dark:border-amber-400/60 dark:bg-amber-500/20 dark:text-amber-300">
        <span className="font-semibold">{t("boundaryTitle")}：</span>
        {t("boundaryDetail")}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {session.state === "requested" ? (
          <>
            <button
              type="button"
              className="btn-primary"
              disabled={busyId === session.session_id}
              onClick={() => void postSessionAction(session.session_id, "approve")}
            >
              {t("approve")}
            </button>
            <button
              type="button"
              className="btn-ghost"
              disabled={busyId === session.session_id}
              onClick={() => {
                if (window.confirm(t("rejectConfirm"))) {
                  void postSessionAction(session.session_id, "reject");
                }
              }}
            >
              {t("reject")}
            </button>
          </>
        ) : (
          <Link className="btn-primary" href={`/admin/assist/${encodeURIComponent(session.session_id)}`}>
            {t("enter")}
          </Link>
        )}
      </div>
    </div>
  );

  return (
    <section className="space-y-6">
      <div className="clay-panel space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-2">
            <h1 className="section-title">
              <span className="gradient-text">{t("title")}</span>
            </h1>
            <p className="section-subtitle">{t("subtitle")}</p>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${
                wsLive ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/10 text-amber-700 dark:text-amber-300"
              }`}
            >
              {wsLive ? t("connectionLive") : t("connectionPolling")}
            </span>
            <button type="button" className="btn-ghost" onClick={() => void loadSessions(true)} disabled={isRefreshing}>
              {t("refresh")}
            </button>
          </div>
        </div>
      </div>

      <div className="block-card space-y-6">
        {error ? (
          <div className="rounded-xl border border-amber-400/45 bg-amber-500/10 p-3 text-sm text-amber-700 dark:border-amber-400/60 dark:bg-amber-500/20 dark:text-amber-300">
            {t("loadFailed")}：{error}
          </div>
        ) : null}

        {isLoading ? (
          <p className="text-sm text-[var(--portal-muted)]">...</p>
        ) : (
          <>
            <div className="space-y-3">
              <h2 className="text-sm font-semibold text-[var(--portal-ink)]">{t("pendingSection")}</h2>
              {requested.length === 0 ? (
                <p className="text-sm text-[var(--portal-muted)]">{t("empty")}</p>
              ) : (
                requested.map(renderCard)
              )}
            </div>
            <div className="space-y-3">
              <h2 className="text-sm font-semibold text-[var(--portal-ink)]">{t("activeSection")}</h2>
              {active.length === 0 ? (
                <p className="text-sm text-[var(--portal-muted)]">{t("empty")}</p>
              ) : (
                active.map(renderCard)
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
