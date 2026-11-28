import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ForwardDiagram, MeshDiagram, TerminalDiagram, type DiagramLabels } from "./diagrams";
import { TopologyExplorer, type DemoLabels } from "./TopologyExplorer";
import { DemoLinkChip } from "./DemoLinkChip";

type Step = { label: string; detail: string };
type SectionCopy = {
  title: string;
  lead: string;
  points: string[];
  flowTitle: string;
  steps: Step[];
};

const SECTION_IDS = ["overview", "control", "mesh", "message", "forward", "terminal", "transfer"] as const;
type SectionId = (typeof SECTION_IDS)[number];

/** The two sheets: which section carries which diagram. */
const DIAGRAMS: Partial<Record<SectionId, "overview" | "mesh" | "forward" | "terminal">> = {
  overview: "overview",
  mesh: "mesh",
  forward: "forward",
  terminal: "terminal",
};

/** chapter → which overview-sheet demo tab it corresponds to */
const CHAPTER_DEMO: Partial<Record<SectionId, "chat" | "replay" | "mesh" | "forward" | "terminal" | "file">> = {
  control: "chat",
  mesh: "mesh",
  message: "replay",
  forward: "forward",
  terminal: "terminal",
  transfer: "file",
};

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("editorial.architecture");
  const path = "/architecture";
  const url = process.env.NEXT_PUBLIC_SITE_URL ? `${process.env.NEXT_PUBLIC_SITE_URL}${path}` : path;
  return {
    title: `${t("heroLabel")} | 阿良家的AI`,
    description: t("seoIntro"),
    alternates: { canonical: path },
    openGraph: { title: t("heroTitlePre") + t("heroTitleEm"), description: t("seoIntro"), url, type: "website" },
  };
}

