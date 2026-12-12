import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { chime, Icon } from "../ui/GameHud.tsx";
import { explainTerms, notes } from "./notes.ts";
import { Pip } from "./Stage.tsx";
import type { Step } from "./types.ts";

const kind = {
  record: "Record check", local: "Browser only", alternative: "Alternative path",
  calculation: "Calculation", signature: "Signed message", batch: "Renewal batch",
};

type Props = { id: string; at: number; step: Step; banner: ReactNode; mini?: boolean; children?: ReactNode };
type Answer = { key: string; label: string; note: string; trigger: HTMLButtonElement };

export function Flow({ id, at, step, banner, mini, children }: Props) {
  const [answer, setAnswer] = useState<Answer>();
  const speech = useRef<HTMLDivElement>(null);
  const captions = notes[id]![at]!;
  const tx = !step.kind || step.kind === "batch" || step.kind === "alternative";
  const auth = explainTerms(step.auth);
  const detail = explainTerms(step.detail);
  const hasTerms = [...auth, ...detail].some(part => part.note);

  useLayoutEffect(() => {
    if (answer) speech.current?.scrollIntoView({ block: "nearest" });
  }, [answer]);

  function close() {
    answer?.trigger.focus();
    setAnswer(undefined);
  }
  function ask(key: string, label: string, note: string) {
    const active = answer?.key === key;
    return <button type="button" key={key} aria-pressed={active} onClick={e => {
      chime("pick");
      if (active) close();
      else setAnswer({ key, label, note, trigger: e.currentTarget });
    }}>{label}</button>;
  }
  function tokens(title: string, labels: string[], offset: number) {
    return <div className="guide-tokens" role="group" aria-label={title}>
      <h4>{title}</h4>
      {labels.map((label, i) => ask(String(offset + i), label, captions[offset + i]!))}
    </div>;
  }
  function line(title: string, parts: ReturnType<typeof explainTerms>) {
    return <p><b>{title}</b> {parts.map(({ label, note }, i) => note ? ask(title + i, label, note) : label)}</p>;
  }

  return <div className="guide-inspect" onKeyDown={e => {
    if (answer && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  }}>
    <div className="guide-scene" data-tech="true">
      {banner}
      <div className="guide-transfer">
        <div className="guide-op">{step.kind ? kind[step.kind] : "Arkade transaction"}</div>
        <div className="guide-flow">
          {tokens(tx ? "Inputs" : "From", step.inputs, 0)}
          <div className="guide-relay" aria-hidden="true">
            <i /><span><Icon name={tx ? "roster" : step.kind === "local" ? "play" : "book"} /></span><i />
          </div>
          {tokens(tx ? "Outputs" : "Result", step.outputs, step.inputs.length)}
        </div>
        <div className="guide-ask"><strong>Ask Pip</strong> · Pick a box{hasTerms && " or an underlined term"}</div>
      </div>
    </div>
    <div ref={speech} className="guide-words" data-answer={!!answer} hidden={mini && !answer}>
      <Pip key={answer?.key} />
      <div role="status" aria-atomic="true">
        <h3>{answer?.label ?? step.title}</h3>
        <p>{answer?.note ?? step.story}</p>
      </div>
      {answer && <button type="button" aria-label="Close explanation" onClick={close}>×</button>}
    </div>
    <section className="guide-proof">
      {line("Approval", auth)}
      {line("Execution", detail)}
      {children}
    </section>
  </div>;
}
