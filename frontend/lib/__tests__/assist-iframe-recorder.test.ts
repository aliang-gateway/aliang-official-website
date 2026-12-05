import { afterEach, describe, expect, it, vi } from "vitest";

import {
  RR_BATCH_SOFT_CAP_BYTES,
  RR_CHECKOUT_EVERY_NTH,
  RR_EVENT_HARD_CAP_BYTES,
  RR_NAV_MAX_BYTES,
  RR_OVERSIZE_LOG_INTERVAL_MS,
  buildBootstrapSource,
  createRrBatcher,
  planRrFrames,
  serializedEventSize,
  shouldFlushBySize,
  type PlannedRrFrame,
} from "@/lib/assist-iframe-recorder";

// 帧契约分型(纯函数,node 环境):观看端 handleRrSnapshot 定谳——
//   增量批逐事件一帧 assist.rr.event;checkout 批单帧 assist.rr.snapshot
//   (JSON 字符串包数组,首元素 Meta,含 FullSnapshot);空批不发帧。
describe("planRrFrames", () => {
  it("empty batch emits nothing", () => {
    expect(planRrFrames([], false)).toEqual([]);
    expect(planRrFrames([], true)).toEqual([]);
  });

  it("plain batch emits one assist.rr.event per event with JSON-string payloads", () => {
    const events = [
      { type: 4, data: { href: "https://x/y" } },
      { type: 3, data: { source: 2, text: "abc" } },
    ];
    const frames = planRrFrames(events, false);
    expect(frames).toHaveLength(2);
    expect(frames.every((frame) => frame.type === "assist.rr.event")).toBe(true);
    // data 必须是 JSON 字符串(单事件),观看端 parseRrPayload 按此语义解析。
    expect(JSON.parse(frames[0].data)).toEqual(events[0]);
    expect(JSON.parse(frames[1].data)).toEqual(events[1]);
  });

  it("checkout batch emits a single assist.rr.snapshot wrapping the whole array", () => {
    // rrweb emit 纪律:Meta(type 4)先行、FullSnapshot(type 2)以 checkout
    // 收批;首元素不是 Meta 的整树会白屏零报错,这里钉住数组包裹形态。
    const meta = { type: 4, data: { href: "https://x/y", width: 1280, height: 800 } };
    const fullSnapshot = { type: 2, data: { node: { type: 0, tagName: "html" } } };
    const [frame] = planRrFrames([meta, fullSnapshot], true);
    expect(frame.type).toBe("assist.rr.snapshot");
    const parsed = JSON.parse(frame.data);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed[0].type).toBe(4);
    expect(parsed.some((event: { type: number }) => event.type === 2)).toBe(true);
  });

  it("plain batches never masquerade as snapshots", () => {
    // 增量批误入 snapshot 帧会让观看端每批重建画面,分型错即白屏闪。
    const frames = planRrFrames([{ type: 3, data: {} }], false);
    expect(frames[0].type).toBe("assist.rr.event");
  });
});

describe("shouldFlushBySize", () => {
  it("flushes before the batch would cross the hub 2MiB frame gate", () => {
    // 软顶 1.5MiB 字节(M3,硬顶 2MiB 在 PS 侧):接近顶的批 + 大事件 → 先出批。
    expect(shouldFlushBySize(RR_BATCH_SOFT_CAP_BYTES - 1024, 4096)).toBe(true);
    expect(shouldFlushBySize(1024, 4096)).toBe(false);
    // 空批直接收,永远不因尺寸先出批(否则空转)。
    expect(shouldFlushBySize(0, RR_BATCH_SOFT_CAP_BYTES * 2)).toBe(false);
  });
});

describe("serializedEventSize", () => {
  it("counts UTF-8 bytes, not UTF-16 length (Chinese payloads)", () => {
    // M3 定谳:中文 UTF-8 每字 3 字节,UTF-16 length 低估——采集端软顶按
    // 字符数估算可实际越过 hub 闸。这里钉住字节口径。
    const payload = { type: 3, text: "中文内容调试" };
    const expected = new TextEncoder().encode(JSON.stringify(payload)).length;
    expect(serializedEventSize(payload)).toBe(expected);
    expect(expected).toBeGreaterThan(JSON.stringify(payload).length);
  });

  it("estimates the JSON payload size and survives circular payloads", () => {
    expect(serializedEventSize({ type: 3, text: "abc" })).toBe(new TextEncoder().encode(JSON.stringify({ type: 3, text: "abc" })).length);
    const circular: Record<string, unknown> = { type: 3 };
    circular.self = circular;
    expect(serializedEventSize(circular)).toBe(0);
  });
});

