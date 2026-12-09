import { useCallback, useEffect, useRef, useState } from "react";
import { ELEMENTS } from "../../engine/genome.ts";
import { OPERATOR_ACTIONS, summonConcurrencyLimit, type DungeonPreset, type OperatorLane, type OperatorOverview, type OperatorSettings } from "../../operator.ts";
import { MAX_DEPTH } from "../../world/wilds.ts";
import "./OperatorConsole.css";

type Notice = { readonly kind: "ok" | "error"; readonly text: string };
const laneStatus: Record<OperatorLane["status"], string> = {
  unverified: "Unverified", open: "Open", pending: "Pending spend", swept: "Swept", closed: "Closed",
};
const stamp = (value: number | null) => value === null ? "Awaiting observation" : new Date(value).toLocaleString();
const amount = (value: string | null) => value === null ? "—" : BigInt(value).toLocaleString();
const sats = (value: string | bigint) => `${BigInt(value).toLocaleString()} sats`;

function Feedback({ notice }: { notice: Notice | null }) {
  return notice && <p className="operator-feedback" data-kind={notice.kind} role={notice.kind === "error" ? "alert" : "status"}>{notice.text}</p>;
}

function Overview({ data }: { data: OperatorOverview }) {
  const { census } = data;
  const metrics = [
    ["Heroes", census.heroes], ["Observed owners", census.players], ["Eggs", census.eggs],
    ["Active sessions", census.activeSessions], ["Watched summon offers", census.watchedOffers],
  ] as const;
  const attention = [...new Set([...data.blockers, ...data.warnings])];
  return (
    <section className="operator-section" aria-labelledby="operator-overview">
      <header className="operator-section-head">
        <div><h2 id="operator-overview">World overview</h2><p>Last complete ledger scan · {stamp(data.lastLedgerAt)}</p></div>
        <span className="operator-state" data-state={data.stale ? "unverified" : "open"}>{data.stale ? "Stale snapshot" : "Current snapshot"}</span>
      </header>
      <dl className="operator-census">{metrics.map(([label, count]) => (
        <div key={label}><dt>{label}</dt><dd>{count.toLocaleString()}</dd></div>
      ))}</dl>
      {(attention.length > 0 || data.emptyModules.length > 0) && (
        <div className="operator-alerts">
          <h3>Needs attention</h3>
          <ul>
            {attention.map((line) => <li key={line}>{line}</li>)}
            {data.emptyModules.map((name) => <li key={name}>{name} has no spendable stock.</li>)}
          </ul>
        </div>
      )}
    </section>
  );
}

function Receipts({ data }: { data: OperatorOverview }) {
  const recorded = data.lanes.flatMap((lane) => lane.receipts ? [lane.receipts] : []);
  const sum = (field: "sats" | "summons" | "breeds") => recorded.reduce((total, lane) => total + BigInt(lane[field]), 0n);
  return (
    <section className="operator-section" aria-labelledby="operator-receipts">
      <header className="operator-section-head">
        <div><h2 id="operator-receipts">Lane receipts</h2><p>Lifetime gross · {recorded.length} of {data.lanes.length} lanes covered</p></div>
      </header>
      <p className="operator-balance">{recorded.length ? sats(sum("sats")) : "Awaiting audit"}</p>
      <p>{recorded.length ? `${sum("summons").toLocaleString()} summons · ${sum("breeds").toLocaleString()} breeds` : "Verified lane counters establish receipt coverage."}</p>
      <p className="operator-note">Net profit requires reconciled operating costs.</p>
    </section>
  );
}

function Activity({ activity }: { activity: OperatorOverview["activity"] }) {
  const byAction = new Map(activity.counts.map(({ action, count }) => [action, count]));
  const most = Math.max(1, ...byAction.values());
  return (
    <section className="operator-section" aria-labelledby="operator-activity">
      <header className="operator-section-head"><div>
        <h2 id="operator-activity">Observed activity</h2>
        <p>Server-completed actions since {stamp(activity.since)} · up to 24h</p>
      </div></header>
      <dl className="operator-activity">{OPERATOR_ACTIONS.map((action) => {
        const count = byAction.get(action) ?? 0;
        return <div key={action}>
          <dt>{action}</dt>
          <dd><span aria-hidden="true"><i style={{ width: `${count / most * 100}%` }} /></span><b>{count.toLocaleString()}</b></dd>
        </div>;
      })}</dl>
    </section>
  );
}

