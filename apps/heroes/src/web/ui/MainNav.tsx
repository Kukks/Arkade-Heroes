import { lazy, Suspense, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { guideTopic } from "../guide/topic.ts";
import { chime, Icon } from "./GameHud.tsx";
import { Pip } from "./Pip.tsx";
import "./MainNav.css";

function Unavailable({ pocket }: { pocket?: { close(): void } }) {
  return <div className="guide-unavailable">
    <p role="alert">Couldn’t load the field guide. Your game is still open.</p>
    <button className="btn" type="button" autoFocus onClick={pocket?.close}>Back to game</button>
  </div>;
}

const Guide = lazy(() => import("../guide/Guide.tsx").catch(() => ({ default: Unavailable })));
const NAV = [["/", "Roster", "roster"], ["/play", "Play", "play"], ["/trials", "Trials", "trials"], ["/wallet", "Wallet", "wallet"]] as const;
const PLAYING = /^\/(play|summon|hunt|arena|breed|compare|family|graveyard|grave|fight|forge|market)(\/|$)/;
type Page = { path: string; query: URLSearchParams };
const plainClick = (e: MouseEvent) => !e.defaultPrevented && !e.button && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

function Pocket({ start, dismiss }: { start: string; dismiss: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [page, navigate] = useState(start);
  const close = () => ref.current?.close();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useLayoutEffect(() => { ref.current!.scrollTop = 0; }, [page]);

  return createPortal(<dialog className="pocket-guide" ref={ref} aria-label="Field guide"
    onClose={e => { if (e.target === e.currentTarget && !e.currentTarget.open) dismiss(); }}
    onClick={e => {
      if (!plainClick(e) || !(e.target instanceof Element)) return;
      const target = e.target.closest("a")?.getAttribute("href");
      if (target?.startsWith("#/guide?")) {
        e.preventDefault();
        navigate(target);
      }
    }}>
    <Suspense fallback={<button type="button" className="btn" onClick={close}>‹ Back to game</button>}>
      <Guide query={new URLSearchParams(page.split("?")[1])} pocket={{ close, navigate }} />
    </Suspense>
  </dialog>, document.body);
}

export function GuideTrigger({ path, query, children }: Page & { children?: ReactNode }) {
  const [start, open] = useState("");
  const topic = guideTopic(path, query);
  return <>
    <a className="guide-trigger" href={topic} aria-haspopup="dialog" onClick={e => {
      if (!plainClick(e)) return;
      e.preventDefault();
      e.currentTarget.focus({ preventScroll: true });
      chime("pick");
      open(topic);
    }}>{children ?? <><Pip />Guide</>}</a>
    {start && <Pocket start={start} dismiss={() => open("")} />}
  </>;
}

export function MainNav({ path, query }: Page) {
  const tab = path === "/trials" || path === "/wallet" || path === "/guide" ? path : PLAYING.test(path) ? "/play" : "/";
  return <nav className="nav" aria-label="Main">
    {NAV.map(([to, label, icon]) => (
      <a key={to} href={`#${to}`} className={tab === to ? "active" : undefined} aria-current={path === to ? "page" : undefined}>
        <Icon name={icon} />{label}
      </a>
    ))}
    {path === "/guide" ? <a href="#/guide" className="active guide-trigger" aria-current="page"><Pip />Guide</a>
      : <GuideTrigger key={path} path={path} query={query} />}
  </nav>;
}
