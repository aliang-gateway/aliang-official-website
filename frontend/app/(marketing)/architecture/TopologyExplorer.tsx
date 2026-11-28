"use client";

import { useEffect, useRef, useState } from "react";
import { NODE_POS, SCENARIOS, SheetBase, scenarioSteps, type DiagramLabels, type ScenarioId } from "./diagrams";

export type DemoLabels = {
  tabs: { topo: string; chat: string; replay: string; mesh: string; file: string; forward: string; terminal: string };
  hint: string;
  replayBtn: string;
  chipPre: string;
  steps: Record<"chat" | "replay" | "mesh" | "file" | "forward" | "terminal", string[]>;
};

const DEMO_TABS: { id: ScenarioId; key: keyof DemoLabels["tabs"] }[] = [
  { id: "topo", key: "topo" },
  { id: "chat", key: "chat" },
  { id: "replay", key: "replay" },
  { id: "mesh", key: "mesh" },
  { id: "forward", key: "forward" },
  { id: "terminal", key: "terminal" },
  { id: "file", key: "file" },
];

const STEP_MS = 1600;

/**
 * Tabbed topology walkthrough: the default tab is the static blueprint;
 * the other tabs replay a scenario step by step on the same sheet —
 * wires light up segment by segment, nodes glow as the signal arrives.
 */
export function TopologyExplorer({
  L,
  demo,
  legend,
  legendTitle,
  sheetTitle,
  sheetNo,
}: {
  L: DiagramLabels;
  demo: DemoLabels;
  legend: { c: string; text: string }[];
  legendTitle: string;
  sheetTitle: string;
  sheetNo: string;
}) {
  const [scenario, setScenario] = useState<ScenarioId>("topo");
  const [carrier, setCarrier] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [runId, setRunId] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const figRef = useRef<HTMLDivElement>(null);

  const total = scenario === "topo" ? 0 : scenarioSteps(scenario);

  const stopTimer = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };

  const select = (id: ScenarioId) => {
    stopTimer();
    setScenario(id);
    setStep(0);
    setRunId((r) => r + 1);
  };

  const replay = () => {
    stopTimer();
    setStep(0);
    setRunId((r) => r + 1);
  };

  // chapters across the page can activate a scenario here
  useEffect(() => {
    const onGoto = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (!id || !(id in SCENARIOS)) return;
      stopTimer();
      setScenario(id as ScenarioId);
      setStep(0);
      setRunId((r) => r + 1);
    };
    window.addEventListener("arch-demo-goto", onGoto);
    return () => window.removeEventListener("arch-demo-goto", onGoto);
  }, []);

  // keep the lit region of the sheet in view on narrow screens
  useEffect(() => {
    const el = figRef.current?.querySelector(".arch-fig-scroll");
    if (!el || scenario === "topo") return;
    const box = el as HTMLElement;
    if (box.scrollWidth <= box.clientWidth) return;
    const nodes = SCENARIOS[scenario][step]?.nodes ?? [];
    if (!nodes.length) return;
    const maxX = Math.max(...nodes.map((id) => NODE_POS[id].x + 120));
    const left = Math.max(0, (maxX / 1200) * box.scrollWidth - box.clientWidth + 80);
    box.scrollTo({ left, behavior: "smooth" });
  }, [scenario, step]);

  useEffect(() => {
    if (scenario === "topo") return;
    if (step >= total - 1) return;
    // per-step dwell: probes are quick, failures snappy, the arrival beat holds
    const ms = SCENARIOS[scenario][step]?.ms ?? STEP_MS;
    const t = setTimeout(() => setStep((s) => Math.min(s + 1, total - 1)), ms);
    timer.current = t;
    return () => clearTimeout(t);
  }, [scenario, runId, step, total]);

  const captions = scenario === "topo" ? [] : demo.steps[scenario];
  const caption = scenario === "topo" ? demo.hint : captions[Math.min(step, captions.length - 1)];
  const done = scenario !== "topo" && step >= total - 1;

  return (
    <div className="arch-explorer">
      <div className="arch-plate-head arch-explorer-head">
        <span className="arch-plate-name">{sheetTitle}</span>
        <span className="arch-plate-no">{sheetNo}</span>
      </div>
      <div className="arch-tabs" role="tablist" aria-label={demo.hint}>
        {DEMO_TABS.map(({ id, key }) => (
          <button
            key={id}
            role="tab"
            id={`arch-tab-${id}`}
            aria-selected={scenario === id}
            aria-controls="arch-sheet-panel"
            className="arch-tab"
            onClick={() => select(id)}
          >
            {demo.tabs[key]}
          </button>
        ))}
      </div>

      <figure
        className="arch-plate arch-plate-demo"
        ref={figRef}
        id="arch-sheet-panel"
        role="tabpanel"
        aria-labelledby={`arch-tab-${scenario}`}
        data-carrier={scenario === "topo" ? (carrier ?? undefined) : undefined}
      >
        <SheetBase L={L} scenario={scenario} step={step} pingKey={`${scenario}-${runId}-${step}`} />
      </figure>

      <div className="arch-legend">
        <span className="arch-legend-title">{legendTitle}</span>
        <ul>
          {legend.map((l) => (
            <li
              key={l.c}
              data-carrier={l.c}
              tabIndex={0}
              onMouseEnter={() => setCarrier(l.c)}
              onMouseLeave={() => setCarrier(null)}
              onFocus={() => setCarrier(l.c)}
              onBlur={() => setCarrier(null)}
            >
              {l.text}
            </li>
          ))}
        </ul>
      </div>

      <div className="arch-demo-bar" aria-live="polite">
        {scenario !== "topo" && (
          <span className="arch-demo-shot">
            SHOT {step + 1}/{total}
          </span>
        )}
        <span key={`${scenario}-${step}`} className={`arch-demo-cap${done ? " is-done" : ""}`}>
          {caption}
        </span>
        {scenario !== "topo" && (
          <span className="arch-demo-dots">
            {Array.from({ length: total }, (_, i) => (
              <button
                key={i}
                className={i === step ? "on" : i < step ? "seen" : undefined}
                aria-label={`${i + 1} / ${total}`}
                onClick={() => {
                  stopTimer();
                  setStep(i);
                }}
              />
            ))}
            <button className="arch-demo-replay" onClick={replay}>
              <span className="arch-replay-ico" aria-hidden>↺</span>
              <span>{demo.replayBtn}</span>
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

// SCENARIOS is consumed for per-step dwell timing