describe("contract constants", () => {
  it("stay inside the hub frame gates", () => {
    // 软顶(1.5MiB 字节)< 硬顶(2MiB,与 PS hub 闸同值);nav ≤2KiB。
    expect(RR_BATCH_SOFT_CAP_BYTES).toBe(1536 * 1024);
    expect(RR_EVENT_HARD_CAP_BYTES).toBe(2 * 1024 * 1024);
    expect(RR_BATCH_SOFT_CAP_BYTES).toBeLessThan(RR_EVENT_HARD_CAP_BYTES);
    expect(RR_NAV_MAX_BYTES).toBe(2048);
    // 周期 re-base 步长(C2 ②)常量钉住:改步长要同步评估观看端自愈时延。
    expect(RR_CHECKOUT_EVERY_NTH).toBe(400);
    expect(RR_OVERSIZE_LOG_INTERVAL_MS).toBeGreaterThan(0);
  });
});

// ── 批处理状态机(C2/M3 核心)────────────────────────────────────

function metaEvent(href = "https://x/y") {
  return { type: 4, data: { href, width: 1280, height: 800 } };
}
function fullSnapshotEvent() {
  return { type: 2, data: { node: { type: 0, tagName: "html" } } };
}
function incrementEvent(source = 2) {
  return { type: 3, data: { source, texts: [] } };
}

describe("createRrBatcher — 快照成组分型(C2)", () => {
  it("初始全量(isCheckout=false)也路由为 assist.rr.snapshot(C1 双死分支回归钉)", () => {
    // rrweb 2.3.1 定谳:record() 启动自带的初始全量快照 Meta/FullSnapshot
    // 双双带 isCheckout=false——按标志分型会永久丢首帧,S7 底座缓存恒空。
    const frames: PlannedRrFrame[] = [];
    const batcher = createRrBatcher({ emitFrame: (frame) => frames.push(frame) });
    batcher.accept(metaEvent(), false);
    batcher.accept(fullSnapshotEvent(), false);
    expect(frames).toHaveLength(1);
    expect(frames[0].type).toBe("assist.rr.snapshot");
    const parsed = JSON.parse(frames[0].data);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed[0].type).toBe(4);
    expect(parsed.some((event: { type: number }) => event.type === 2)).toBe(true);
  });

  it("周期 re-base(checkoutEveryNth 到点)后 assist.rr.snapshot 真出现", () => {
    const frames: PlannedRrFrame[] = [];
    const batcher = createRrBatcher({ emitFrame: (frame) => frames.push(frame) });
    // 400 个增量(计数到点)→ Meta(true)+FullSnapshot(true) 成组直发。
    for (let i = 0; i < RR_CHECKOUT_EVERY_NTH; i += 1) {
      batcher.accept(incrementEvent(), false);
    }
    expect(frames.every((frame) => frame.type === "assist.rr.event")).toBe(true);
    batcher.accept(metaEvent(), true);
    batcher.accept(fullSnapshotEvent(), true);
    const snapshot = frames.find((frame) => frame.type === "assist.rr.snapshot");
    expect(snapshot).toBeDefined();
    const parsed = JSON.parse(snapshot.data);
    expect(parsed[0].type).toBe(4);
    expect(parsed.some((event: { type: number }) => event.type === 2)).toBe(true);
  });

  it("增量保持逐事件 assist.rr.event;快照组不吞增量、增量不进快照帧", () => {
    const frames: PlannedRrFrame[] = [];
    const batcher = createRrBatcher({ emitFrame: (frame) => frames.push(frame) });
    batcher.accept(incrementEvent(), false);
    batcher.accept(metaEvent(), false);
    // Meta 攒组期间到达的增量,不得混进快照帧。
    batcher.accept(fullSnapshotEvent(), false);
    batcher.accept(incrementEvent(), false);
    batcher.flush();
    expect(frames.filter((frame) => frame.type === "assist.rr.snapshot")).toHaveLength(1);
    expect(frames.filter((frame) => frame.type === "assist.rr.event")).toHaveLength(2);
    expect(batcher.pendingCount()).toBe(0);
  });

  it("Meta 后未等到 FullSnapshot:组降级为增量批(不静默吞事件)", () => {
    const frames: PlannedRrFrame[] = [];
    const batcher = createRrBatcher({ emitFrame: (frame) => frames.push(frame) });
    batcher.accept(metaEvent(), false);
    // 理论不可达形态(rrweb 快照组背靠背 emit),兜底:Meta 按普通事件出批。
    batcher.accept(incrementEvent(), false);
    batcher.flush();
    expect(frames.every((frame) => frame.type === "assist.rr.event")).toBe(true);
    expect(frames).toHaveLength(2);
  });
});

