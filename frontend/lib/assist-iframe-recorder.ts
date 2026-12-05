// 远程协助 Phase B——操作页「页面 Tab」的 rrweb 采集端。
//
// 形态:操作页同源 iframe 加载镜像页(经 /api/admin/assist/{sid}/service*
// 四跳流式代理),onLoad 后由父页直接注入 rrweb.record(同源 → contentDocument
// 可达,零侵入目标应用),帧经既有 /ws/admin 房间上行 assist.rr.* 词表
// (与设备协议逐字对齐,PS hub 只做归属闸+原样转发,观看端零改动收帧)。
//
// 帧契约(观看端 handleRrSnapshot 定谳):
//   - 增量批:逐事件一帧 assist.rr.event,data = JSON 字符串(单事件);
//   - 全量批(checkout):单帧 assist.rr.snapshot,data = JSON 字符串包事件数组,
//     首元素必是 Meta(type 4)且含 FullSnapshot(type 2)——type:1 是 DOCTYPE,
//     写错整树白屏零报错;
//   - 页面导航:assist.nav { url ≤2KiB },只在真实整页导航发(M2 修订)。
//
// 全量快照的产出定谳(C2,对 vendored rrweb 2.3.1 dist 逐字节核实):
//   - record() 启动自带的初始全量快照走 takeFullSnapshot 内核 We() 的默认参
//     isCheckout=false,Meta 与 FullSnapshot 的 emit 都带 isCheckout=false;
//   - 周期 re-base(checkoutEveryNth 计数到)走 We(!0),两个事件才带
//     isCheckout=true;
//   - 结论:按「emit 是否带 isCheckout=true」分型会让初始全量永远进不了
//     assist.rr.snapshot,观看端(S7 底座缓存)永久空,晚接入/重连黑屏零
//     自愈。修法 = Meta+FullSnapshot 成组判定(不依赖 isCheckout 标志)+
//     checkoutEveryNth 周期 re-base + 首帧兜底显式 takeFullSnapshot(true)
//     (rrwebRecord.takeFullSnapshot 挂在 record 函数本体上,record() 的
//     返回值只有 stop 函数——2.3.1 API 实测)。
//
// 降帧纪律(spec §14.7):inlineStylesheet:false(recordCanvas/collectFonts 同关),
// 样式随相对资产两端可达;批处理 100ms 定窗合并上行,快照组(全量)立即直发。
//
// 降级纪律:rrweb 组件加载失败走 onError 回调,页面 Tab 显式提示「录制组件
// 加载失败」而非白屏;镜像页本体照常可用(只是观看端无帧)。单事件超硬顶
// (M3):丢弃+计数+节流日志+错误面提示,观看端等下一个周期 re-base 自愈。

// ── 帧规划(纯函数,node 测试可覆盖)────────────────────────────────

// 批处理定窗:100ms 合并上行,兼顾体感延迟与上行频次(快照组不等窗)。
export const RR_FLUSH_INTERVAL_MS = 100;
// 批体软顶(按 UTF-8 字节,M3):超过即提前出批。PS hub 对单帧 rr data 的
// 硬顶 2MiB(与设备 S7 底座缓存 cap 同值),软顶留出 JSON 包裹与单事件余量。
// 中文 UTF-8 每字 3 字节,按 UTF-16 length 估算会低估 3 倍(400KiB 字符数
// 可实际 ~1.2MiB 字节直接撞闸)——一律 TextEncoder 字节计量。
export const RR_BATCH_SOFT_CAP_BYTES = 1_572_864; // 1.5MiB 字节
// 单事件硬顶(M3,前端半边):与 PS hub 闸同值。超顶单帧下发必被 hub 整帧
// 拒(rr_frame_too_large),白吃四跳带宽——采集端提前丢弃+计数+节流日志,
// 观看端等下一个周期 re-base(checkoutEveryNth)的全量快照自愈。
export const RR_EVENT_HARD_CAP_BYTES = 2_097_152; // 2MiB 字节,与 PS 闸同值
// 周期 re-base 步长(C2 ②):每 N 个增量事件重发一次全量,断线窗/漂移自愈。
export const RR_CHECKOUT_EVERY_NTH = 400;
// assist.nav url 上限(hub 2KiB 闸同源),超限丢弃不发(发了必被拒)。
export const RR_NAV_MAX_BYTES = 2048;
// 超限日志节流窗:同批风暴只透一条 console.warn。
export const RR_OVERSIZE_LOG_INTERVAL_MS = 30_000;

