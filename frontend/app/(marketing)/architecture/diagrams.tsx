/**
 * Inline-SVG architecture blueprints for /architecture.
 * SheetBase is the shared, pure sheet: scenario="topo" renders the static
 * blueprint (always-on packets); a demo scenario + step lights specific
 * nodes/wires for the tabbed walkthroughs (see TopologyExplorer).
 * Nodes are icon-first using hand-drawn stroke glyphs (zero remote deps).
 */

export type DiagramLabels = Record<string, string>;

const NODE_H = 84;

export const NODE_POS = {
  phone: { x: 70, y: 120 },
  pc: { x: 70, y: 330 },
  peer: { x: 70, y: 560 },
  ps: { x: 890, y: 180 },
  llm: { x: 890, y: 330 },
  piko: { x: 890, y: 460 },
  tx: { x: 890, y: 590 },
} as const;

export type NodeId = keyof typeof NODE_POS;
const NODE_W = 240;

/** Hand-drawn 24×24 stroke glyphs — blueprint style, no webfont needed. */
const GLYPHS: Record<string, React.ReactNode> = {
  smartphone: (
    <>
      <rect x="7.5" y="2.5" width="9" height="19" rx="2" />
      <path d="M10.5,5.2 h3" />
      <path d="M10.5,18.5 h3" />
    </>
  ),
  computer: (
    <>
      <rect x="3" y="4.5" width="18" height="12.5" rx="2" />
      <path d="M9,21 h6 M12,17 v4" />
    </>
  ),
  devices: (
    <>
      <rect x="4" y="3" width="8.5" height="15" rx="2" />
      <path d="M6.8,15 h2.4" />
      <rect x="14.5" y="8" width="6.5" height="10" rx="1.5" />
      <path d="M17.75,18 v2.5" />
    </>
  ),
  dns: (
    <>
      <rect x="3.5" y="4" width="17" height="7" rx="1.5" />
      <rect x="3.5" y="14" width="17" height="7" rx="1.5" />
      <path d="M7,7.5 h0.01 M7,17.5 h0.01" />
      <path d="M13,7.5 h4 M13,17.5 h4" />
    </>
  ),
  ai: (
    <>
      <path d="M12,3.5 L13.9,10.1 L20.5,12 L13.9,13.9 L12,20.5 L10.1,13.9 L3.5,12 L10.1,10.1 Z" />
      <path d="M18.5,3 v3 M17,4.5 h3" />
    </>
  ),
  relay: (
    <>
      <circle cx="5.5" cy="18" r="2.6" />
      <circle cx="18.5" cy="6" r="2.6" />
      <path d="M8,15.8 C10.5,13.5 13.5,10.5 16.2,8" />
      <path d="M16.2,8 l-2.9,0.2 M16.2,8 l-0.2,2.9" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5,12 h17" />
      <ellipse cx="12" cy="12" rx="4" ry="8.5" />
    </>
  ),
  shield: (
    <>
      <path d="M12,3 L19,5.5 V11 c0,4.8 -3.4,7.8 -7,9.5 C8.4,18.8 5,15.8 5,11 V5.5 Z" />
      <path d="M9,11.5 l2.2,2.2 L15.5,9.5" />
    </>
  ),
  split: (
    <>
      <path d="M12,21 v-6" />
      <path d="M12,15 c0,-3.2 4.5,-2.8 4.5,-6" />
      <path d="M12,15 c0,-3.2 -4.5,-2.8 -4.5,-6" />
      <path d="M14.8,7.5 l1.7,-2.3 1.2,2.7" />
      <path d="M9.2,7.5 L7.5,5.2 6.3,7.9" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="12" r="3.6" />
      <path d="M11.6,12 h8.5 M17.2,12 v3.4 M19.9,12 v2.4" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M7,9 l3.5,3 L7,15" />
      <path d="M12.5,15.5 h4.5" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="5.5" rx="7.5" ry="2.8" />
      <path d="M4.5,5.5 v13 c0,1.55 3.36,2.8 7.5,2.8 s7.5,-1.25 7.5,-2.8 v-13" />
      <path d="M4.5,12 c0,1.55 3.36,2.8 7.5,2.8 s7.5,-1.25 7.5,-2.8" />
    </>
  ),
};