describe("createRrBatcher — 单事件硬顶(M3)", () => {
  function payloadNearBytes(target: number): unknown {
    // 构造近似目标字节数的事件(中文字符,3 字节/字,顺带压字节口径)。
    const perChar = new TextEncoder().encode("中").length;
    const pad = "中".repeat(Math.ceil(target / perChar));
    return JSON.parse(JSON.stringify({ type: 2, data: { pad } }));
  }

  it("超硬顶单事件:丢弃+计数+节流日志+错误面提示", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const frames: PlannedRrFrame[] = [];
    const onOversize = vi.fn();
    const batcher = createRrBatcher({ emitFrame: (frame) => frames.push(frame), onOversize });
    const oversized = payloadNearBytes(RR_EVENT_HARD_CAP_BYTES + 1);
    const bytes = serializedEventSize(oversized);
    expect(bytes).toBeGreaterThan(RR_EVENT_HARD_CAP_BYTES);

    batcher.accept(oversized, false);
    batcher.accept(oversized, false); // 节流窗内第二发:只计数不再打日志
    batcher.flush();

    expect(frames).toHaveLength(0);
    expect(batcher.oversizeDropped()).toBe(2);
    expect(onOversize).toHaveBeenCalledTimes(2);
    expect(onOversize).toHaveBeenCalledWith(bytes);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it("快照组整组超硬顶同样丢弃(观看端等下一次 re-base 自愈)", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const frames: PlannedRrFrame[] = [];
    const batcher = createRrBatcher({ emitFrame: (frame) => frames.push(frame) });
    // Meta 顶格逼近软顶,FullSnapshot 卡在硬顶之下 → 单事件合法、整组越闸。
    const meta = { type: 4, data: { href: `https://x/${"m".repeat(RR_BATCH_SOFT_CAP_BYTES - 512)}` } };
    expect(serializedEventSize(meta)).toBeLessThan(RR_EVENT_HARD_CAP_BYTES);
    batcher.accept(meta, false);
    batcher.accept(payloadNearBytes(RR_EVENT_HARD_CAP_BYTES - 128), false);
    expect(frames.filter((frame) => frame.type === "assist.rr.snapshot")).toHaveLength(0);
    expect(batcher.oversizeDropped()).toBeGreaterThan(0);
    warnSpy.mockRestore();
  });
});

// ── bootstrap 注入源(M2:nav 只在真实整页导航发)────────────────

type BootstrapSandbox = {
  navCalls: string[];
  listeners: Map<string, Array<() => void>>;
  history: { pushState: (...args: unknown[]) => void; replaceState: (...args: unknown[]) => void };
  /** boot 前的 history 函数原件(证明 bootstrap 没有包壳改写)。 */
  pristineHistory: { pushState: (...args: unknown[]) => void; replaceState: (...args: unknown[]) => void };
  timeouts: Array<() => void>;
  parentHooks: Record<string, unknown>;
};