// rrweb 事件 type 常量(只取本模块用到的两型;rrweb EventType:Meta=4,
// FullSnapshot=2,IncrementalSnapshot=3)。
const RR_EVENT_TYPE_META = 4;
const RR_EVENT_TYPE_FULL_SNAPSHOT = 2;

export type PlannedRrFrame =
  | { type: "assist.rr.event"; data: string }
  | { type: "assist.rr.snapshot"; data: string };

// serializedEventSize 按序列化字节计(M3):TextEncoder UTF-8 字节数是
// hub/WS 各跳真实计量的口径;JSON.stringify 失败(循环引用等)按 0。
const textEncoder = new TextEncoder();

export function serializedEventSize(event: unknown): number {
  let text: string;
  try {
    text = JSON.stringify(event) ?? "";
  } catch {
    return 0;
  }
  return textEncoder.encode(text).length;
}

// planRrFrames 契约分型:checkout 批 → 单帧 snapshot(整批数组,首元素 Meta);
// 普通批 → 逐事件 event 帧。批体软顶由调用方(batch 状态机)先行切批,本函数
// 不再切。
export function planRrFrames(pending: unknown[], isCheckout: boolean): PlannedRrFrame[] {
  if (pending.length === 0) return [];
  if (isCheckout) {
    return [{ type: "assist.rr.snapshot", data: JSON.stringify(pending) }];
  }
  return pending.map((event) => ({ type: "assist.rr.event", data: JSON.stringify(event) }));
}

// shouldFlushBySize 累积中的批是否应先出批再收新事件(软顶判定,字节口径)。
export function shouldFlushBySize(batchBytes: number, incomingBytes: number): boolean {
  return batchBytes > 0 && batchBytes + incomingBytes > RR_BATCH_SOFT_CAP_BYTES;
}

// ── 批处理状态机(纯逻辑,node 测试可覆盖)──────────────────────────

export type RrBatcherOptions = {
  emitFrame: (frame: PlannedRrFrame) => void;
  // onOversize:单事件(或快照组)超硬顶被丢弃时的面提示钩子(带字节数)。
  onOversize?: (bytes: number) => void;
};

export type RrBatcher = {
  /** rrweb emit 的统一入口(单事件粒度;isCheckout 只作批界提示,分型以成组为准)。 */
  accept: (event: unknown, isCheckout?: boolean) => void;
  /** 定窗到期/外部强制时冲出攒着的增量批。 */
  flush: () => void;
  /** 停表:清定时器、丢弃在途批(切走 Tab/会话终态语义:状态随采集器销毁)。 */
  dispose: () => void;
  /** 超硬顶被丢弃的事件数(诊断/测试探针)。 */
  oversizeDropped: () => number;
  /** 当前攒批中的事件数(诊断/测试探针)。 */
  pendingCount: () => number;
};