const NODE_ICONS: Record<NodeId, string> = {
  phone: "smartphone",
  pc: "computer",
  peer: "devices",
  ps: "dns",
  llm: "ai",
  piko: "relay",
  tx: "database",
};

function Glyph({ name, cx, cy, size = 30 }: { name: string; cx: number; cy: number; size?: number }) {
  const s = size / 24;
  return (
    <g className="an-glyph" transform={`translate(${cx - size / 2},${cy - size / 2}) scale(${s})`}>
      {GLYPHS[name]}
    </g>
  );
}

type NodeProps = {
  id: NodeId;
  num: string;
  title: string;
  lit?: boolean;
  cloud?: boolean;
  pingKey?: string;
};

function Node({ id, num, title, lit, cloud, pingKey }: NodeProps) {
  const { x, y } = NODE_POS[id];
  return (
    <g className={`an-n${lit ? " an-n-lit" : ""}`}>
      <title>{title}</title>
      {lit && pingKey && <rect key={pingKey} className="node-ping" x={x - 7} y={y - 7} width={NODE_W + 14} height={NODE_H + 14} rx={18} />}
      <rect
        className={cloud ? "an-box an-box-cld" : "an-box"}
        x={x}
        y={y}
        width={NODE_W}
        height={NODE_H}
        rx={12}
      />
      <text className="at-num" x={x + 12} y={y + 20}>
        {num}
      </text>
      <Glyph name={NODE_ICONS[id]} cx={x + NODE_W / 2} cy={y + 36} />
      <text className="at-node-t" x={x + NODE_W / 2} y={y + 70} textAnchor="middle">
        {title}
      </text>
    </g>
  );
}

/** Protocol badge pinned on a wire — latin token, locale-free. */
function Tag({ x, y, t, tone, klass }: { x: number; y: number; t: string; tone: "a" | "t" | "d"; klass?: string }) {
  const w = t.length * 7.4 + 16;
  return (
    <g className={`tag-${tone}${klass ? ` ${klass}` : ""}`}>
      <rect className="tag-box" x={x - w / 2} y={y - 11} width={w} height={20} rx={10} />
      <text className="tag-txt" x={x} y={y + 4} textAnchor="middle">
        {t}
      </text>
    </g>
  );
}

/* ---------------- demo walkthroughs ---------------- */

type Tone = "a" | "t" | "d";
type Seg = { x1: number; y1: number; x2: number; y2: number; tone: Tone; d?: string };
type Mark = { x: number; y: number; t: "✕" | "✓"; tone: Tone };
type StepDef = { nodes: NodeId[]; segs: string[]; mark?: Mark; ms?: number };

const DEMO_SEGS: Record<string, Seg> = {
  phone_ps: { x1: 310, y1: 160, x2: 890, y2: 212, tone: "a" },
  ps_agent: { x1: 310, y1: 372, x2: 890, y2: 240, tone: "a" },
  ps_agent_rev: { x1: 890, y1: 240, x2: 310, y2: 372, tone: "a" },
  phone_ps_rev: { x1: 890, y1: 212, x2: 310, y2: 160, tone: "a" },
  agent_llm: { x1: 310, y1: 400, x2: 890, y2: 374, tone: "t" },
  agent_piko: { x1: 310, y1: 432, x2: 890, y2: 494, tone: "t" },
  agent_tx: { x1: 310, y1: 454, x2: 890, y2: 624, tone: "a" },
  lan: { x1: 130, y1: 414, x2: 130, y2: 560, tone: "a" },
  udp: { x1: 190, y1: 414, x2: 190, y2: 560, tone: "d" },
  relay_rail: { x1: 250, y1: 414, x2: 250, y2: 560, tone: "t" },
  relay_hop: { x1: 0, y1: 0, x2: 0, y2: 0, tone: "t", d: "M250,472 C490,566 650,548 890,500" },
};

