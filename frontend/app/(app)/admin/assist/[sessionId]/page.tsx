"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { describeAssistError } from "@/lib/assist-result-codes";
import { attachRecorder, type AssistRecorder } from "@/lib/assist-iframe-recorder";

import "@xterm/xterm/css/xterm.css";

const SESSION_TOKEN_STORAGE_KEY = "session_token";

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

// 设备侧词表(与 hub end_reason 契约一致);未知 reason 原样透出。
const KNOWN_END_REASONS = new Set([
  "client_end",
  "admin_end",
  "admin_timeout",
  "device_offline",
  "device_restart",
  "pending_expired",
  "duration_cap",
  "rejected",
]);

function formatClock(totalSeconds: number) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hh = String(Math.floor(safe / 3600)).padStart(2, "0");
  const mm = String(Math.floor((safe % 3600) / 60)).padStart(2, "0");
  const ss = String(safe % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function parseTimestamp(value?: string) {
  if (!value) return NaN;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? NaN : parsed;
}

// PS 结果码词表走 lib/assist-result-codes;这里只注入翻译函数与兜底文案。
function describeLoadError(t: ReturnType<typeof useTranslations>, raw?: string) {
  return describeAssistError((key) => t(key), t("loadFailed"), raw);
}

function describeEndError(t: ReturnType<typeof useTranslations>, raw?: string) {
  return describeAssistError((key) => t(key), t("operation.endFailed"), raw);
}

export default function AdminAssistOperationPage() {
  const t = useTranslations("assist");
  const params = useParams() as { sessionId?: string | string[] };
  const sessionId = Array.isArray(params?.sessionId) ? params.sessionId[0] : (params?.sessionId ?? "");

  // 操作面板双 Tab:[终端](Phase A 既有 xterm)/ [页面](Phase B 镜像 iframe)。
  type AssistTab = "terminal" | "page";
  const [activeTab, setActiveTab] = useState<AssistTab>("terminal");

  const [session, setSession] = useState<AssistSession | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [wsState, setWsState] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [isEnding, setIsEnding] = useState(false);
  // 页面 Tab 专属:rr/nav 错误帧面 + 采集器降级提示(区别于终端族的
  // terminal.error 通道)。镜像页 401(凭据失效)同样落在这里。
  const [pageTabError, setPageTabError] = useState<string | null>(null);
  // iframe load 计数:每次载入(含 iframe 内整页导航)驱动采集器重挂
  // (新 document 需重新注入 rrweb.record 并重出全量快照)。
  const [pageFrameEpoch, setPageFrameEpoch] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const tokenRef = useRef<{ baseUrl: string; token: string } | null>(null);
  const termRef = useRef<import("@xterm/xterm").Terminal | null>(null);
  const fitRef = useRef<import("@xterm/addon-fit").FitAddon | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputEnabledRef = useRef(false);
  const pendingOutputRef = useRef<string[]>([]);
  const inputSenderRef = useRef<((data: string) => void) | null>(null);
  const outputWriterRef = useRef<((data: string) => void)>(() => {});
  const sessionIdRef = useRef(sessionId);
  // 页面 Tab:rr 帧上行出口(WS send 闭包)+ 镜像 iframe + 采集器句柄。
  const rrSenderRef = useRef<((frame: Record<string, unknown>) => void) | null>(null);
  const pageFrameRef = useRef<HTMLIFrameElement | null>(null);
  const recorderRef = useRef<AssistRecorder | null>(null);

  const ended = session?.state === "ended";
  const inputEnabled = Boolean(session && session.state === "active" && !ended);
  inputEnabledRef.current = inputEnabled;

  // 镜像子树 scoped cookie(Phase B 鉴权缝):iframe 子资源请求带不了
  // Authorization 头,把 admin JWT 以 Path 限定的 Cookie 形式供给代理链
  // (Next catch-all 读 cookie → Bearer → Go → PS)。SameSite=Lax + Secure,
  // 生命周期跟随本页(卸载即清,不在浏览器留下长期凭据)。
  useEffect(() => {
    if (!sessionId) return;
    const sessionToken = localStorage.getItem(SESSION_TOKEN_STORAGE_KEY) ?? "";
    const cookieName = `assist_svc_${sessionId}`;
    const cookiePath = `/api/admin/assist/${sessionId}/service`;
    if (sessionToken) {
      document.cookie = `${cookieName}=${encodeURIComponent(sessionToken)}; Path=${cookiePath}; SameSite=Lax; Secure`;
    }
    return () => {
      document.cookie = `${cookieName}=; Path=${cookiePath}; Max-Age=0; SameSite=Lax; Secure`;
    };
  }, [sessionId]);

  const loadSession = useCallback(async () => {
    if (!sessionId) return;
    const sessionToken = localStorage.getItem(SESSION_TOKEN_STORAGE_KEY) ?? "";
    if (!sessionToken) return;
    try {
      // include_ended=1:操作页在会话结束后仍要能从列表解析出终态镜像
      // (轮询兜底不把已结束会话冲成 "not found")。
      const response = await fetch("/api/admin/assist/sessions?include_ended=1", {
        method: "GET",
        headers: { accept: "application/json", Authorization: `Bearer ${sessionToken}` },
        cache: "no-store",
      });
      const payload = (await response.json()) as AssistSessionsResponse;
      if (!response.ok) {
        throw new Error(describeLoadError(t, payload.error));
      }
      const found = (payload.sessions ?? []).find((entry) => entry.session_id === sessionId) ?? null;
      setSession(found);
      setLoadError(found ? null : t("errors.session_not_found"));
    } catch (fetchError) {
      setLoadError(fetchError instanceof Error ? fetchError.message : t("loadFailed"));
    }
  }, [sessionId, t]);

  const endSession = useCallback(async () => {
    if (!sessionId || !window.confirm(t("operation.endConfirm"))) return;
    const sessionToken = localStorage.getItem(SESSION_TOKEN_STORAGE_KEY) ?? "";
    if (!sessionToken) return;
    setIsEnding(true);
    try {
      const response = await fetch(`/api/admin/assist/sessions/${encodeURIComponent(sessionId)}/end`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json", Authorization: `Bearer ${sessionToken}` },
        body: JSON.stringify({}),
        cache: "no-store",
      });
      const payload = (await response.json()) as { session?: AssistSession; error?: string };
      if (!response.ok) {
        throw new Error(describeEndError(t, payload.error));
      }
      if (payload.session) setSession(payload.session);
      else await loadSession();
    } catch (endError) {
      setActionError(endError instanceof Error ? endError.message : t("operation.endFailed"));
    } finally {
      setIsEnding(false);
    }
  }, [sessionId, loadSession, t]);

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
        throw new Error(payload.error ?? t("operation.tokenFailed"));
      }
      const entry = { baseUrl: payload.ps_ws_base_url, token: payload.token };
      tokenRef.current = entry;
      return entry;
    } catch {
      return null;
    }
  }, [t]);

  // 终端流通道:浏览器直连手机服务端既有 /ws/admin,session 模式订阅本会话。
  // 1.5s 循环重连;1008 invalid_admin_token → 丢弃缓存凭据重取;30s assist.ping
  // 续 admin_absent 计时。
  useEffect(() => {
    if (!sessionId) return;
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const send = (payload: Record<string, unknown>) => {
      const socket = wsRef.current;
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(payload));
      }
    };
    inputSenderRef.current = (data: string) => {
      send({ type: "terminal.input", session_id: sessionId, encoding: "text", data });
    };
    // rr/nav 帧上行出口(页面 Tab 采集器经此进房间):词表与设备协议逐字对齐
    // (assist.rr.event / assist.rr.snapshot / assist.nav),hub 只做归属闸+转发。
    rrSenderRef.current = (frame) => {
      send(frame);
    };

    const connect = async () => {
      const entry = await fetchChannelToken();
      if (disposed) return;
      if (!entry) {
        setWsState("disconnected");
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
      setWsState("connecting");
      socket.addEventListener("open", () => {
        if (wsRef.current !== socket) return;
        setWsState("connected");
        send({ type: "assist.subscribe", session_id: sessionId });
        send({ type: "assist.ping", session_id: sessionId });
        // 重连成功即补一拍快照:断连窗口内的申请/终态不在订阅帧里,这里兜住
        // (PS 侧另有 queue 订阅快照兜底,双保险)。
        void loadSession();
      });
      socket.addEventListener("message", (event) => {
        if (wsRef.current !== socket) return;
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = typeof message.type === "string" ? message.type : "";
        const frameSession = typeof message.session_id === "string" ? message.session_id : "";
        if (type.startsWith("assist.session.")) {
          const inner = message.session as AssistSession | undefined;
          if (inner && inner.session_id === sessionId) {
            setSession(inner);
          }
          return;
        }
        if (frameSession && frameSession !== sessionId) return;
        if (type === "terminal.output") {
          outputWriterRef.current(String(message.data ?? ""));
        } else if (type === "terminal.exit") {
          outputWriterRef.current(`\r\n\x1b[33m${t("operation.exitNotice")}\x1b[0m\r\n`);
        } else if (type === "terminal.error") {
          const detail = typeof message.error === "string" ? message.error : "";
          outputWriterRef.current(`\r\n\x1b[31m${t("operation.errorNotice", { message: detail })}\x1b[0m\r\n`);
        } else if (type === "error") {
          // hub 错误帧(共享通道纪律,不 close):rr/nav 族的错误只在页面 Tab
          // 面上提示(离线/超限/会话终态被拒等);terminal 族已有专用通道。
          const forType = typeof message.for === "string" ? message.for : "";
          if (forType.startsWith("assist.")) {
            const code = typeof message.error === "string" ? message.error : "";
            setPageTabError(code ? `${code} (${forType})` : forType);
          }
        }
      });
      socket.addEventListener("close", (event) => {
        if (wsRef.current !== socket) return;
        wsRef.current = null;
        setWsState("disconnected");
        if (disposed) return;
        // 1008 invalid_admin_token = awt_ 失效,丢弃缓存凭据,下次重连现铸新 token。
        if (event.code === 1008 && event.reason === "invalid_admin_token") {
          tokenRef.current = null;
        }
        reconnectTimer = setTimeout(() => void connect(), 1500);
      });
      socket.addEventListener("error", () => {
        if (wsRef.current !== socket) return;
        setWsState("disconnected");
      });
    };

    void connect();

    // 30s 一拍:续 admin_absent 计时(hub 10 分钟无 admin 视角则收会话)。
    pingTimer = setInterval(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        send({ type: "assist.ping", session_id: sessionId });
      }
    }, 30000);

    // 断线回退:WS 不在位(非 OPEN)时 10s 轮询兜底刷新;连接在位时由订阅帧
    // 驱动,不再额外轮询(与队列页同款门控)。
    const pollTimer = setInterval(() => {
      if (wsRef.current?.readyState !== WebSocket.OPEN) {
        void loadSession();
      }
    }, 10000);

    return () => {
      disposed = true;
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      if (pingTimer !== null) clearInterval(pingTimer);
      clearInterval(pollTimer);
      inputSenderRef.current = null;
      rrSenderRef.current = null;
      const socket = wsRef.current;
      wsRef.current = null;
      socket?.close();
    };
  }, [sessionId, fetchChannelToken, loadSession, t]);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  // 顶栏计时:requested 从 requested_at,active 从 active_at,ended 定格。
  useEffect(() => {
    if (ended) return;
    const timer = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ended]);

  // xterm 装配:动态 import 规避 SSR;回显只读,输入经通道下行设备。
  useEffect(() => {
    let disposed = false;
    let observer: ResizeObserver | null = null;
    let term: import("@xterm/xterm").Terminal | null = null;
    let fit: import("@xterm/addon-fit").FitAddon | null = null;

    const fitAndSendResize = () => {
      if (!term || !fit || !containerRef.current) return;
      try {
        fit.fit();
        const socket = wsRef.current;
        if (socket && socket.readyState === WebSocket.OPEN && sessionIdRef.current) {
          socket.send(
            JSON.stringify({
              type: "terminal.resize",
              session_id: sessionIdRef.current,
              cols: term.cols,
              rows: term.rows,
            }),
          );
        }
      } catch {
        // 容器尚未布局时静默
      }
    };

    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed || !containerRef.current) return;
      term = new Terminal({
        cursorBlink: true,
        fontSize: 13,
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        scrollback: 5000,
        theme: { background: "#111827" },
      });
      fit = new FitAddon();
      term.loadAddon(fit);
      term.open(containerRef.current);
      try {
        fit.fit();
      } catch {
        // 首次布局可能无尺寸
      }
      termRef.current = term;
      fitRef.current = fit;

      // 回放 WS 早于终端就绪到达的输出。
      const buffered = pendingOutputRef.current;
      pendingOutputRef.current = [];
      for (const chunk of buffered) {
        term.write(chunk);
      }

      outputWriterRef.current = (data: string) => {
        if (term) term.write(data);
        else pendingOutputRef.current.push(data);
      };

      term.onData((data) => {
        if (inputEnabledRef.current && inputSenderRef.current) {
          inputSenderRef.current(data);
        }
      });

      observer = new ResizeObserver(() => fitAndSendResize());
      if (containerRef.current) {
        observer.observe(containerRef.current);
      }
    })();

    return () => {
      disposed = true;
      observer?.disconnect();
      outputWriterRef.current = () => {};
      termRef.current?.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, []);

  // 页面 Tab 采集器接线:仅页面 Tab + 会话 active 时采集;切走 Tab / 会话离开
  // active 即拆——增量树状态随之丢失,重新 attach 重出全量快照 → 观看端重建,
  // 语义自洽(不做后台常采:观看端只需要操作时的画面)。
  // pageFrameEpoch 由 iframe onLoad 驱动:iframe 内整页导航后是新 document,
  // 必须重新注入 rrweb.record 并重出全量。
  useEffect(() => {
    const iframe = pageFrameRef.current;
    if (activeTab !== "page" || !inputEnabled || !iframe || pageFrameEpoch === 0) {
      recorderRef.current?.stop();
      recorderRef.current = null;
      return;
    }
    const controller = attachRecorder(iframe, {
      sessionId,
      emitFrame: (frame) => rrSenderRef.current?.(frame),
      onNav: (url) => rrSenderRef.current?.({ type: "assist.nav", session_id: sessionId, url }),
      onError: (stage) => {
        // 降级纪律:显式提示而非白屏/静默(frame=iframe 不可同源读,
        // script/record=录制组件没起来,oversize=超硬顶丢弃等下次全量自愈)。
        setPageTabError(
          stage === "frame"
            ? t("operation.pageUnavailable")
            : stage === "oversize"
              ? t("operation.pageOversizeSkipped")
              : t("operation.pageRecorderFailed"),
        );
      },
    });
    recorderRef.current = controller;
    return () => {
      controller?.stop();
      recorderRef.current = null;
    };
  }, [activeTab, inputEnabled, pageFrameEpoch, sessionId, t]);

  // 镜像页鉴权探针:cookie 链失效(凭据过期/重新登录)时 iframe 只会渲染一页
  // 401 JSON,页面自身无从提示;Tab 打开时先探一拍,把提示显式铺到页面上
  // (403=设备侧会话闸拒,走 pageUnavailable)。
  useEffect(() => {
    if (activeTab !== "page" || !sessionId) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`/api/admin/assist/${encodeURIComponent(sessionId)}/service`, {
          method: "HEAD",
          cache: "no-store",
          credentials: "same-origin",
        });
        if (cancelled) return;
        if (response.status === 401) {
          setPageTabError(t("operation.pageAuthFailed"));
        } else if (response.status === 403) {
          setPageTabError(t("operation.pageUnavailable"));
        }
      } catch {
        // 网络级失败交由 iframe 自身的错误呈现
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, sessionId, t]);

  sessionIdRef.current = sessionId;

  const reasonLabel = (() => {
    const reason = session?.end_reason ?? "";
    if (!reason) return "";
    return KNOWN_END_REASONS.has(reason) ? t(`reasons.${reason}`) : reason;
  })();

  const startMs = (() => {
    if (!session) return NaN;
    const raw = session.state === "active" ? session.active_at : session.requested_at;
    return parseTimestamp(raw);
  })();
  const endMs = ended ? parseTimestamp(session?.ended_at) : NaN;
  const elapsedSeconds = Number.isNaN(startMs)
    ? null
    : Math.max(0, ((Number.isNaN(endMs) ? nowTs : endMs) - startMs) / 1000);

  const wsLabel =
    wsState === "connected" ? t("operation.connected") : wsState === "connecting" ? t("operation.connecting") : t("operation.reconnecting");

  return (
    <section className="space-y-6">
      <div className="clay-panel space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Link className="btn-ghost px-2 py-1 text-xs" href="/admin/assist">
                {t("operation.back")}
              </Link>
              <h1 className="section-title">
                <span className="gradient-text">{session?.device_name || t("operation.unknownDevice")}</span>
              </h1>
            </div>
            <p className="section-subtitle font-mono text-xs">{sessionId}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="text-right">
              <div className="text-xs text-[var(--portal-muted)]">
                {ended
                  ? t("operation.endedReason", { reason: reasonLabel })
                  : session?.state === "requested"
                    ? t("operation.timerWaiting")
                    : t("operation.timerRunning")}
              </div>
              <div className="font-mono text-lg text-[var(--portal-ink)]">{elapsedSeconds === null ? "--:--:--" : formatClock(elapsedSeconds)}</div>
            </div>
            <span
              className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${
                wsState === "connected"
                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "bg-amber-500/10 text-amber-700 dark:text-amber-300"
              }`}
            >
              {wsLabel}
            </span>
            <button type="button" className="btn-primary" disabled={isEnding || !inputEnabled} onClick={() => void endSession()}>
              {t("operation.end")}
            </button>
          </div>
        </div>

        {/* 授权边界横幅:必含文案,用户可全程观看 */}
        <div className="rounded-lg border border-amber-400/45 bg-amber-500/10 p-3 text-xs text-amber-700 dark:border-amber-400/60 dark:bg-amber-500/20 dark:text-amber-300">
          <span className="font-semibold">{t("boundaryTitle")}：</span>
          {t("boundaryDetail")}
        </div>

        {actionError ? (
          <div className="rounded-lg border border-red-400/45 bg-red-500/10 p-3 text-sm text-red-700 dark:border-red-400/60 dark:bg-red-500/20 dark:text-red-300">
            {actionError}
          </div>
        ) : null}
        {loadError && !session ? <p className="text-sm text-[var(--portal-muted)]">{loadError}</p> : null}
      </div>

      <div className="block-card space-y-3">
        {/* 三态横幅上提到 Tab 条之上:会话级状态,双 Tab 共用 */}
        {ended ? (
          <div className="rounded-lg border border-[var(--portal-muted)]/40 bg-[var(--portal-clay)] p-3 text-sm text-[var(--portal-muted)]">
            {t("operation.endedBanner")}
            {reasonLabel ? ` ${t("operation.endedReason", { reason: reasonLabel })}` : ""}
          </div>
        ) : null}
        {session?.state === "requested" ? (
          <div className="rounded-lg border border-amber-400/45 bg-amber-500/10 p-3 text-sm text-amber-700 dark:border-amber-400/60 dark:bg-amber-500/20 dark:text-amber-300">
            {t("operation.waitingApproval")}
          </div>
        ) : null}
        {session?.state === "unknown" ? (
          // hub 重启丢镜像时 PS 只能回 unknown 态:明示失联而非伪装成「等待审批」。
          <div className="rounded-lg border border-amber-400/45 bg-amber-500/10 p-3 text-sm text-amber-700 dark:border-amber-400/60 dark:bg-amber-500/20 dark:text-amber-300">
            {t("operation.unknownState")}
          </div>
        ) : null}

        {/* [终端][页面] nav-pill Tab(先例:admin/config-center) */}
        <div className="flex gap-2">
          <button
            type="button"
            className={`nav-pill ${activeTab === "terminal" ? "!bg-[var(--portal-clay-strong)] !font-semibold" : ""}`}
            onClick={() => setActiveTab("terminal")}
          >
            {t("operation.terminalTab")}
          </button>
          <button
            type="button"
            className={`nav-pill ${activeTab === "page" ? "!bg-[var(--portal-clay-strong)] !font-semibold" : ""}`}
            onClick={() => {
              setPageTabError(null);
              setActiveTab("page");
            }}
          >
            {t("operation.pageTab")}
          </button>
        </div>

        {activeTab === "terminal" ? (
          <div className="relative overflow-hidden rounded-xl bg-[#111827]">
            <div ref={containerRef} className="h-[420px] w-full p-2" />
            {!inputEnabled ? (
              <div className="absolute inset-0 flex items-center justify-center bg-[#111827]/70 text-sm text-[var(--portal-muted)]">
                {ended
                  ? t("operation.endedBanner")
                  : session?.state === "unknown"
                    ? t("operation.unknownState")
                    : t("operation.waitingApproval")}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="space-y-2">
            {/* 页面 Tab 错误面:rr/nav 错误帧 + 采集器降级 + 镜像页鉴权探针 */}
            {pageTabError ? (
              <div className="rounded-lg border border-red-400/45 bg-red-500/10 p-3 text-sm text-red-700 dark:border-red-400/60 dark:bg-red-500/20 dark:text-red-300">
                {pageTabError}
              </div>
            ) : null}
            <div className="relative overflow-hidden rounded-xl bg-white">
              <iframe
                ref={pageFrameRef}
                src={`/api/admin/assist/${encodeURIComponent(sessionId)}/service`}
                title={t("operation.pageTab")}
                className="h-[560px] w-full border-0 bg-white"
                onLoad={() => setPageFrameEpoch((epoch) => epoch + 1)}
              />
              {!inputEnabled ? (
                <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-sm text-white">
                  {ended
                    ? t("operation.endedBanner")
                    : session?.state === "unknown"
                      ? t("operation.unknownState")
                      : t("operation.waitingApproval")}
                </div>
              ) : pageTabError ? null : (
                <div className="pointer-events-none absolute bottom-2 left-2 rounded-full bg-emerald-500/90 px-2.5 py-1 text-xs font-medium text-white">
                  {t("operation.pageRecording")}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