// runBootstrapInSandbox 把 bootstrap 源码放进最小假窗沙箱求值(new Function
// 传 window 形参遮蔽全局),返回探针:nav 调用/事件监听表/record 选项/兜底
// 定时器。这就是 M2「nav 只在 beforeunload 发」的行为级测试载体。
// initialRecord 在求值前装进假窗(start() 在 bootstrap 执行的瞬间就要能
// 命中 rrwebRecord,轮询兜底是给真实 DOM 的时序竞态用的)。
function runBootstrapInSandbox(source: string, initialRecord?: unknown): BootstrapSandbox {
  const navCalls: string[] = [];
  const listeners = new Map<string, Array<() => void>>();
  const pristinePushState = (..._args: unknown[]) => {
    void _args;
  };
  const pristineReplaceState = (..._args: unknown[]) => {
    void _args;
  };
  const history = { pushState: pristinePushState, replaceState: pristineReplaceState };
  const timeouts: Array<() => void> = [];
  const parentHooks: Record<string, unknown> = {
    __assistRrEmit: vi.fn(),
    __assistRrNav: (url: string) => navCalls.push(url),
  };
  const fakeWindow = {
    location: { href: "https://mirror.invalid/settings" },
    history,
    parent: parentHooks,
    rrwebRecord: initialRecord,
    addEventListener: (type: string, fn: () => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };
  const boot = new Function("window", "setTimeout", "setInterval", "clearInterval", source);
  boot(
    fakeWindow,
    (fn: () => void) => {
      timeouts.push(fn);
      return 0;
    },
    () => 0,
    () => undefined,
  );
  return {
    navCalls,
    listeners,
    history,
    pristineHistory: { pushState: pristinePushState, replaceState: pristineReplaceState },
    timeouts,
    parentHooks,
  };
}

function makeRecordSpy() {
  return Object.assign(vi.fn(() => () => undefined), {
    takeFullSnapshot: vi.fn(),
  });
}

describe("buildBootstrapSource — SPA nav 不再误发(M2)", () => {
  it("源码里没有 history API/popstate/hashchange 钩,只挂 beforeunload", () => {
    const source = buildBootstrapSource();
    // 钉代码形状(注释里的散文提及不算):history API 三钩 + popstate/
    // hashchange 监听一律不得出现在注入源里。
    expect(source).not.toContain("history.pushState");
    expect(source).not.toContain("history.replaceState");
    expect(source).not.toContain('addEventListener("popstate"');
    expect(source).not.toContain('addEventListener("hashchange"');
    expect(source).toContain('addEventListener("beforeunload", navOut)');
    expect(source).toContain(`var CHECKOUT_EVERY_NTH = ${RR_CHECKOUT_EVERY_NTH};`);
    expect(source).toContain("checkoutEveryNth: CHECKOUT_EVERY_NTH");
    // 降帧纪律(spec §14.7)随 C2 重构保持不变。
    expect(source).toContain("inlineStylesheet: false");
    expect(source).toContain("recordCanvas: false");
    expect(source).toContain("collectFonts: false");
  });

  it("行为级:pushState/replaceState 零 assist.nav;beforeunload 才发一拍", () => {
    const sandbox = runBootstrapInSandbox(buildBootstrapSource(), makeRecordSpy());

    sandbox.history.pushState({}, "", "/spa-route-1");
    sandbox.history.replaceState({}, "", "/spa-route-2");
    expect(sandbox.navCalls).toHaveLength(0);
    // 未被包壳:history API 与 boot 前原件同一引用(M2 的行为级证据)。
    expect(sandbox.history.pushState).toBe(sandbox.pristineHistory.pushState);
    expect(sandbox.history.replaceState).toBe(sandbox.pristineHistory.replaceState);

    const beforeunload = sandbox.listeners.get("beforeunload") ?? [];
    expect(beforeunload).toHaveLength(1);
    beforeunload.forEach((fn) => fn());
    expect(sandbox.navCalls).toEqual(["https://mirror.invalid/settings"]);
    expect(sandbox.listeners.has("popstate")).toBe(false);
    expect(sandbox.listeners.has("hashchange")).toBe(false);
  });
});

describe("buildBootstrapSource — 全量快照首帧兜底(C2 ①)", () => {
  it("record 选项带 checkoutEveryNth(参数化注入);未见到快照时兜底 takeFullSnapshot(true)", () => {
    // 参数化注入常量:调用方可换步长(测试钉住非默认值也真实落源)。
    expect(buildBootstrapSource(50)).toContain("var CHECKOUT_EVERY_NTH = 50;");
    const record = makeRecordSpy();
    const sandbox = runBootstrapInSandbox(buildBootstrapSource(), record);

    expect(record).toHaveBeenCalledTimes(1);
    const options = record.mock.calls[0][0] as Record<string, unknown>;
    expect(options.checkoutEveryNth).toBe(RR_CHECKOUT_EVERY_NTH);
    expect(typeof options.emit).toBe("function");

    // 1.2s 兜底定时器:窗口 load 一直没来(初始全量没出)→ 显式补一拍,
    // isCheckout=true(2.3.1 API:takeFullSnapshot 挂在 record 函数本体)。
    expect(sandbox.timeouts).toHaveLength(1);
    sandbox.timeouts[0]();
    expect(record.takeFullSnapshot).toHaveBeenCalledTimes(1);
    expect(record.takeFullSnapshot).toHaveBeenCalledWith(true);
  });

  it("已见到 Meta(type 4)时兜底不重复出全量(正常路径零重复开销)", () => {
    const record = makeRecordSpy();
    const sandbox = runBootstrapInSandbox(buildBootstrapSource(), record);
    const options = record.mock.calls[0][0] as { emit: (event: unknown, isCheckout: boolean) => void };

    // 正常路径:record() 启动自带初始全量,Meta 先行。
    options.emit({ type: 4, data: { href: "https://x/y" } }, false);
    sandbox.timeouts[0]();
    expect(record.takeFullSnapshot).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