export const SCENARIOS: Record<"chat" | "replay" | "mesh" | "file" | "forward" | "terminal", StepDef[]> = {
  chat: [
    { nodes: ["phone"], segs: [] , ms: 1400 },
    { nodes: ["phone", "ps"], segs: ["phone_ps"] , ms: 1600 },
    { nodes: ["ps", "pc"], segs: ["ps_agent"] , ms: 1600 },
    { nodes: ["pc", "llm"], segs: ["agent_llm"] , ms: 1600 },
    { nodes: ["pc", "ps", "phone"], segs: ["ps_agent_rev", "phone_ps_rev"], mark: { x: 352, y: 190, t: "✓", tone: "a" } , ms: 2600 },
  ],
  replay: [
    { nodes: ["pc"], segs: [] , ms: 1400 },
    { nodes: ["pc", "ps"], segs: ["ps_agent_rev"] , ms: 1600 },
    { nodes: ["ps", "phone"], segs: ["phone_ps_rev"] , ms: 1600 },
    { nodes: ["phone", "ps", "pc"], segs: ["phone_ps_rev", "ps_agent_rev"], mark: { x: 352, y: 190, t: "✓", tone: "a" } , ms: 2600 },
  ],
  mesh: [
    { nodes: ["pc"], segs: [] , ms: 1400 },
    { nodes: ["pc", "peer"], segs: ["lan"] , ms: 1600 },
    { nodes: ["pc"], segs: [], mark: { x: 130, y: 487, t: "✕", tone: "d" } , ms: 1300 },
    { nodes: ["pc", "peer"], segs: ["udp"] , ms: 1600 },
    { nodes: ["pc"], segs: [], mark: { x: 190, y: 487, t: "✕", tone: "d" } , ms: 1300 },
    { nodes: ["pc", "piko", "peer"], segs: ["relay_rail", "relay_hop"] , ms: 1700 },
    { nodes: ["pc", "piko", "peer"], segs: ["relay_rail", "relay_hop"], mark: { x: 330, y: 556, t: "✓", tone: "a" } , ms: 2600 },
  ],
  forward: [
    { nodes: ["phone"], segs: [] , ms: 1400 },
    { nodes: ["phone", "ps"], segs: ["phone_ps"] , ms: 1600 },
    { nodes: ["ps", "pc"], segs: ["ps_agent"] , ms: 1600 },
    { nodes: ["pc", "piko"], segs: ["agent_piko"] , ms: 1700 },
    { nodes: ["ps", "pc"], segs: ["ps_agent_rev"] , ms: 1700 },
    { nodes: ["pc", "piko"], segs: ["agent_piko"], mark: { x: 845, y: 528, t: "✓", tone: "a" } , ms: 2600 },
  ],
  terminal: [
    { nodes: ["phone"], segs: [] , ms: 1400 },
    { nodes: ["phone", "ps", "pc"], segs: ["phone_ps", "ps_agent"] , ms: 1700 },
    { nodes: ["pc"], segs: [] , ms: 1600 },
    { nodes: ["phone", "ps", "pc"], segs: ["ps_agent_rev", "phone_ps_rev"], mark: { x: 352, y: 190, t: "✓", tone: "a" } , ms: 2600 },
  ],
  file: [
    { nodes: ["pc"], segs: [] , ms: 1400 },
    { nodes: ["pc", "peer"], segs: ["lan"] , ms: 1600 },
    { nodes: ["pc"], segs: [], mark: { x: 130, y: 487, t: "✕", tone: "d" } , ms: 1300 },
    { nodes: ["pc", "tx"], segs: ["agent_tx"] , ms: 1700 },
    { nodes: ["pc", "tx", "peer"], segs: ["agent_tx"], mark: { x: 620, y: 560, t: "✓", tone: "a" } , ms: 2600 },
  ],
};

export type ScenarioId = "topo" | keyof typeof SCENARIOS;

export function scenarioSteps(id: Exclude<ScenarioId, "topo">): number {
  return SCENARIOS[id].length;
}

/* ---------------- the sheet ---------------- */