function Flow({ title, steps, no }: { title: string; steps: Step[]; no: string }) {
  return (
    <div className="arch-flow" data-reveal>
      <div className="arch-flow-title">
        <span>{title}</span>
        <span className="arch-flow-tag">FLOW-{no}</span>
      </div>
      <ol className="arch-steps">
        {steps.map((s, i) => (
          <li className="arch-step" key={s.label}>
            <span className="arch-step-num">{String(i + 1).padStart(2, "0")}</span>
            <div className="arch-step-body">
              <b>{s.label}</b>
              <span>{s.detail}</span>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

export default async function ArchitecturePage() {
  const t = await getTranslations("editorial.architecture");
  const ed = await getTranslations("editorial");

  const diagramLabels = t.raw("diagramLabels") as DiagramLabels;
  const meshLabels = t.raw("meshDiagram") as DiagramLabels;
  const forwardLabels = t.raw("forwardDiagram") as DiagramLabels;
  const terminalLabels = t.raw("terminalDiagram") as DiagramLabels;
  const demoLabels = t.raw("demo") as DemoLabels;
  const legend = t.raw("legend") as string[];
  const dockNotes = t.raw("dockNotes") as string[];
  const heroStats = t.raw("heroStats") as { v: string; k: string }[];
  const peerItems = t.raw("toolsPeerItems") as string[];
  const boardItems = t.raw("toolsBoardItems") as string[];

  const sections = SECTION_IDS.map((id) => ({
    id,
    copy: t.raw(id) as SectionCopy,
  }));

  return (
    <div className="arch-page">
      {/* ---------------- HERO ---------------- */}
      <header className="arch-hero">
        <div className="container wide">
          <div className="arch-stamp-row" data-reveal>
            <span>{t("badge")}</span>
            <span className="arch-stamp-rule" />
            <span>{ed("edition")}</span>
          </div>
          <div className="label" data-reveal>
            {t("heroLabel")}
          </div>
          <h1 className="display" id="arch-title" data-reveal data-reveal-delay="1">
            {t("heroTitlePre")}<em>{t("heroTitleEm")}</em>{t("heroTitlePost")}
            <span className="dot">.</span>
          </h1>
          <p className="lead arch-hero-lead" data-reveal data-reveal-delay="2">
            {t("heroLead")}
          </p>
          <div className="hero-stats arch-hero-stats" data-reveal data-reveal-delay="3" aria-label={t("heroStatsAria")}>
            {heroStats.map((s) => (
              <div className="stat" key={s.k}>
                <b>{s.v}</b>
                <span>{s.k}</span>
              </div>
            ))}
          </div>
        </div>
      </header>

      {/* ---------------- SECTION DOCK ---------------- */}
      <nav className="section-dock container wide" aria-label={t("dockAria")}>
        <div className="section-dock-title">
          <span className="section-dock-kicker">{t("dockKicker")}</span>
          <strong>{t("dockTitle")}</strong>
          <span>{t("dockNote")}</span>
        </div>
        <div className="section-dock-links">
          {sections.map((s, i) => (
            <a key={s.id} href={`#${s.id}`}>
              <span className="num">{String(i + 1).padStart(2, "0")}</span>
              <span className="chapter-name">{s.copy.title}</span>
              <span className="chapter-note">{dockNotes[i]}</span>
            </a>
          ))}
        </div>
      </nav>

      {/* ---------------- CHAPTERS ---------------- */}
      {sections.map((s, index) => {
        const diagram = DIAGRAMS[s.id];
        const demoKey = CHAPTER_DEMO[s.id];
        return (
          <section id={s.id} className="arch-section" key={s.id} aria-labelledby={`${s.id}-title`}>
            <div className="container wide">
              <div className="arch-chapter-head" data-reveal>
                <span className="arch-chapter-no">CH.{String(index + 1).padStart(2, "0")}</span>
                <div>
                  <h2 className="display" id={`${s.id}-title`}>
                    {s.copy.title}
                    <span className="dot">.</span>
                  </h2>
                  <p className="lead">{s.copy.lead}</p>
                </div>
              </div>

              {diagram === "overview" && (
                <>
                  <div data-reveal data-reveal-delay="1">
                    <TopologyExplorer
                      L={diagramLabels}
                      demo={demoLabels}
                      legendTitle={t("legendTitle")}
                      legend={[
                        { c: "a", text: legend[0] },
                        { c: "t", text: legend[1] },
                        { c: "d", text: legend[2] },
                        { c: "r", text: legend[3] },
                      ]}
                      sheetTitle={t.raw("diagramLabels.sheetTitle")}
                      sheetNo="ARCH-01"
                    />
                  </div>
                </>
              )}
              {diagram === "forward" && (
                <>
                  <div className="arch-plate-head" data-reveal data-reveal-delay="1">
                    <span className="arch-plate-name">{t.raw("forwardDiagram.title")}</span>
                    <span className="arch-plate-no">ARCH-03</span>
                  </div>
                  <figure className="arch-plate" data-reveal data-reveal-delay="1">
                    <ForwardDiagram L={{ ...diagramLabels, ...forwardLabels }} />
                  </figure>
                </>
              )}
              {diagram === "terminal" && (
                <>
                  <div className="arch-plate-head" data-reveal data-reveal-delay="1">
                    <span className="arch-plate-name">{t.raw("terminalDiagram.title")}</span>
                    <span className="arch-plate-no">ARCH-04</span>
                  </div>
                  <figure className="arch-plate" data-reveal data-reveal-delay="1">
                    <TerminalDiagram L={{ ...diagramLabels, ...terminalLabels }} />
                  </figure>
                </>
              )}
              {diagram === "mesh" && (
                <>
                  <div className="arch-plate-head" data-reveal data-reveal-delay="1">
                    <span className="arch-plate-name">{t.raw("meshDiagram.title")}</span>
                    <span className="arch-plate-no">ARCH-02</span>
                  </div>
                  <figure className="arch-plate" data-reveal data-reveal-delay="1">
                    <MeshDiagram L={{ ...diagramLabels, ...meshLabels }} />
                  </figure>
                </>
              )}

              <div className="arch-body">
                <div>
                  <ul className="arch-points" data-reveal>
                    {s.copy.points.map((p) => (
                      <li key={p.slice(0, 24)}>{p}</li>
                    ))}
                  </ul>
                  {demoKey && (
                    <div className="arch-demo-link-row" data-reveal>
                      <DemoLinkChip scenario={demoKey} label={`${demoLabels.chipPre} · ${demoLabels.tabs[demoKey]}`} />
                    </div>
                  )}
                </div>
                <Flow title={s.copy.flowTitle} steps={s.copy.steps} no={String(index + 1).padStart(2, "0")} />
              </div>
            </div>
          </section>
        );
      })}

      {/* ---------------- TOOL SURFACES ---------------- */}
      <section className="arch-section arch-tools" aria-labelledby="tools-title">
        <div className="container wide">
          <div className="arch-chapter-head" data-reveal>
            <span className="arch-chapter-no">CH.08</span>
            <div>
              <div className="label">MCP</div>
              <h2 className="display" id="tools-title">
                {t("toolsTitle")}
                <span className="dot">.</span>
              </h2>
              <p className="lead">{t("toolsNote")}</p>
            </div>
          </div>
          <div className="arch-tools-grid">
            <article className="arch-tool-card" data-reveal>
              <header>
                <span className="arch-tool-name">{t("toolsPeer")}</span>
                <span className="arch-tool-tag">{t("toolsPeerNote")}</span>
              </header>
              <ul className="arch-chips">
                {peerItems.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </article>
            <article className="arch-tool-card" data-reveal data-reveal-delay="1">
              <header>
                <span className="arch-tool-name">{t("toolsBoard")}</span>
                <span className="arch-tool-tag">{t("toolsBoardNote")}</span>
              </header>
              <ul className="arch-chips">
                {boardItems.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </article>
          </div>
        </div>
      </section>

      {/* ---------------- CTA ---------------- */}
      <section className="arch-cta" aria-labelledby="cta-title">
        <div className="container wide">
          <div className="label" data-reveal>
            {t("ctaLabel")}
          </div>
          <h2 className="display" id="cta-title" data-reveal data-reveal-delay="1">
            {t("ctaTitlePre")} <em>{t("ctaTitleEm")}</em> {t("ctaTitlePost")}
            <span className="dot">.</span>
          </h2>
          <p className="lead" data-reveal data-reveal-delay="2">
            {t("ctaLead")}
          </p>
          <div className="button-row arch-cta-row" data-reveal data-reveal-delay="3">
            <Link className="btn primary" href="/download">
              {t("ctaPrimary")}
            </Link>
            <Link className="btn" href="/docs">
              {t("ctaSecondary")}
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