// createRrBatcher 实现 C2 的分型路由:
//   - Meta(type 4)→ 先冲增量批,再开快照组(暂存 Meta,等 FullSnapshot);
//   - FullSnapshot(type 2)→ 收进组并立即整组单帧 assist.rr.snapshot 直发
//     (观看端以 snapshot 帧语义重建画面);组体超硬顶同超限丢弃;
//   - 其余事件 → 增量批(软顶字节切批 + 100ms 定窗)。
// isCheckout 标志只作为批界提示(带标志的事件先冲批,绝不与前批混装),
// 快照分型一律走成组判定——这是 C2 的核心:rrweb 2.3.1 初始全量的
// isCheckout 恒 false,靠标志会永久丢首帧。
export function createRrBatcher(options: RrBatcherOptions): RrBatcher {
  let pending: unknown[] = [];
  let pendingBytes = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  // 快照组:Meta 起头、FullSnapshot 收尾;非 FullSnapshot 到来即降级为增量
  // (理论不可达:rrweb 快照组两事件同步背靠背 emit)。
  let snapshotGroup: unknown[] | null = null;
  let droppedOversize = 0;
  let lastOversizeLogAt = -Infinity;

  const clearTimer = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const flushBatch = () => {
    clearTimer();
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    pendingBytes = 0;
    for (const frame of planRrFrames(batch, false)) {
      options.emitFrame(frame);
    }
  };

  const flushSnapshotGroup = (group: unknown[]) => {
    const groupBytes = group.reduce<number>((total, item) => total + serializedEventSize(item), 0);
    if (groupBytes > RR_EVENT_HARD_CAP_BYTES) {
      // 整组快照超硬顶:下发必被 hub 整帧拒,提前丢弃,等下一个周期 re-base。
      droppedOversize += group.length;
      noteOversize(groupBytes);
      return;
    }
    for (const frame of planRrFrames(group, true)) {
      options.emitFrame(frame);
    }
  };

  const noteOversize = (bytes: number) => {
    const nowMs = Date.now();
    if (nowMs - lastOversizeLogAt >= RR_OVERSIZE_LOG_INTERVAL_MS) {
      lastOversizeLogAt = nowMs;
      console.warn(
        `[assist-rr] 事件超单帧硬顶丢弃(${bytes} bytes > ${RR_EVENT_HARD_CAP_BYTES});累计 ${droppedOversize} 个,观看端等下一次全量快照自愈`,
      );
    }
    options.onOversize?.(bytes);
  };

  const demoteSnapshotGroup = () => {
    if (!snapshotGroup) return;
    // Meta 后等到的不是 FullSnapshot:组降级为增量批(组内事件按普通事件走,
    // 逐事件重算字节,组记账字段只服务整组直发路径)。
    for (const item of snapshotGroup) {
      const size = serializedEventSize(item);
      if (shouldFlushBySize(pendingBytes, size)) {
        flushBatch();
      }
      pending.push(item);
      pendingBytes += size;
    }
    snapshotGroup = null;
  };

  return {
    accept(event, isCheckout) {
      const size = serializedEventSize(event);
      if (size > RR_EVENT_HARD_CAP_BYTES) {
        droppedOversize += 1;
        noteOversize(size);
        return;
      }
      const type = typeof (event as { type?: unknown } | null)?.type === "number"
        ? ((event as { type: number }).type)
        : null;

      if (type === RR_EVENT_TYPE_META) {
        flushBatch();
        snapshotGroup = [event];
        return;
      }
      if (type === RR_EVENT_TYPE_FULL_SNAPSHOT && snapshotGroup) {
        snapshotGroup.push(event);
        const group = snapshotGroup;
        snapshotGroup = null;
        flushSnapshotGroup(group);
        return;
      }
      demoteSnapshotGroup();
      if (isCheckout && pending.length > 0) {
        // 带 checkout 标志的散事件(rrweb 周期 re-base 路径)绝不与前一
        // 增量批混装:先出批再收。
        flushBatch();
      }
      if (shouldFlushBySize(pendingBytes, size)) {
        flushBatch();
      }
      pending.push(event);
      pendingBytes += size;
      if (!flushTimer) {
        flushTimer = setTimeout(() => flushBatch(), RR_FLUSH_INTERVAL_MS);
      }
    },
    flush: flushBatch,
    dispose: () => {
      clearTimer();
      pending = [];
      pendingBytes = 0;
      snapshotGroup = null;
    },
    oversizeDropped: () => droppedOversize,
    pendingCount: () => pending.length,
  };
}

// ── DOM 接线(仅浏览器;node 环境 import 本模块不触窗体)────────────

export type AssistRrErrorStage = "frame" | "script" | "record" | "oversize";