export function SheetBase({
  L,
  scenario = "topo",
  step = 0,
  pingKey = "",
}: {
  L: DiagramLabels;
  scenario?: ScenarioId;
  step?: number;
  pingKey?: string;
}) {
  const demo = scenario !== "topo";
  const def = demo ? SCENARIOS[scenario][Math.min(step, SCENARIOS[scenario].length - 1)] : null;
  const litNodes = new Set<NodeId>(def?.nodes ?? []);
  // ping only the nodes that ENTERED this beat (signal arrival, not a metronome)
  const prevDef = demo && step > 0 ? SCENARIOS[scenario][Math.min(step - 1, SCENARIOS[scenario].length - 1)] : null;
  const prevNodes = new Set<NodeId>(prevDef?.nodes ?? []);
  const isNew = (id: NodeId) => litNodes.has(id) && !prevNodes.has(id);
  // unknown seg keys are skipped instead of crashing the sheet
  const activeSegs = def ? def.segs.map((k) => DEMO_SEGS[k]).filter(Boolean) : [];

  // the transfer node keeps the legacy i18n key "cos" (renamed copy: aliang 传输通道)
  const nodeTitle = (id: NodeId) => L[id === "tx" ? "cos" : id] ?? id;

  return (
    <div className="arch-fig-scroll">
      <svg
        className={`arch-fig${demo ? " sheet-focus" : ""}`}
        viewBox="0 0 1200 700"
        role="img"
        aria-label={`ARCH-01 · ${L.devices} / ${L.network} / ${L.cloud}`}
      >
        <defs>
          <marker id="m-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="mk-accent" />
          </marker>
          <marker id="m-tunnel" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="mk-tunnel" />
          </marker>
          <marker id="m-data" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="mk-data" />
          </marker>
        </defs>

        {/* zone separators + headers */}
        <line className="az-sep" x1={390} y1={52} x2={390} y2={660} />
        <line className="az-sep" x1={815} y1={52} x2={815} y2={660} />
        <text className="at-zone" x={215} y={72} textAnchor="middle">{L.devices}</text>
        <text className="at-zone" x={602} y={72} textAnchor="middle">{L.network}</text>
        <text className="at-zone" x={1007} y={72} textAnchor="middle">{L.cloud}</text>
        <line className="az-rule" x1={70} y1={80} x2={360} y2={80} />
        <line className="az-rule" x1={430} y1={80} x2={780} y2={80} />
        <line className="az-rule" x1={890} y1={80} x2={1130} y2={80} />

        {/* base wires (f-* = carrier family, isolated via the legend) */}
        <g className="base-wires">
          <line className="ae ae-session f-a" x1={310} y1={160} x2={890} y2={212} markerEnd="url(#m-accent)" markerStart="url(#m-accent)" />
          <line className="ae ae-session f-a" x1={310} y1={372} x2={890} y2={240} markerEnd="url(#m-accent)" markerStart="url(#m-accent)" />
          <line className="ae ae-tunnel f-t" x1={310} y1={400} x2={890} y2={374} markerEnd="url(#m-tunnel)" />
          <line className="ae ae-tunnel f-t" x1={310} y1={432} x2={890} y2={494} markerEnd="url(#m-tunnel)" />
          <line className="ae ae-data f-d" x1={310} y1={454} x2={890} y2={624} markerEnd="url(#m-data)" />
          {/* mesh carriers between 02 and 03 */}
          <line className="ae ae-session f-a" x1={130} y1={414} x2={130} y2={560} markerEnd="url(#m-accent)" markerStart="url(#m-accent)" />
          <line className="ae ae-data f-d" x1={190} y1={414} x2={190} y2={560} markerEnd="url(#m-data)" markerStart="url(#m-data)" />
          <line className="ae ae-tunnel ae-dotted f-r" x1={250} y1={414} x2={250} y2={560} markerEnd="url(#m-tunnel)" markerStart="url(#m-tunnel)" />
          <path className="ae ae-tunnel ae-dotted f-r" d="M250,472 C490,566 650,548 890,500" markerEnd="url(#m-tunnel)" fill="none" />
        </g>
        <text className="tag-mini tm-a" x={148} y={486}>{L.tLan}</text>
        <text className="tag-mini tm-d" x={208} y={512}>{L.tUdp}</text>
        <text className="tag-mini tm-t" x={268} y={538}>{L.tPiko}</text>

        {/* protocol badges on the wires */}
        <Tag x={600} y={176} t="REST·WS" tone="a" />
        <Tag x={600} y={294} t="WS" tone="a" />
        <Tag x={600} y={374} t="LLM" tone="t" />
        <Tag x={600} y={452} t="TUN" tone="t" />
        <Tag x={600} y={520} t="TX" tone="d" />

        {/* nodes */}
        <Node id="phone" num="01" title={nodeTitle("phone")} lit={litNodes.has("phone")} pingKey={isNew("phone") ? pingKey : undefined} />
        <Node id="pc" num="02" title={nodeTitle("pc")} lit={litNodes.has("pc")} pingKey={isNew("pc") ? pingKey : undefined} />
        <Node id="peer" num="03" title={nodeTitle("peer")} lit={litNodes.has("peer")} pingKey={isNew("peer") ? pingKey : undefined} />
        <Node id="ps" num="04" title={nodeTitle("ps")} lit={litNodes.has("ps")} cloud pingKey={isNew("ps") ? pingKey : undefined} />
        <Node id="llm" num="05" title={nodeTitle("llm")} lit={litNodes.has("llm")} cloud pingKey={isNew("llm") ? pingKey : undefined} />
        <Node id="piko" num="06" title={nodeTitle("piko")} lit={litNodes.has("piko")} cloud pingKey={isNew("piko") ? pingKey : undefined} />
        <Node id="tx" num="07" title={nodeTitle("tx")} lit={litNodes.has("tx")} cloud pingKey={isNew("tx") ? pingKey : undefined} />

        {/* always-on packets, topography mode only */}
        {scenario === "topo" && (
          <g className="pkt-layer">
            <line className="pkt pkt-a" x1={310} y1={160} x2={890} y2={212} />
            <line className="pkt pkt-a pkt-late" x1={310} y1={372} x2={890} y2={240} />
            <line className="pkt pkt-t" x1={310} y1={400} x2={890} y2={374} />
            <line className="pkt pkt-t pkt-late" x1={310} y1={432} x2={890} y2={494} />
            <line className="pkt pkt-d" x1={310} y1={454} x2={890} y2={624} />
          </g>
        )}

        {/* demo overlay: active wires of the current step */}
        {demo &&
          activeSegs.map((s, i) =>
            s.d ? (
              <path key={i} className={`demo-wire dw-${s.tone}`} d={s.d} fill="none" markerEnd="url(#m-tunnel)" />
            ) : (
              <line key={i} className={`demo-wire dw-${s.tone}`} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} />
            ),
          )}
        {/* comet heads riding the active wires */}
        {demo &&
          activeSegs.map((s, i) => (
            <circle
              key={`c${i}`}
              className={`demo-comet ct-${s.tone}`}
              r={5}
              style={{ offsetPath: `path("${s.d ?? `M ${s.x1} ${s.y1} L ${s.x2} ${s.y2}`}")` }}
            />
          ))}

        {/* probe result mark on the current step */}
        {demo && def?.mark && <Tag x={def.mark.x} y={def.mark.y} t={def.mark.t} tone={def.mark.tone} klass="tag-mark" />}

        {/* sheet stamps */}
        <path className="az-mark" d="M28,20 v16 M20,28 h16" />
        <path className="az-mark" d="M1172,20 v16 M1164,28 h16" />
        <path className="az-mark" d="M28,664 v16 M20,672 h16" />
        <path className="az-mark" d="M1172,664 v16 M1164,672 h16" />
        <text className="at-stamp" x={52} y={689}>{L.gridNote}</text>
        <text className="at-stamp" x={1148} y={689} textAnchor="end">{L.sheetNo}</text>
      </svg>
    </div>
  );
}

