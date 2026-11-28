/**
 * Inline-SVG architecture blueprints for /architecture.
 * Server components — pure markup, no hooks. Nodes are icon-first using
 * hand-drawn stroke glyphs (zero remote deps — no icon webfont), edges carry
 * short protocol badges instead of sentences. Node titles come via props.
 */

export type DiagramLabels = Record<string, string>;

const NODE_H = 84;

/** Hand-drawn 24×24 stroke glyphs — blueprint style, no webfont needed. */
const GLYPHS: Record<string, React.ReactNode> = {
  smartphone: (
    <>
      <rect x="7.5" y="2.5" width="9" height="19" rx="2" />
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
  database: (
    <>
      <ellipse cx="12" cy="5.5" rx="7.5" ry="2.8" />
      <path d="M4.5,5.5 v13 c0,1.55 3.36,2.8 7.5,2.8 s7.5,-1.25 7.5,-2.8 v-13" />
      <path d="M4.5,12 c0,1.55 3.36,2.8 7.5,2.8 s7.5,-1.25 7.5,-2.8" />
    </>
  ),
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
  x: number;
  y: number;
  w: number;
  num: string;
  icon: keyof typeof GLYPHS;
  title: string;
  cloud?: boolean;
};

function Node({ x, y, w, num, icon, title, cloud }: NodeProps) {
  const cx = x + w / 2;
  return (
    <g className={cloud ? "an-cloud" : undefined}>
      <title>{title}</title>
      <rect className={cloud ? "an-box an-box-cld" : "an-box"} x={x} y={y} width={w} height={NODE_H} rx={12} />
      <text className="at-num" x={x + 12} y={y + 20}>
        {num}
      </text>
      <Glyph name={icon} cx={cx} cy={y + 36} />
      <text className="at-node-t" x={cx} y={y + 70} textAnchor="middle">
        {title}
      </text>
    </g>
  );
}

/** Protocol badge pinned on a wire — latin token, locale-free. */
function Tag({ x, y, t, tone }: { x: number; y: number; t: string; tone: "a" | "t" | "d" }) {
  const w = t.length * 7.4 + 16;
  return (
    <g className={`tag-${tone}`}>
      <rect className="tag-box" x={x - w / 2} y={y - 11} width={w} height={20} rx={10} />
      <text className="tag-txt" x={x} y={y + 4} textAnchor="middle">
        {t}
      </text>
    </g>
  );
}

/** ARCH-01 — the full sheet: devices ↔ network ↔ cloud, icon-first. */
export function OverviewDiagram({ L }: { L: DiagramLabels }) {
  return (
    <div className="arch-fig-scroll">
      <svg
        className="arch-fig"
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

        {/* devices */}
        <Node x={70} y={120} w={240} num="01" icon="smartphone" title={L.phone} />
        <Node x={70} y={330} w={240} num="02" icon="computer" title={L.pc} />
        <Node x={70} y={560} w={240} num="03" icon="devices" title={L.peer} />

        {/* cloud */}
        <Node x={890} y={180} w={240} num="04" icon="dns" title={L.ps} cloud />
        <Node x={890} y={330} w={240} num="05" icon="ai" title={L.llm} cloud />
        <Node x={890} y={460} w={240} num="06" icon="relay" title={L.piko} cloud />
        <Node x={890} y={590} w={240} num="07" icon="database" title={L.cos} cloud />

        {/* wires */}
        <line className="ae ae-session" x1={310} y1={160} x2={890} y2={212} markerEnd="url(#m-accent)" markerStart="url(#m-accent)" />
        <line className="ae ae-session" x1={310} y1={372} x2={890} y2={240} markerEnd="url(#m-accent)" markerStart="url(#m-accent)" />
        <line className="ae ae-tunnel" x1={310} y1={400} x2={890} y2={374} markerEnd="url(#m-tunnel)" />
        <line className="ae ae-tunnel" x1={310} y1={432} x2={890} y2={494} markerEnd="url(#m-tunnel)" />
        <line className="ae ae-data" x1={310} y1={454} x2={890} y2={624} markerEnd="url(#m-data)" />

        {/* mesh carriers between 02 and 03 */}
        <line className="ae ae-session" x1={130} y1={414} x2={130} y2={560} markerEnd="url(#m-accent)" markerStart="url(#m-accent)" />
        <line className="ae ae-data" x1={190} y1={414} x2={190} y2={560} markerEnd="url(#m-data)" markerStart="url(#m-data)" />
        <line className="ae ae-tunnel ae-dotted" x1={250} y1={414} x2={250} y2={560} markerEnd="url(#m-tunnel)" markerStart="url(#m-tunnel)" />
        <path className="ae ae-tunnel ae-dotted" d="M250,472 C490,566 650,548 890,500" markerEnd="url(#m-tunnel)" fill="none" />
        <text className="tag-mini tm-a" x={148} y={486}>{L.tLan}</text>
        <text className="tag-mini tm-d" x={208} y={512}>{L.tUdp}</text>
        <text className="tag-mini tm-t" x={268} y={538}>{L.tPiko}</text>

        {/* protocol badges on the wires */}
        <Tag x={600} y={176} t="REST·WS" tone="a" />
        <Tag x={600} y={294} t="WS" tone="a" />
        <Tag x={600} y={374} t="LLM" tone="t" />
        <Tag x={600} y={452} t="TUN" tone="t" />
        <Tag x={600} y={520} t="COS" tone="d" />

        {/* signal packets — animated dashes flowing along each wire */}
        <line className="pkt pkt-a" x1={310} y1={160} x2={890} y2={212} />
        <line className="pkt pkt-a pkt-late" x1={310} y1={372} x2={890} y2={240} />
        <line className="pkt pkt-t" x1={310} y1={400} x2={890} y2={374} />
        <line className="pkt pkt-t pkt-late" x1={310} y1={432} x2={890} y2={494} />
        <line className="pkt pkt-d" x1={310} y1={454} x2={890} y2={624} />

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

        <Node x={60} y={118} w={240} num="01" icon="computer" title={L.pc} />
        <Node x={900} y={118} w={240} num="02" icon="devices" title={L.peer} />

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
