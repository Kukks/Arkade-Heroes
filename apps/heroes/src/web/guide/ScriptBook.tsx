import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { chime, Icon } from "../ui/GameHud.tsx";
import { functionsOf, importsOf, scripts } from "./sources.ts";
import { scenesFor } from "./scenes.ts";
import { ScriptScenes, type SceneContext } from "./ScriptScenes.tsx";
import { Pip } from "./Stage.tsx";
import "./ScriptBook.css";

type Script = typeof scripts[number];
type Navigate = (next: string) => void;
const shelves = [
  ["Kernel", "crown"], ["Modules", "play"], ["Libraries", "book"],
] as const;

const tokens = /\/\/.*|"(?:[^"\\]|\\.)*"|\b(?:0x[\da-fA-F]+|\d+)\b|\b(?:private|function|pragma|import|library|contract|struct|const|let|if|else|for|in|return|require|true|false|tapscript|tx|this)\b|\b(?:bytes\d*|int|bool|pubkey|signature|[A-Z]\w*)\b|\b\w+(?=\()/g;
function highlight(text: string) {
  const parts: ReactNode[] = [];
  let start = 0;
  for (const token of text.matchAll(tokens)) {
    const word = token[0];
    if (start < token.index) parts.push(text.slice(start, token.index));
    start = token.index + word.length;
    const color = word.startsWith("//") ? "comment" : word.startsWith('"') ? "string" : /^\d/.test(word) ? "number"
      : /^(tx|this|require)$/.test(word) ? "check" : text[start] === "(" ? "call" : "keyword";
    parts.push(<span key={start} data-token={color}>{word}</span>);
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

function Reader({ script, name, navigate }: { script: Script; name: string; navigate: Navigate }) {
  const [source, setSource] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [wrap, setWrap] = useState(true);
  const code = useRef<HTMLPreElement>(null);
  const jump = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    let active = true;
    script.load().then(text => { if (active) setSource(text); }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [script, attempt]);

  const lines = useMemo(() => source.replace(/\r?\n$/, "").split(/\r?\n/).map(highlight), [source]);
  const entries = useMemo(() => functionsOf(source), [source]);
  const imports = useMemo(() => importsOf(source), [source]);
  const index = entries.findIndex(entry => entry.name === name);
  const selected = entries[index];
  useLayoutEffect(() => {
    const page = code.current;
    if (!page) return;
    const row = page.querySelector<HTMLElement>("[aria-current]");
    page.scrollLeft = 0;
    if (!row) { page.scrollTop = 0; return; }
    const position = () => { page.scrollTop = Math.max(0, row.offsetTop - 8); };
    position();
    const reflow = new ResizeObserver(position);
    reflow.observe(page.querySelector("code")!);
    return () => reflow.disconnect();
  }, [selected, wrap]);

  function closeIndex() {
    if (jump.current?.open) {
      jump.current.open = false;
      jump.current.querySelector("summary")?.focus({ preventScroll: true });
    }
  }
  function go(to?: string) {
    closeIndex();
    navigate(to ? `${script.id}.${to}` : script.id);
  }

  if (failed) return <p className="script-status" role="alert">This script couldn’t be loaded.{" "}
    <button className="btn sm" onClick={() => { setFailed(false); retry(n => n + 1); }}>Try again</button></p>;
  if (!source) return <p className="script-status" role="status">Opening {script.id}.ark…</p>;

  return <>
    <div className="script-tools">
      <button type="button" aria-label="Previous function" disabled={index < 0}
        onClick={() => go(entries[index - 1]?.name)}>‹</button>
      <details ref={jump} onKeyDown={e => {
        if (e.key === "Escape" && e.currentTarget.open) { e.preventDefault(); closeIndex(); }
      }}
        onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
        <summary aria-label="Jump to function" title="Jump to function">
          <span>{selected?.name ?? "Functions"}</span><b>▾</b>
        </summary>
        <div className="script-index">
          <button type="button" aria-current={!selected ? "location" : undefined} onClick={() => go()}>File start</button>
          {[false, true].map(hidden => {
            const group = entries.filter(entry => entry.private === hidden);
            return group.length > 0 && <div key={String(hidden)}>
              <h4>{hidden ? "Private helpers" : script.group === "Libraries" ? "Functions" : "Spend paths"}</h4>
              {group.map(entry => <button key={entry.name} type="button" title={`Line ${entry.line}`}
                aria-current={entry === selected ? "location" : undefined} onClick={() => go(entry.name)}>{entry.name}</button>)}
            </div>;
          })}
        </div>
      </details>
      <button type="button" aria-label="Next function" disabled={index === entries.length - 1}
        onClick={() => go(entries[index + 1]?.name)}>›</button>
      <button type="button" className="script-wrap" aria-label="Wrap lines" aria-pressed={wrap}
        onClick={() => setWrap(!wrap)}>Wrap</button>
    </div>
    {name && !selected && <p className="script-status" role="status">That function isn’t in this file. Showing the full script.</p>}
    <pre ref={code} className="script-code" data-wrap={wrap} tabIndex={0} role="region" aria-label={`${script.name} Arkade Script source`}>
      <code>{lines.map((parts, i) => <span className="script-line" key={i} data-line={i + 1}
        aria-current={selected?.line === i + 1 ? "location" : undefined}>{parts}</span>)}</code>
    </pre>
    <div className="script-path" role="status">
      <span>{script.path}</span><b>{selected ? `Line ${selected.line}` : `${lines.length} lines`}</b>
    </div>
    {imports.length > 0 && <div className="script-imports">
      <span>Uses</span>
      {imports.map(dep => <button key={dep.id} type="button" onClick={() => navigate(dep.id)}>{dep.name} ↗</button>)}
    </div>}
  </>;
}

export function ScriptBook({ target, navigate, context }: { target: string; navigate: Navigate; context: SceneContext }) {
  const [id, name = ""] = target.split(".");
  const found = scripts.find(s => s.id === id);
  const script = found ?? scripts[0]!;
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState(false);
  const { chapterId, at } = context;
  const matches = useMemo(() => scenesFor(script.id, found ? name : "", chapterId, at), [script, found, name, chapterId, at]);
  const count = matches.scenes.length;
  useLayoutEffect(() => { setPreview(false); }, [target]);
  const shelf = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const choose = (next: string) => {
    chime("pick");
    if (expanded) {
      setExpanded(false);
      opener.current?.focus();
    }
    navigate(next);
  };
  return <><section className="script-book" aria-label="Arkade Script library">
    <div className="script-pages">
      <button type="button" ref={opener} className="script-browse" aria-expanded={expanded} aria-controls={shelf}
        onClick={() => setExpanded(!expanded)}><Icon name="book" />{expanded ? "Close shelf" : `Browse ${scripts.length} scripts`} <b aria-hidden="true">{expanded ? "▴" : "▾"}</b></button>
      <nav className="script-shelf" aria-label="Scripts" id={shelf} data-open={expanded}>
        {shelves.map(([group, icon]) => <div key={group} data-group={group}>
          <h3><Icon name={icon} />{group}</h3>
          {scripts.filter(s => s.group === group).map(s =>
            <button type="button" key={s.id} aria-current={s === script ? "page" : undefined}
              onClick={() => choose(s.id)}>{s.name}</button>)}
        </div>)}
      </nav>
      <div className="script-volume" data-group={script.group}>
        {id && !found && <p className="script-status" role="status">Unknown script. Opening Hero.</p>}
        <div className="script-intro" key={`intro-${script.id}`}>
          <span className="script-seal" aria-hidden="true"><Icon name={shelves.find(([group]) => group === script.group)![1]} /></span>
          <div><h3>{script.name}</h3><p>{script.purpose}</p></div>
          {count > 0 && <button type="button" className="scene-open" aria-label="See in game" aria-haspopup="dialog"
            onClick={() => { chime("pick"); setPreview(true); }}>
            <Pip /><span>See in game<small>{count === 1 ? "1 scene" : `${count} scenes`}</small></span><Icon name="arrow" />
          </button>}
        </div>
        <Reader key={script.id} script={script} name={found ? name : ""} navigate={choose} />
      </div>
    </div>
  </section>
  {preview && count > 0 && <ScriptScenes key={target} script={script.name} fallback={!!found && !!name && !matches.exact}
    context={context} matches={matches} navigate={choose} dismiss={() => setPreview(false)} />}</>;
}