/** ARCH-02 — the three mesh carriers between two devices, icon-first. */
export function MeshDiagram({ L }: { L: DiagramLabels }) {
  return (
    <div className="arch-fig-scroll">
      <svg className="arch-fig" viewBox="0 0 1200 360" role="img" aria-label={`ARCH-02 · ${L.lanLabel}`}>
        <defs>
          <marker id="m2-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="mk-accent" />
          </marker>
          <marker id="m2-tunnel" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="mk-tunnel" />
          </marker>
          <marker id="m2-data" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="mk-data" />
          </marker>
        </defs>

        <g className="an-n">
          <title>{L.pc}</title>
          <rect className="an-box" x={60} y={118} width={240} height={NODE_H} rx={12} />
          <text className="at-num" x={72} y={138}>01</text>
          <Glyph name="computer" cx={180} cy={154} />
          <text className="at-node-t" x={180} y={188} textAnchor="middle">{L.pc}</text>
        </g>
        <g className="an-n">
          <title>{L.peer}</title>
          <rect className="an-box" x={900} y={118} width={240} height={NODE_H} rx={12} />
          <text className="at-num" x={912} y={138}>02</text>
          <Glyph name="devices" cx={1020} cy={154} />
          <text className="at-node-t" x={1020} y={188} textAnchor="middle">{L.peer}</text>
        </g>

        {/* LAN direct */}
        <line className="ae ae-session" x1={300} y1={150} x2={900} y2={150} markerEnd="url(#m2-accent)" markerStart="url(#m2-accent)" />
        <Tag x={600} y={150} t="LAN" tone="a" />
        <text className="at-note at-bg" x={600} y={176} textAnchor="middle">{L.lanNote}</text>

        {/* UDP punch */}
        <line className="ae ae-data" x1={300} y1={185} x2={900} y2={185} markerEnd="url(#m2-data)" markerStart="url(#m2-data)" />
        <Tag x={600} y={185} t="UDP" tone="d" />
        <text className="at-note at-bg" x={600} y={211} textAnchor="middle">{L.udpNote}</text>

        {/* piko relay via cloud chip */}
        <path
          className="ae ae-tunnel ae-dotted"
          d="M300,196 C520,300 680,300 900,196"
          fill="none"
          markerEnd="url(#m2-tunnel)"
          markerStart="url(#m2-tunnel)"
        />
        <rect className="an-chip" x={522} y={242} width={156} height={48} rx={24} />
        <Glyph name="relay" cx={600} cy={264} size={20} />
        <text className="tag-mini tm-t" x={600} y={284} textAnchor="middle">PIKO</text>
        <text className="at-note" x={600} y={330} textAnchor="middle">{L.relayNote}</text>

        {/* signal packets — LAN and relay carry traffic; punch stays still */}
        <line className="pkt pkt-a" x1={300} y1={150} x2={900} y2={150} />
        <path className="pkt pkt-t pkt-late" d="M300,196 C520,300 680,300 900,196" fill="none" />

        {/* sheet stamps */}
        <path className="az-mark" d="M28,316 v14 M21,323 h14" />
        <path className="az-mark" d="M1172,316 v14 M1165,323 h14" />
        <text className="at-stamp" x={52} y={349}>{L.gridNote}</text>
        <text className="at-stamp" x={1148} y={349} textAnchor="end">{L.sheetNo}</text>
      </svg>
    </div>
  );
}

