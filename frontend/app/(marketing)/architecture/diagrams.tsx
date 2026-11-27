/**
 * Inline-SVG architecture blueprints for /architecture.
 * Server components — pure markup, no hooks; all copy arrives via props so
 * zh/en share the same geometry. Text styling lives in editorial.css under
 * .editorial .arch-fig (at-* classes), edge styles under .arch-fig (ae-*).
 */

export type DiagramLabels = Record<string, string>;

type NodeProps = {
  x: number;
  y: number;
  w: number;
  h: number;
  num: string;
  title: string;
  sub: string;
  cloud?: boolean;
};

function Node({ x, y, w, h, num, title, sub, cloud }: NodeProps) {
  const cx = x + w / 2;
  return (
    <g className={cloud ? "an-cloud" : undefined}>
      <rect className={cloud ? "an-box an-box-cld" : "an-box"} x={x} y={y} width={w} height={h} rx={10} />
      <text className="at-num" x={x + 14} y={y + 22}>
        {num}
      </text>
      <text className="at-title" x={cx} y={y + h / 2 - 4} textAnchor="middle">
        {title}
      </text>
      <text className="at-sub" x={cx} y={y + h / 2 + 16} textAnchor="middle">
        {sub}
      </text>
    </g>
  );
}

/** ARCH-01 — the full sheet: devices ↔ network ↔ cloud. */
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

        {/* zone separators + titles */}
        <line className="az-sep" x1={390} y1={52} x2={390} y2={660} />
        <line className="az-sep" x1={815} y1={52} x2={815} y2={660} />
        <text className="at-zone" x={215} y={72} textAnchor="middle">{L.devices}</text>
        <text className="at-zone" x={602} y={72} textAnchor="middle">{L.network}</text>
        <text className="at-zone" x={1007} y={72} textAnchor="middle">{L.cloud}</text>

        {/* devices */}
        <Node x={70} y={110} w={240} h={96} num="01" title={L.phone} sub={L.phoneSub} />
        <Node x={70} y={330} w={240} h={124} num="02" title={L.pc} sub={L.pcSub} />
        <Node x={70} y={560} w={240} h={96} num="03" title={L.peer} sub={L.peerSub} />

        {/* cloud */}
        <Node x={890} y={170} w={240} h={104} num="04" title={L.ps} sub={L.psSub} cloud />
        <Node x={890} y={330} w={240} h={80} num="05" title={L.llm} sub={L.llmSub} cloud />
        <Node x={890} y={460} w={240} h={92} num="06" title={L.piko} sub={L.pikoSub} cloud />
        <Node x={890} y={595} w={240} h={70} num="07" title={L.cos} sub={L.cosSub} cloud />

        {/* E1 phone <-> PhoneServer */}
        <line className="ae ae-session" x1={310} y1={158} x2={890} y2={222} markerEnd="url(#m-accent)" markerStart="url(#m-accent)" />
        <text className="at-label at-bg" x={600} y={172} textAnchor="middle">{L.ePhone}</text>

        {/* E2 PC <-> PhoneServer (dial-in + dispatch/replay) */}
        <line className="ae ae-session" x1={310} y1={375} x2={890} y2={240} markerEnd="url(#m-accent)" markerStart="url(#m-accent)" />
        <text className="at-label at-bg" x={600} y={286} textAnchor="middle">{L.eAgent}</text>
        <text className="at-note at-bg" x={600} y={303} textAnchor="middle">{L.eDown}</text>

        {/* E3 PC -> platform gateway (model channel) */}
        <line className="ae ae-tunnel" x1={310} y1={398} x2={890} y2={370} markerEnd="url(#m-tunnel)" />
        <text className="at-label at-bg" x={600} y={362} textAnchor="middle">{L.eLlm}</text>

        {/* E4 PC -> piko (endpoint registration) */}
        <line className="ae ae-tunnel" x1={310} y1={432} x2={890} y2={495} markerEnd="url(#m-tunnel)" />
        <text className="at-label at-bg" x={600} y={448} textAnchor="middle">{L.ePiko}</text>

        {/* E5 PC -> COS (chunked upload) */}
        <line className="ae ae-data" x1={310} y1={454} x2={890} y2={622} markerEnd="url(#m-data)" />
        <text className="at-label at-bg" x={608} y={524} textAnchor="middle">{L.eCos}</text>

        {/* mesh carriers between 02 and 03 */}
        <line className="ae ae-session" x1={130} y1={454} x2={130} y2={560} markerEnd="url(#m-accent)" markerStart="url(#m-accent)" />
        <text className="at-label at-bg" x={148} y={494} textAnchor="start">{L.lan}</text>
        <line className="ae ae-data" x1={190} y1={454} x2={190} y2={560} markerEnd="url(#m-data)" markerStart="url(#m-data)" />
        <text className="at-label at-bg" x={208} y={518} textAnchor="start">{L.udp}</text>
        <line className="ae ae-tunnel ae-dotted" x1={250} y1={454} x2={250} y2={560} markerEnd="url(#m-tunnel)" markerStart="url(#m-tunnel)" />
        <text className="at-label at-bg" x={268} y={542} textAnchor="start">{L.relay}</text>
        {/* relay goes through the cloud: dotted hop from the relay rail to piko */}
        <path className="ae ae-tunnel ae-dotted" d="M250,510 C490,578 650,562 890,512" markerEnd="url(#m-tunnel)" fill="none" />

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

/** ARCH-02 — the three mesh carriers between two devices. */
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

        <Node x={60} y={110} w={240} h={100} num="01" title={L.pc} sub={L.pcSub} />
        <Node x={900} y={110} w={240} h={100} num="02" title={L.peer} sub={L.peerSub} />

        {/* LAN direct */}
        <line className="ae ae-session" x1={300} y1={150} x2={900} y2={150} markerEnd="url(#m2-accent)" markerStart="url(#m2-accent)" />
        <text className="at-label at-bg" x={600} y={130} textAnchor="middle">{L.lanLabel}</text>
        <text className="at-note at-bg" x={600} y={172} textAnchor="middle">{L.lanNote}</text>

        {/* UDP punch */}
        <line className="ae ae-data" x1={300} y1={205} x2={900} y2={205} markerEnd="url(#m2-data)" markerStart="url(#m2-data)" />
        <text className="at-label at-bg" x={600} y={190} textAnchor="middle">{L.udpLabel}</text>
        <text className="at-note at-bg" x={600} y={227} textAnchor="middle">{L.udpNote}</text>

        {/* piko relay via cloud chip */}
        <path
          className="ae ae-tunnel ae-dotted"
          d="M300,195 C520,310 680,310 900,195"
          fill="none"
          markerEnd="url(#m2-tunnel)"
          markerStart="url(#m2-tunnel)"
        />
        <rect className="an-chip" x={522} y={252} width={156} height={48} rx={24} />
        <text className="at-chip-t" x={600} y={273} textAnchor="middle">{L.relay}</text>
        <text className="at-chip-s" x={600} y={290} textAnchor="middle">{L.relayLabel}</text>
        <text className="at-note" x={600} y={330} textAnchor="middle">{L.relayNote}</text>

        {/* sheet stamps */}
        <path className="az-mark" d="M28,316 v14 M21,323 h14" />
        <path className="az-mark" d="M1172,316 v14 M1165,323 h14" />
        <text className="at-stamp" x={52} y={349}>{L.gridNote}</text>
        <text className="at-stamp" x={1148} y={349} textAnchor="end">{L.sheetNo}</text>
      </svg>
    </div>
  );
}