function Lanes({ data }: { data: OperatorOverview }) {
  const available = data.lanes.filter((lane) => lane.summonBlocker === null).length;
  return (
    <section className="operator-section" aria-labelledby="operator-lanes">
      <header className="operator-section-head"><div>
        <h2 id="operator-lanes">Lanes</h2><p>Last successful lane audit · {stamp(data.laneCheckedAt)}</p>
      </div></header>
      <dl className="operator-lane-capacity">
        <div><dt>Configured concurrency limit</dt><dd>{data.settings.summonConcurrency}</dd></div>
        <div><dt>Audited summon lanes available</dt><dd>{data.laneCheckedAt === null ? "—" : available.toLocaleString()}</dd></div>
      </dl>
      {data.lanes.length ? <ul className="operator-lanes">{data.lanes.map((lane) => (
        <li key={lane.id}>
          <div className="operator-lane-head">
            <h3>Lane {lane.id}</h3>
            <span className="operator-state" data-state={lane.status}>{laneStatus[lane.status]}</span>
            <span className="operator-note">v{lane.version}{data.settings.preferredLane === lane.id && " · Preferred for summons"}</span>
          </div>
          <dl className="operator-lane-values">
            <div><dt>Starter summons left</dt><dd>{amount(lane.remainingGen0)}</dd></div>
            <div><dt>Lane uses left</dt><dd>{amount(lane.remainingSeq)}</dd></div>
            <div><dt>Control output expiry</dt><dd>{lane.expiresAt === null ? "—" : stamp(lane.expiresAt * 1000)}</dd></div>
            <div><dt>Gross receipts</dt><dd>{lane.receipts ? sats(lane.receipts.sats) : "—"}</dd></div>
          </dl>
          <dl className="operator-lane-actions">
            <div><dt>Summoning · {sats(lane.summonPrice)}</dt><dd data-blocked={lane.summonBlocker !== null}>{lane.summonBlocker ?? "Available"}</dd></div>
            <div><dt>Breeding · {sats(lane.breedPrice)}</dt><dd data-blocked={lane.breedBlocker !== null}>{lane.breedBlocker ?? "Available"}</dd></div>
          </dl>
          {lane.outpoint && <details className="operator-outpoint"><summary>Control outpoint</summary><code>{lane.outpoint}</code></details>}
        </li>
      ))}</ul> : <p className="operator-note">The world manifest has no lanes.</p>}
    </section>
  );
}

function Settings({
  draft, saved, lanes, onDraft, onSave, working, notice,
}: {
  draft: OperatorSettings;
  saved: OperatorSettings;
  lanes: readonly OperatorLane[];
  onDraft: (settings: OperatorSettings) => void;
  onSave: () => void;
  working: boolean;
  notice: Notice | null;
}) {
  const { content } = draft;
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const conflict = draft.revision !== saved.revision;
  const maxConcurrency = summonConcurrencyLimit(lanes.length);
  const setDungeons = (dungeons: readonly DungeonPreset[]) => onDraft({ ...draft, content: { ...content, dungeons } });
  const changeDungeon = (index: number, patch: Partial<DungeonPreset>) =>
    setDungeons(content.dungeons.map((dungeon, i) => i === index ? { ...dungeon, ...patch } : dungeon));
  return (
    <form className="operator-section operator-settings" aria-labelledby="operator-settings" onSubmit={(event) => {
      event.preventDefault();
      onSave();
    }}>
      <header className="operator-section-head"><div>
        <h2 id="operator-settings">Operator settings</h2><p>Saved revision {saved.revision}{dirty && " · Unsaved changes"}</p>
      </div></header>
      <fieldset disabled={working} className="operator-fields">
        <legend className="sr-only">Lane routing and world content</legend>
        <div className="operator-routing">
          <label>Preferred summon lane
            <select value={draft.preferredLane ?? ""} onChange={(event) => onDraft({ ...draft, preferredLane: event.target.value || null })}>
              <option value="">Manifest order</option>
              {lanes.map((lane) => <option key={lane.id} value={lane.id}>Lane {lane.id} · {laneStatus[lane.status]}</option>)}
            </select>
          </label>
          <p>Matching paid offers try this lane first. Other lanes stay eligible.</p>
        </div>
        <div className="operator-routing">
          <label className="operator-range"><span>Concurrent summon lanes <b aria-hidden="true">{draft.summonConcurrency}</b></span>
            <input type="range" min={1} max={maxConcurrency} value={draft.summonConcurrency} disabled={maxConcurrency === 1}
              aria-describedby="summon-concurrency-help" onChange={(event) => onDraft({ ...draft, summonConcurrency: event.target.valueAsNumber })} />
          </label>
          <p id="summon-concurrency-help">{maxConcurrency === 1 && "Parallel summoning requires at least two configured lanes. "}
            The server can process one paid offer per lane each round. Each payment must match the lane price.</p>
        </div>
        <label>World lore
          <textarea maxLength={2400} rows={4} value={content.lore} onChange={(event) =>
            onDraft({ ...draft, content: { ...content, lore: event.target.value } })} />
        </label>
        <div className="operator-dungeon-heading">
          <div><h3>Dungeon presets</h3><p>Give players named starting points in existing zones.</p></div>
          <button type="button" className="btn ghost" disabled={content.dungeons.length >= 8}
            onClick={() => setDungeons([...content.dungeons, { name: "", lore: "", element: 0, depth: 1 }])}>Add preset</button>
        </div>
        {content.dungeons.map((dungeon, index) => (
          <fieldset className="operator-dungeon" key={index}>
            <legend>{dungeon.name.trim() || `Preset ${index + 1}`}</legend>
            <div className="operator-dungeon-inputs">
              <label>Dungeon name
                <input required maxLength={60} value={dungeon.name} onChange={(event) => changeDungeon(index, { name: event.target.value })} />
              </label>
              <label>Zone
                <select value={dungeon.element} onChange={(event) => changeDungeon(index, { element: Number(event.target.value) })}>
                  {ELEMENTS.map((element, value) => <option key={element} value={value}>{element}</option>)}
                </select>
              </label>
              <label className="operator-range"><span>Starting depth <b>{dungeon.depth}</b></span>
                <input type="range" min={0} max={MAX_DEPTH} value={dungeon.depth} onChange={(event) => changeDungeon(index, { depth: Number(event.target.value) })} />
              </label>
            </div>
            <label>Dungeon lore
              <textarea maxLength={400} rows={2} value={dungeon.lore} onChange={(event) => changeDungeon(index, { lore: event.target.value })} />
            </label>
            <button type="button" className="btn ghost operator-remove" aria-label={`Remove preset ${index + 1}`}
              onClick={() => setDungeons(content.dungeons.filter((_, i) => i !== index))}>Remove preset</button>
          </fieldset>
        ))}
        {conflict && <p className="operator-feedback" role="status">A newer revision is available. Load saved settings to replace this draft before saving.</p>}
        <div className="operator-actions">
          <button className="btn primary" type="submit" disabled={!dirty || conflict}>Save settings</button>
          {dirty && <button className="btn ghost" type="button" onClick={() => onDraft(saved)}>Load saved settings</button>}
        </div>
        <Feedback notice={notice} />
      </fieldset>
    </form>
  );
}