export type AttachRecorderOptions = {
  sessionId: string;
  // emitFrame:上行出口(操作页把 rr 帧交给 /ws/admin socket 的 send 闭包)。
  emitFrame: (frame: Record<string, unknown>) => void;
  // onNav:页面导航兜底(assist.nav,只在真实整页导航发,见 installNavHook)。
  onNav?: (url: string) => void;
  // onError:采集端降级通知(frame=iframe 不可同源读/script=注入失败/
  // record=录制组件没起来/oversize=超硬顶丢弃)。
  onError?: (stage: AssistRrErrorStage) => void;
};

export type AssistRecorder = {
  stop: () => void;
};

type EmitHook = (event: unknown, isCheckout: boolean) => void;

type RecordWindow = Window & {
  __assistRrEmit?: EmitHook;
};

type FrameWindow = Window & {
  rrwebRecord?: ((
    options: Record<string, unknown>,
  ) => (() => void) | undefined) & {
    takeFullSnapshot?: (isCheckout?: boolean) => void;
  };
  __assistRrStop?: (() => void) | undefined;
};

// attachRecorder 在 iframe load 后注入采集(调用方保证同源;跨源时返回 null
// 并经 onError 降级)。返回 stop 句柄:切走 Tab / 会话终态时调用——增量树
// 状态随之丢失,重新 attach 会重新出全量快照 → 观看端重建,语义自洽。
export function attachRecorder(
  iframe: HTMLIFrameElement,
  options: AttachRecorderOptions,
): AssistRecorder | null {
  const frameDoc = iframe.contentDocument;
  const frameWin = iframe.contentWindow as FrameWindow | null;
  if (!frameDoc || !frameWin) {
    options.onError?.("frame");
    return null;
  }

  let stopped = false;
  const batcher = createRrBatcher({
    emitFrame: (frame) => {
      options.emitFrame({ type: frame.type, session_id: options.sessionId, data: frame.data });
    },
    onOversize: () => options.onError?.("oversize"),
  });

  // 父窗挂钩:iframe 内 bootstrap 把 rrweb emit 桥接到这里(跨 document 的
  // 唯一通道;window.parent 在同源下可写)。nav 通道(__assistRrNav)同批装配。
  const parentWindow = window as unknown as RecordWindow & Record<string, unknown>;
  const removeNavHook = installNavHook((url) => notifyNav(url));
  parentWindow.__assistRrEmit = (event: unknown, isCheckout: boolean) => {
    if (stopped) return;
    const incoming = Array.isArray(event) ? event : [event];
    for (const item of incoming) {
      batcher.accept(item, isCheckout);
    }
  };

  const notifyNav = (url: string) => {
    if (stopped || !url || url.length > RR_NAV_MAX_BYTES) return;
    options.onNav?.(url);
  };
  // 整页导航感知(M2 修订):新 document 载入(iframe load)即发一拍初始
  // nav。SPA 路由(pushState/popstate/hashchange)不再发——观看端 assist.nav
  // 会销毁 Replayer,SPA 误发即永久空白;SPA 路由由 mutation 流自然同步。
  const onLoadNavigate = () => {
    notifyNav(frameWin.location.href);
  };
  iframe.addEventListener("load", onLoadNavigate);

  // 注入 rrweb-record(UMD 全局 rrwebRecord;相对 URL 落在 iframe origin =
  // 官网域,同源成立)+ bootstrap(启动录制 + 桥接 emit + 整页导航钩)。
  const script = frameDoc.createElement("script");
  script.src = "/vendor/rrweb-record.min.js";
  script.onload = () => {
    if (stopped) return;
    const bootstrap = frameDoc.createElement("script");
    bootstrap.textContent = buildBootstrapSource();
    (frameDoc.body || frameDoc.documentElement).appendChild(bootstrap);
    // 启动失败(rrwebRecord 缺失/抛错)→ 显式降级,页面 Tab 提示而非静默。
    window.setTimeout(() => {
      if (stopped) return;
      if (!frameWin.__assistRrStop) {
        options.onError?.("record");
      }
    }, 1500);
  };
  script.onerror = () => {
    if (stopped) return;
    options.onError?.("script");
  };
  (frameDoc.body || frameDoc.documentElement).appendChild(script);

  return {
    stop: () => {
      stopped = true;
      batcher.dispose();
      iframe.removeEventListener("load", onLoadNavigate);
      delete (window as RecordWindow).__assistRrEmit;
      removeNavHook();
      try {
        frameWin.__assistRrStop?.();
      } catch {
        // 录制器已随文档销毁时静默
      }
    },
  };
}