/** ARCH-03 — the port-forwarding chain as a station line: visitor to local port. */
export function ForwardDiagram({ L }: { L: Record<string, string> }) {
  const stations: { x: number; icon: string; label: string; num: string }[] = [
    { x: 90, icon: "globe", label: L.stVisitor, num: "01" },
    { x: 236, icon: "globe", label: L.stDomain, num: "02" },
    { x: 382, icon: "shield", label: L.stNginx, num: "03" },
    { x: 527, icon: "relay", label: L.stFrp, num: "04" },
    { x: 673, icon: "dns", label: L.stIngress, num: "05" },
    { x: 819, icon: "split", label: L.stGateway, num: "06" },
    { x: 964, icon: "key", label: L.stPiko, num: "07" },
    { x: 1110, icon: "computer", label: L.stLocal, num: "08" },
  ];
  const Y = 168;
  const segTones: ("e" | "f" | "c" | "r")[] = ["e", "f", "f", "f", "c", "c", "r"];
  const segClass = { e: "ae ae-data", f: "ae ae-tunnel", c: "ae ae-session", r: "ae ae-tunnel ae-dotted" };
  return (
    <div className="arch-fig-scroll">
      <svg className="arch-fig" viewBox="0 0 1200 300" role="img" aria-label={`ARCH-03 · ${L.stVisitor} → ${L.stLocal}`}>
        <defs>
          <marker id="m3-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="mk-accent" />
          </marker>
          <marker id="m3-tunnel" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="mk-tunnel" />
          </marker>
        </defs>

        {/* zone hint */}
        <line className="az-sep" x1={600} y1={54} x2={600} y2={252} />
        <text className="at-zone" x={330} y={72} textAnchor="middle">{L.fzEdge}</text>
        <text className="at-zone" x={880} y={72} textAnchor="middle">{L.fzCluster}</text>

        {/* through-line + packet, under the stations */}
        <line className="ae ae-data" x1={90} y1={Y} x2={1110} y2={Y} opacity={0.25} />
        <line className="pkt pkt-a" x1={90} y1={Y} x2={1110} y2={Y} />

        {segTones.map((tone, i) => {
          const x1 = stations[i].x + 28;
          const x2 = stations[i + 1].x - 28;
          const cls = segClass[tone];
          return (
            <line key={i} className={cls} x1={x1} y1={Y} x2={x2} y2={Y} markerEnd={tone === "r" ? "url(#m3-tunnel)" : tone === "c" ? "url(#m3-accent)" : undefined} />
          );
        })}

        {stations.map((s) => (
          <g key={s.num} className="an-n">
            <title>{s.label}</title>
            <circle className="an-box an-box-cld" cx={s.x} cy={Y} r={26} />
            <text className="at-num" x={s.x - 12} y={Y - 30}>{s.num}</text>
            <Glyph name={s.icon} cx={s.x} cy={Y} size={26} />
            <text className="at-node-t" x={s.x} y={Y + 52} textAnchor="middle">{s.label}</text>
          </g>
        ))}

        {/* ticket annotation above the verify station */}
        <text className="tag-mini tm-t" x={964} y={118} textAnchor="middle">ES256</text>

        {/* sheet stamps */}
        <path className="az-mark" d="M28,266 v14 M21,273 h14" />
        <path className="az-mark" d="M1172,266 v14 M1165,273 h14" />
        <text className="at-stamp" x={52} y={293}>{L.gridNote}</text>
        <text className="at-stamp" x={1148} y={293} textAnchor="end">{L.sheetNo3}</text>
      </svg>
    </div>
  );
}