export function OperatorConsole() {
  const [data, setData] = useState<OperatorOverview | null>(null);
  const [draft, setDraft] = useState<OperatorSettings | null>(null);
  const [working, setWorking] = useState(false);
  const [overviewNotice, setOverviewNotice] = useState<Notice | null>(null);
  const [settingsNotice, setSettingsNotice] = useState<Notice | null>(null);
  const request = useRef<AbortController | null>(null);

  const send = useCallback(async (path: string, init: RequestInit, notice: (message: Notice | null) => void,
    accept: (response: Response) => Promise<void>) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setWorking(true);
    notice(null);
    try {
      const response = await fetch(`/api/admin/${path}`, {
        ...init, signal: controller.signal,
        credentials: "omit", cache: "no-store",
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(response.status === 409
          ? "Settings changed on the server. Your draft is still here. Refresh to see the latest saved revision."
          : body?.error || "The operator request could not be completed.");
      }
      await accept(response);
    } catch (error) {
      if (!controller.signal.aborted) notice({ kind: "error", text: error instanceof Error ? error.message : "The operator request failed." });
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setWorking(false);
    }
  }, []);

  const load = useCallback((hasDraft = false) => {
    void send("overview", {}, setOverviewNotice, async (response) => {
      const overview = await response.json() as OperatorOverview;
      setData(overview);
      if (!hasDraft) setDraft(overview.settings);
    });
  }, [send]);

  useEffect(() => {
    load();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [load]);

  function refresh() {
    load(data !== null && draft !== null && JSON.stringify(draft) !== JSON.stringify(data.settings));
  }

  function save() {
    if (!draft || !data || draft.revision !== data.settings.revision) return;
    void send("settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft) }, setSettingsNotice, async (response) => {
      const { settings } = await response.json() as { settings: OperatorSettings };
      setData({ ...data, settings });
      setDraft(settings);
      setSettingsNotice({ kind: "ok", text: "Operator settings saved." });
    });
  }

  return (
    <div className="operator-console" aria-busy={working}>
      <header className="operator-top">
        <div><h1>Operator console</h1><p>World health, lane routing, and live content.</p></div>
        <button type="button" className="btn" disabled={working} onClick={refresh}>{working ? "Working…" : "Refresh"}</button>
      </header>
      <Feedback notice={overviewNotice} />
      {data && draft ? <>
        <Overview data={data} />
        <div className="operator-grid"><Receipts data={data} /><Activity activity={data.activity} /></div>
        <Lanes data={data} />
        <Settings draft={draft} saved={data.settings} lanes={data.lanes} working={working} notice={settingsNotice} onDraft={(value) => {
          setDraft(value);
          setSettingsNotice(null);
        }} onSave={save} />
      </> : !overviewNotice && <p className="status-line" role="status">Loading world overview…</p>}
    </div>
  );
}