// buildBootstrapSource 在 iframe 文档内执行的 bootstrap:启动 rrweb.record
// (checkoutEveryNth 周期 re-base,降帧选项按 spec §14.7)并把 emit 桥回父窗
// (单事件粒度,批处理/分型由父窗 batcher 统一做);nav 只钩 beforeunload
// (真实整页导航,M2)。参数化注入常量,测试可钉住选项与钩子形状。
export function buildBootstrapSource(
  checkoutEveryNth: number = RR_CHECKOUT_EVERY_NTH,
): string {
  return `
(function () {
  var win = window;
  var CHECKOUT_EVERY_NTH = ${checkoutEveryNth};
  var emit = function (event, isCheckout) {
    try {
      if (window.parent && window.parent.__assistRrEmit) {
        window.parent.__assistRrEmit(event, isCheckout);
      }
    } catch (e) {}
  };
  var navOut = function () {
    try {
      if (window.parent && window.parent.__assistRrNav) {
        window.parent.__assistRrNav(win.location.href);
      }
    } catch (e) {}
  };
  var started = false;
  var snapshotSeen = false;
  var emitWrap = function (event, isCheckout) {
    try {
      if (event && (event.type === 4 || event.type === 2)) snapshotSeen = true;
    } catch (e) {}
    emit(event, isCheckout);
  };
  var start = function () {
    if (started || !win.rrwebRecord) return started;
    try {
      win.__assistRrStop = win.rrwebRecord({
        emit: emitWrap,
        checkoutEveryNth: CHECKOUT_EVERY_NTH,
        inlineStylesheet: false,
        recordCanvas: false,
        collectFonts: false
      });
      started = !!win.__assistRrStop || true;
      // 首帧兜底(C2 ①):record() 启动自带的初始全量快照在窗口 load 时
      // 产出;若 load 永不触发或快照序列化失败,这里显式补一拍
      // takeFullSnapshot(true)(2.3.1 API:挂在 record 函数本体上,emit
      // 带 isCheckout=true)。正常路径 snapshotSeen 已置位,零重复开销。
      setTimeout(function () {
        if (snapshotSeen || !started) return;
        var take = win.rrwebRecord && win.rrwebRecord.takeFullSnapshot;
        if (typeof take === "function") {
          try { take.call(win.rrwebRecord, true); } catch (e) {}
        }
      }, 1200);
    } catch (e) {}
    return started;
  };
  if (!start()) {
    // 脚本求值与全局挂载的顺序竞态兜底:短轮询直到挂载或放弃。
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      if (start() || tries > 20) clearInterval(timer);
    }, 100);
  }
  // M2 修订:assist.nav 只在真实整页导航发。SPA 路由(history API/popstate/
  // hashchange)不再发——观看端 assist.nav 无条件销毁 Replayer,SPA 误发即
  // 永久空白且增量全被静默丢弃;SPA 路由变化由 rrweb mutation 流自然同步。
  // beforeunload 是文档卸载的真导航;新文档首拍由父窗 iframe load 感知。
  try {
    win.addEventListener("beforeunload", navOut);
  } catch (e) {}
})();
`;
}

// installNavHook nav 通道父窗落钩(bootstrap 钩 window.parent.__assistRrNav;
// 与 __assistRrEmit 同批装配,独立挂钩避免与 emit 通道耦合)。返回卸钩函数。
function installNavHook(onNav: (url: string) => void): () => void {
  const parentWindow = window as unknown as Record<string, unknown>;
  parentWindow.__assistRrNav = onNav;
  return () => {
    delete parentWindow.__assistRrNav;
  };
}