/** ARCH-04 — terminal: two entries (phone / web) into one in-agent PTY. */
export function TerminalDiagram({ L }: { L: Record<string, string> }) {
  return (
    <div className="arch-fig-scroll">
      <svg className="arch-fig" viewBox="0 0 1200 300" role="img" aria-label={`ARCH-04 · ${L.pty}`}>
        <defs>
          <marker id="m4-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="mk-accent" />
          </marker>
          <marker id="m4-data" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="mk-data" />
          </marker>
        </defs>

        <g className="an-n">
          <title>{L.tPhone}</title>
          <rect className="an-box" x={60} y={44} width={240} height={84} rx={12} />
          <text className="at-num" x={72} y={64}>01</text>
          <Glyph name="smartphone" cx={180} cy={80} />
          <text className="at-node-t" x={180} y={114} textAnchor="middle">{L.tPhone}</text>
        </g>
        <g className="an-n">
          <title>{L.tWeb}</title>
          <rect className="an-box" x={60} y={172} width={240} height={84} rx={12} />
          <text className="at-num" x={72} y={192}>02</text>
          <Glyph name="devices" cx={180} cy={208} />
          <text className="at-node-t" x={180} y={242} textAnchor="middle">{L.tWeb}</text>
        </g>

        {/* the two entries converge on one PTY */}
        <line className="ae ae-session" x1={300} y1={86} x2={700} y2={122} markerEnd="url(#m4-accent)" />
        <line className="ae ae-data" x1={300} y1={214} x2={700} y2={178} markerEnd="url(#m4-data)" />
        <text className="at-note at-bg" x={430} y={88} textAnchor="middle">{L.tPhoneNote}</text>
        <text className="at-note at-bg" x={430} y={216} textAnchor="middle">{L.tWebNote}</text>

        <g className="an-n an-cloud">
          <title>{L.pty}</title>
          <rect className="an-box an-box-cld" x={700} y={96} width={380} height={110} rx={12} />
          <text className="at-num" x={714} y={118}>03</text>
          <Glyph name="terminal" cx={808} cy={140} size={34} />
          <text className="at-title" x={940} y={138} textAnchor="middle">{L.pty}</text>
          <text className="at-sub" x={940} y={158} textAnchor="middle">{L.ptySub}</text>
        </g>

        {/* replay back to phone */}
        <path className="ae ae-dotted ae-session" d="M700,206 C520,276 420,262 310,150" markerEnd="url(#m4-accent)" fill="none" />
        <text className="at-note" x={520} y={272} textAnchor="middle">{L.tReplay}</text>

        {/* packets */}
        <line className="pkt pkt-a" x1={300} y1={86} x2={700} y2={122} />
        <line className="pkt pkt-d pkt-late" x1={300} y1={214} x2={700} y2={178} />

        {/* sheet stamps */}
        <path className="az-mark" d="M28,266 v14 M21,273 h14" />
        <path className="az-mark" d="M1172,266 v14 M1165,273 h14" />
        <text className="at-stamp" x={52} y={293}>{L.gridNote}</text>
        <text className="at-stamp" x={1148} y={293} textAnchor="end">{L.sheetNo4}</text>
      </svg>
    </div>
  );
}
