"use client";

// ADA-01..ADA-03, ADA-06, JAV-09: a dosing (the form stays for the next line of the day, ADA-03), and the
// admin's intake, correction and new chemical. The server decides every permission.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DEFAULT_NOTICE_DAYS, intervalFromInput, intervalPartsOf, type IntervalUnit } from "@/lib/dose-schedule";
import { MEASUREMENT_DEADLINE } from "@/lib/notices-constants";
import { buildTodo, hiddenByKind, type LowStock } from "@/lib/todo-list";
import { formatDay } from "@/lib/time";
import { useKeepRow } from "./InactiveListFilter";
import { useTr } from "./LangProvider";
import { askReason, useReasonsOn } from "./ReasonSwitch";

type Opt = { id: string; name: string };
/** `stockStartDay`: the day the chemical's stock begins ("YYYY-MM-DD"), null with no stock yet (card a824641c). */
export type ChemicalOpt = { id: string; name: string; units: { id: string; symbol: string }[]; stockStartDay?: string | null };
/** card 0f0e17d8: the chemicals' own timed values, and the pools' overrides keyed "chemicalId|poolId" (null = the chemical's counts) */
export type ScheduleValues = {
  own: Record<string, { replacementIntervalDays: number | null; replacementIntervalMonths: number | null; noticeDays: number }>;
  pool: Record<string, { replacementIntervalDays: number | null; replacementIntervalMonths: number | null; noticeDays: number | null; notInUse: boolean }>;
};
export type DosingInitial = { poolId: string; chemicalId: string; quantity: string; unitId: string };

function requestId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function nowLocal(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** card a824641c: a dosing dated before the chemical's stock start is logged, but does not lower the stock. */
export function beforeStockStart(localDateTime: string, stockStartDay: string | null | undefined): boolean {
  return Boolean(stockStartDay) && localDateTime.slice(0, 10) < stockStartDay!;
}

/**
 * THE QUESTION BEFORE SUCH A SAVE (Lili 2026-12-03, card a824641c): the dosing still goes into the log, but the stock does not move, so
 * the date is asked once more. "Dátum javítása" closes it (back to the form), "Így mentem" saves as it is.
 */
function BeforeStartWarning({ start, busy, onFix, onSave }: { start: string; busy: boolean; onFix: () => void; onSave: () => void }) {
  const tr = useTr();
  return (
    <div className="banner banner-warn" role="alertdialog" data-testid="before-start-warning">
      <p style={{ margin: "0 0 8px" }}>
        {tr("Ez a nap a készlet kezdete ({date}) előtti. A fogyás bekerül a naplóba, de a készletet nem csökkenti. Jó a dátum?", { date: formatDay(start) })}
      </p>
      <button className="btn btn-soft" type="button" disabled={busy} onClick={onFix}>
        {tr("Dátum javítása")}
      </button>{" "}
      <button className="btn" type="button" disabled={busy} onClick={onSave}>
        {tr("Így mentem")}
      </button>
    </div>
  );
}

function useSend() {
  const router = useRouter();
  const tr = useTr();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(url: string, body: Record<string, unknown>, okText: string, method = "POST") {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: requestId(), clientTimestamp: new Date().toISOString(), ...body }),
      });
      const b = (await res.json().catch(() => ({}))) as { error?: { message?: string; issues?: { message: string }[] } };
      if (!res.ok) {
        setMsg({ ok: false, text: b.error?.issues?.[0]?.message ?? b.error?.message ?? tr("Nem sikerült.") });
        return false;
      }
      setMsg({ ok: true, text: okText });
      router.refresh();
      return true;
    } catch {
      setMsg({ ok: false, text: tr("Nincs kapcsolat a szerverrel.") });
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { msg, busy, run };
}

function Msg({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null;
  return (
    <span className={msg.ok ? "hint" : "err"} role="status">
      {msg.text}
    </span>
  );
}

/** card 0f0e17d8: one due replacement as the server sends it (strings and numbers only, so it crosses to the client). */
export type DueItem = {
  chemicalId: string;
  chemical: string;
  poolId: string;
  pool: string;
  lastQuantity: string;
  lastUnitId: string;
  lastUnit: string;
  dueDay: string;
  state: { kind: "COUNTDOWN"; daysLeft: number } | { kind: "TODAY" } | { kind: "OVERDUE"; daysLate: number };
};

/** How many rows the list shows before "+N további" (Lili's sample, acrobot 2026-12-01: at most three, the most urgent first). */
export const DUE_VISIBLE_ROWS = 3;

/**
 * The home page's list of what waits (Lili 2026-12-01 10:22-10:30 UTC, card 0f0e17d8; the compact form after her "túl zsúfolt a főképernyőn",
 * acrobot's sample of 2026-12-01 14:0x; on 2026-12-02 the "Fogyóban" and "missed measurement" warning box above it joined, her "legyen így" on the
 * sample, whose footer already counted "fogyó készlet"): ONE ROW PER TASK, the most urgent first (todo-list.ts). In front a coloured chip, then the
 * subject, at the end the action. A timed replacement: "Szer · Medence" (the due day only for a late one), a "Kész" button with the last amount faintly on
 * it, "Más mennyiség" and "Itt már nem használjuk" in one row menu (⋯). A chemical running low: its level and how long it lasts, a "Készlet" link. The missed
 * daily measurement: the pools still waiting, a "Mérés rögzítése" link. At most three rows show, the rest under "+ N további (...)". The check-off IS a dosing (who,
 * when, how much, the stock taken out): one tap repeats the last dosing's amount of this chemical in this pool.
 *
 * The dosing page puts only the timed rows in it (`title` "Időzített cserék", no `stock`, no `missedPools`).
 */
export function DueDosings({ items, canRecord, title, stock = [], missedPools = [] }: { items: DueItem[]; canRecord: boolean; title?: string; stock?: LowStock[]; missedPools?: string[] }) {
  const tr = useTr();
  const { msg, busy, run } = useSend();
  const [expanded, setExpanded] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  // the row menu closes on a click elsewhere and on Escape
  useEffect(() => {
    if (menu === null) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key === "Escape") setMenu(null);
        return;
      }
      if (!(e.target instanceof Element) || !e.target.closest("[data-due-menu-root]")) setMenu(null);
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", close);
    };
  }, [menu]);
  const rows = buildTodo({ missedPools, timed: items, stock });
  if (rows.length === 0) return null;
  const chipText = (st: DueItem["state"]) =>
    st.kind === "OVERDUE" ? tr("Késik {n} napja", { n: st.daysLate }) : st.kind === "TODAY" ? tr("Ma") : tr("{n} nap", { n: st.daysLeft });
  const shown = expanded ? rows : rows.slice(0, DUE_VISIBLE_ROWS);
  const hidden = rows.length - DUE_VISIBLE_ROWS;
  const behind = hiddenByKind(rows, DUE_VISIBLE_ROWS);
  const parts = [
    behind.measure > 0 ? tr("mérés") : null,
    behind.timed > 0 ? tr("{n} csere", { n: behind.timed }) : null,
    behind.stock > 0 ? tr("{n} fogyó készlet", { n: behind.stock }) : null,
  ].filter((p): p is string => p !== null);
  const num = (n: number) => String(n).replace(".", ",");
  return (
    <section className="due-box" data-testid="notice-timed" aria-label={title ?? tr("Időzített cserék")}>
      <div className="due-head">
        <b>{title ?? tr("Időzített cserék")}</b>
        <span>{tr("{n} tétel · sürgősség szerint", { n: rows.length })}</span>
      </div>
      {shown.map((r) => {
        if (r.kind === "measure") {
          return (
            <div key={r.key} className="due-row" data-testid="todo-measure">
              <span className="due-chip due-chip-late">{tr("Hiányzik")}</span>
              <div className="due-text">
                <b>{tr("Napi vízmérés")}</b>
                <small>{tr("{deadline} elmúlt: {pools}", { deadline: MEASUREMENT_DEADLINE, pools: r.pools.join(", ") })}</small>
              </div>
              <div className="due-act">
                <Link className="btn due-ok" href="/vizmeres">
                  {tr("Mérés rögzítése")}
                </Link>
              </div>
            </div>
          );
        }
        if (r.kind === "stock") {
          return (
            <div key={r.key} className="due-row" data-testid="todo-stock" data-out={r.out ? "1" : "0"}>
              <span className={r.out ? "due-chip due-chip-late" : "due-chip due-chip-stock"}>{r.out ? tr("Elfogyott") : tr("Fogyóban")}</span>
              <div className="due-text">
                <b>{r.item.name}</b>
                <small>
                  {r.item.daysLeft !== null && !r.out
                    ? tr("{level} {unit}, kb. {days} napra elég", { level: num(r.item.level), unit: r.item.unit, days: num(r.item.daysLeft) })
                    : tr("{level} {unit}", { level: num(r.item.level), unit: r.item.unit })}
                </small>
              </div>
              <div className="due-act">
                <Link className="btn due-ok due-ok-soft" href="/adagolas">
                  {tr("Készlet")}
                </Link>
              </div>
            </div>
          );
        }
        const d = r.item;
        const key = r.key;
        const late = d.state.kind === "OVERDUE";
        const kind = late ? "late" : d.state.kind === "TODAY" ? "today" : "soon";
        return (
          <div key={key} className="due-row" data-testid={`due-${d.chemicalId}-${d.poolId}`} data-late={late ? "1" : "0"}>
            <span className={`due-chip due-chip-${kind}`} data-testid="due-state">
              {chipText(d.state)}
            </span>
            <div className="due-text">
              <b>{d.chemical}</b> · {d.pool}
              {late && <small>{tr("esedékes volt: {day}", { day: formatDay(d.dueDay) })}</small>}
            </div>
            {canRecord && (
              <div className="due-act" data-due-menu-root>
                <button
                  className={kind === "soon" ? "btn due-ok due-ok-soft" : "btn due-ok"}
                  type="button"
                  disabled={busy}
                  data-testid="due-checkoff"
                  onClick={() =>
                    void run("/api/dosings", { performedAtLocal: nowLocal(), poolId: d.poolId, chemicalId: d.chemicalId, quantity: d.lastQuantity, unitId: d.lastUnitId }, tr("Kipipálva: az adagolás rögzítve, a készletből levonva."))
                  }
                >
                  {tr("Kész")} <i>{d.lastQuantity.replace(".", ",")} {d.lastUnit}</i>
                </button>
                <button
                  className="due-more"
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={menu === key}
                  aria-label={tr("További műveletek: {chemical}, {pool}", { chemical: d.chemical, pool: d.pool })}
                  data-testid="due-menu"
                  onClick={() => setMenu(menu === key ? null : key)}
                >
                  ⋯
                </button>
                {menu === key && (
                  <div className="due-menu" role="menu">
                    <Link role="menuitem" href={`/adagolas?kipipal=${d.chemicalId}.${d.poolId}#adagolas`}>
                      {tr("Más mennyiség")}
                    </Link>
                    {/* "Itt már nem használjuk": the pool no longer uses this chemical, so nothing is counted down for the pair (undone on the dosing page) */}
                    <button
                      role="menuitem"
                      type="button"
                      disabled={busy}
                      data-testid="due-not-in-use"
                      onClick={() => {
                        setMenu(null);
                        if (!window.confirm(tr("Itt már nem használjuk: {chemical}, {pool}? Erre a párra nem jelzünk több cserét. Az adagolás oldalon újra bekapcsolható.", { chemical: d.chemical, pool: d.pool }))) return;
                        void run("/api/dose-schedules/not-in-use", { chemicalId: d.chemicalId, poolId: d.poolId, notInUse: true }, tr("Rendben: erre a párra nem jelzünk több cserét."));
                      }}
                    >
                      {tr("Itt már nem használjuk")}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
      {rows.length > DUE_VISIBLE_ROWS && (
        <button type="button" className="due-foot" aria-expanded={expanded} data-testid="due-more-rows" onClick={() => setExpanded(!expanded)}>
          {expanded ? tr("Kevesebb ▴") : tr("+ {n} további ({parts}) ▾", { n: hidden, parts: parts.join(", ") })}
        </button>
      )}
      <Msg msg={msg} />
    </section>
  );
}

/** One timed value as the form holds it: the number as typed and its unit (a chemical's interval is days, weeks or calendar months). */
type TimedEdit = { key: string; interval: string; unit: IntervalUnit; notice: string };

/** The fields a pair starts with: its pool override where there is one, else empty (the chemical's value shows as the placeholder). */
function fromOverride(key: string, own: ScheduleValues["pool"][string] | undefined): TimedEdit {
  const parts = own ? intervalPartsOf(own) : null;
  return { key, interval: parts ? String(parts.value) : "", unit: parts?.unit ?? "week", notice: own?.noticeDays != null ? String(own.noticeDays) : "" };
}

export function DosingForm({ pools, chemicals, schedules, initial }: { pools: Opt[]; chemicals: ChemicalOpt[]; schedules?: ScheduleValues; initial?: DosingInitial }) {
  const tr = useTr();
  const [pool, setPool] = useState(initial?.poolId ?? pools[0]?.id ?? "");
  const [chemId, setChemId] = useState(initial?.chemicalId ?? chemicals[0]?.id ?? "");
  const [quantity, setQuantity] = useState(initial?.quantity.replace(".", ",") ?? "");
  const [unitId, setUnitId] = useState(initial?.unitId ?? "");
  const [time, setTime] = useState(nowLocal());
  const { msg, busy, run } = useSend();
  const chem = chemicals.find((c) => c.id === chemId);
  const unit = chem?.units.find((u) => u.id === unitId)?.id ?? chem?.units[0]?.id ?? "";
  // card 0f0e17d8: the chemical's replacement interval and notice days for THIS pool, set where the dosing is recorded
  const pairKey = `${chemId}|${pool}`;
  const stored = schedules?.pool[pairKey];
  const own = schedules?.own[chemId];
  const [edit, setEdit] = useState<TimedEdit | null>(null);
  const [localErr, setLocalErr] = useState<string | null>(null);
  // card a824641c: the question before a dosing dated before the chemical's stock start
  const [asking, setAsking] = useState(false);
  const timed = edit && edit.key === pairKey ? edit : fromOverride(pairKey, stored);
  const chemParts = own ? intervalPartsOf(own) : null;
  const setTimed = (patch: Partial<TimedEdit>) => setEdit({ ...timed, ...patch });
  /** The `schedule` of the request: only what differs from the stored override (null = clear), or an error text for a bad entry. */
  function schedulePayload(): { schedule?: { replacementIntervalDays?: number | null; replacementIntervalMonths?: number | null; noticeDays?: number | null } } | { error: string } {
    const out: { replacementIntervalDays?: number | null; replacementIntervalMonths?: number | null; noticeDays?: number | null } = {};
    const intervalText = timed.interval.trim().replace(",", ".");
    const asked = intervalText === "" ? null : intervalFromInput(Number(intervalText), timed.unit);
    if (intervalText !== "" && asked === null) return { error: tr("A csereidő egész szám legyen (legfeljebb tíz év).") };
    const days = asked?.replacementIntervalDays ?? null;
    const months = asked?.replacementIntervalMonths ?? null;
    // days and months go as a pair: the server writes the interval as a whole, so a switch from weeks to months clears the days
    if (days !== (stored?.replacementIntervalDays ?? null) || months !== (stored?.replacementIntervalMonths ?? null)) {
      out.replacementIntervalDays = days;
      out.replacementIntervalMonths = months;
    }
    const noticeText = timed.notice.trim();
    const notice = noticeText === "" ? null : Number(noticeText);
    if (notice !== null && (!Number.isInteger(notice) || notice < 0 || notice > 365)) return { error: tr("Az előre-jelzés 0 és 365 közötti egész nap legyen.") };
    if (notice !== (stored?.noticeDays ?? null)) out.noticeDays = notice;
    return Object.keys(out).length > 0 ? { schedule: out } : {};
  }
  function save(sched: ReturnType<typeof schedulePayload> | Record<string, never>) {
    setAsking(false);
    return run("/api/dosings", { performedAtLocal: time, poolId: pool, chemicalId: chemId, quantity: quantity.replace(",", "."), unitId: unit, ...sched }, tr("Adagolás mentve.")).then((ok) => {
      if (ok) {
        setQuantity("");
        setEdit(null);
      }
    });
  }
  return (
    <div id="adagolas" data-testid="dosing-form">
      <div className="toolbar">
        <label className="field">
          {tr("Időpont")}
          <input className="input" type="datetime-local" value={time} onChange={(e) => setTime(e.target.value)} aria-label={tr("Időpont")} />
        </label>
        <label className="field">
          {tr("Medence")}
          <select className="input" value={pool} onChange={(e) => setPool(e.target.value)} aria-label={tr("Medence")}>
            {pools.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          {tr("Szer")}
          <select className="input" value={chemId} onChange={(e) => setChemId(e.target.value)} aria-label={tr("Szer")}>
            {chemicals.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          {tr("Mennyiség")}
          <span style={{ display: "flex", gap: 6 }}>
            <input className="input" inputMode="decimal" style={{ width: 110 }} value={quantity} onChange={(e) => setQuantity(e.target.value)} aria-label={tr("Mennyiség")} />
            <select className="input" value={unit} onChange={(e) => setUnitId(e.target.value)} aria-label={tr("Egység")}>
              {chem?.units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.symbol}
                </option>
              ))}
            </select>
          </span>
        </label>
        <button
          className="btn"
          type="button"
          disabled={busy}
          onClick={() => {
            setLocalErr(null);
            const sched = schedules ? schedulePayload() : {};
            if ("error" in sched) {
              setLocalErr(sched.error);
              return;
            }
            if (beforeStockStart(time, chem?.stockStartDay)) {
              setAsking(true);
              return;
            }
            void save(sched);
          }}
        >
          {tr("+ Adagolás mentése")}
        </button>
        <Msg msg={msg} />
        {localErr && (
          <span className="err" role="status">
            {localErr}
          </span>
        )}
      </div>
      {asking && chem?.stockStartDay && (
        <BeforeStartWarning
          start={chem.stockStartDay}
          busy={busy}
          onFix={() => {
            setAsking(false);
            document.querySelector<HTMLInputElement>('#adagolas input[type="datetime-local"]')?.focus();
          }}
          onSave={() => {
            const sched = schedules ? schedulePayload() : {};
            if (!("error" in sched)) void save(sched);
          }}
        />
      )}
      {schedules && (
        <details className="toolbar" style={{ display: "block" }} open={Boolean(stored?.notInUse || stored?.replacementIntervalDays != null || stored?.replacementIntervalMonths != null || stored?.noticeDays != null || own?.replacementIntervalDays != null || own?.replacementIntervalMonths != null)} data-testid="dosing-schedule">
          <summary>{tr("Időzített csere (nem kötelező)")}</summary>
          <p className="hint">{tr("Szén, nitrátmegkötő lapocska: x hetente csere ugyanott. Ami itt üres, arra a szer saját értéke érvényes; amit itt megadsz, az csak erre a medencére és erre a szerre szól.")}</p>
          <div className="toolbar" data-testid="dosing-not-in-use">
            <span className={stored?.notInUse ? "badge badge-invalid" : "hint"}>{stored?.notInUse ? tr("Itt már nem használjuk: erre a párra nem jelzünk cserét.") : tr("Ennél a medencénél a csere jelzése él.")}</span>
            <button
              className="btn btn-soft"
              type="button"
              disabled={busy}
              data-testid="not-in-use-toggle"
              onClick={() =>
                void run(
                  "/api/dose-schedules/not-in-use",
                  { chemicalId: chemId, poolId: pool, notInUse: !stored?.notInUse },
                  stored?.notInUse ? tr("Újra jelezzük a cserét erre a párra.") : tr("Rendben: erre a párra nem jelzünk több cserét."),
                )
              }
            >
              {stored?.notInUse ? tr("Újra használjuk") : tr("Itt már nem használjuk")}
            </button>
          </div>
          <div className="toolbar">
            <label className="field">
              {tr("Csereidő")}
              <span style={{ display: "flex", gap: 6 }}>
                <input
                  className="input"
                  inputMode="numeric"
                  style={{ width: 80 }}
                  value={timed.interval}
                  placeholder={chemParts ? String(chemParts.value) : "—"}
                  onChange={(e) => setTimed({ interval: e.target.value })}
                  aria-label={tr("Csereidő ennél a medencénél")}
                />
                <select className="input" value={timed.unit} onChange={(e) => setTimed({ unit: e.target.value as IntervalUnit })} aria-label={tr("Csereidő egysége")}>
                  <option value="day">{tr("nap")}</option>
                  <option value="week">{tr("hét")}</option>
                  <option value="month">{tr("hónap")}</option>
                </select>
              </span>
            </label>
            <label className="field">
              {tr("Ennyi nappal előtte szóljon")}
              <input
                className="input"
                inputMode="numeric"
                style={{ width: 80 }}
                value={timed.notice}
                placeholder={String(own?.noticeDays ?? DEFAULT_NOTICE_DAYS)}
                onChange={(e) => setTimed({ notice: e.target.value })}
                aria-label={tr("Előre-jelzés napjai ennél a medencénél")}
              />
            </label>
          </div>
        </details>
      )}
    </div>
  );
}

export type DosingRowEdit = { id: string; version: number; atLocal: string; poolId: string; chemicalId: string; quantity: string; unitId: string };

/**
 * "Javítás" in a dosing log row (Lili 2026-10-30 19:34 UTC, msg 1565811224229453956, card f5f97479: "csak érvényteleníteni lehet, azt nem ha
 * elírta, az értéket"): the amount, the unit, the chemical and the pool of a row can be corrected. It is the server's own change of a dosing
 * (saveDosing with its id and version: the row is updated in place, its stock movement with it in the same transaction, the audit row says
 * before and after), the same way a feeding sheet cell is corrected; the time stays. Offered only where the row's chemical and pool are
 * still active (the server refuses an inactive one).
 */
export function DosingEdit({ row, pools, chemicals }: { row: DosingRowEdit; pools: Opt[]; chemicals: ChemicalOpt[] }) {
  const tr = useTr();
  const [open, setOpen] = useState(false);
  const [pool, setPool] = useState(row.poolId);
  const [chemId, setChemId] = useState(row.chemicalId);
  const [quantity, setQuantity] = useState(row.quantity.replace(".", ","));
  const [unitId, setUnitId] = useState(row.unitId);
  const [reason, setReason] = useState("");
  // card a824641c: another chemical whose stock begins after this dosing's day: asked before the save
  const [asking, setAsking] = useState(false);
  const { msg, busy, run } = useSend();
  const reasonsOn = useReasonsOn();
  const chem = chemicals.find((c) => c.id === chemId);
  const unit = chem?.units.find((u) => u.id === unitId)?.id ?? chem?.units[0]?.id ?? "";
  function saveEdit() {
    setAsking(false);
    return run(
      "/api/dosings",
      {
        dosingId: row.id,
        expectedVersion: row.version,
        performedAtLocal: row.atLocal,
        poolId: pool,
        chemicalId: chemId,
        quantity: quantity.replace(",", "."),
        unitId: unit,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      },
      tr("Javítva."),
    ).then((ok) => ok && setOpen(false));
  }
  if (!pools.some((p) => p.id === row.poolId) || !chemicals.some((c) => c.id === row.chemicalId)) return null;
  if (!open) {
    return (
      <span>
        <button className="btn btn-row" type="button" onClick={() => setOpen(true)}>
          {tr("Javítás")}
        </button>
        <Msg msg={msg} />
      </span>
    );
  }
  return (
    <div className="toolbar" data-testid={`dosing-edit-${row.id}`} style={{ margin: 0 }}>
      <select className="input" value={pool} onChange={(e) => setPool(e.target.value)} aria-label={tr("Medence (javítás)")}>
        {pools.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <select className="input" value={chemId} onChange={(e) => setChemId(e.target.value)} aria-label={tr("Szer (javítás)")}>
        {chemicals.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <input className="input" inputMode="decimal" style={{ width: 100 }} value={quantity} onChange={(e) => setQuantity(e.target.value)} aria-label={tr("Mennyiség (javítás)")} />
      <select className="input" value={unit} onChange={(e) => setUnitId(e.target.value)} aria-label={tr("Egység (javítás)")}>
        {chem?.units.map((u) => (
          <option key={u.id} value={u.id}>
            {u.symbol}
          </option>
        ))}
      </select>
      {reasonsOn && <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tr("Indoklás")} aria-label={tr("Indoklás (javítás)")} />}
      <button
        className="btn"
        type="button"
        disabled={busy}
        onClick={() => {
          if (chemId !== row.chemicalId && beforeStockStart(row.atLocal, chem?.stockStartDay)) {
            setAsking(true);
            return;
          }
          void saveEdit();
        }}
      >
        {tr("Mentés")}
      </button>
      {asking && chem?.stockStartDay && (
        <BeforeStartWarning start={chem.stockStartDay} busy={busy} onFix={() => setAsking(false)} onSave={() => void saveEdit()} />
      )}
      <button className="btn btn-soft" type="button" disabled={busy} onClick={() => setOpen(false)}>
        {tr("Mégse")}
      </button>
      <Msg msg={msg} />
    </div>
  );
}

export function MovementForm({ chemicals }: { chemicals: ChemicalOpt[] }) {
  const tr = useTr();
  const [chemId, setChemId] = useState(chemicals[0]?.id ?? "");
  const [kind, setKind] = useState<"INTAKE" | "PLUS" | "MINUS">("INTAKE");
  const [quantity, setQuantity] = useState("");
  const [unitId, setUnitId] = useState("");
  const [note, setNote] = useState("");
  const [startDay, setStartDay] = useState(() => nowLocal().slice(0, 10));
  const { msg, busy, run } = useSend();
  const chem = chemicals.find((c) => c.id === chemId);
  const unit = chem?.units.find((u) => u.id === unitId)?.id ?? chem?.units[0]?.id ?? "";
  // card a824641c: the first intake of a chemical with no stock yet is its OPENING stock, with its own date (default today)
  const opening = kind === "INTAKE" && !chem?.stockStartDay;
  return (
    <div className="toolbar" data-testid="movement-form">
      <select className="input" value={chemId} onChange={(e) => setChemId(e.target.value)} aria-label={tr("Vegyszer (készlet)")}>
        {chemicals.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <select className="input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label={tr("Mozgás")}>
        <option value="INTAKE">{tr("Bevételezés")}</option>
        <option value="PLUS">{tr("Leltárkorrekció +")}</option>
        <option value="MINUS">{tr("Leltárkorrekció −")}</option>
      </select>
      <input className="input" inputMode="decimal" style={{ width: 110 }} value={quantity} onChange={(e) => setQuantity(e.target.value)} aria-label={tr("Készlet mennyiség")} />
      <select className="input" value={unit} onChange={(e) => setUnitId(e.target.value)} aria-label={tr("Készlet egység")}>
        {chem?.units.map((u) => (
          <option key={u.id} value={u.id}>
            {u.symbol}
          </option>
        ))}
      </select>
      {/* not a .field: the row's other boxes are bare too, and a lone labelled field would wrap the button off its line in English */}
      {opening && (
        <>
          <span className="hint">{tr("Kezdőkészlet dátuma")}</span>
          <input className="input" type="date" value={startDay} max={nowLocal().slice(0, 10)} onChange={(e) => setStartDay(e.target.value)} aria-label={tr("Kezdőkészlet dátuma")} />
        </>
      )}
      <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder={tr("Megjegyzés")} aria-label={tr("Készlet megjegyzés")} />
      <button
        className="btn btn-soft"
        type="button"
        disabled={busy}
        onClick={() =>
          void run(
            "/api/stock-movements",
            {
              chemicalId: chemId,
              quantity: quantity.replace(",", "."),
              unitId: unit,
              type: kind === "INTAKE" ? "INTAKE" : "CORRECTION",
              negative: kind === "MINUS",
              ...(note.trim() ? { note: note.trim() } : {}),
              ...(opening && startDay ? { startDay } : {}),
            },
            tr("Készlet rögzítve."),
          ).then((ok) => ok && setQuantity(""))
        }
      >
        {tr("Rögzítés")}
      </button>
      <Msg msg={msg} />
    </div>
  );
}

export type ChemicalRow = { id: string; name: string; unitId: string; active: boolean; uses: number; replacementIntervalDays?: number | null; replacementIntervalMonths?: number | null; noticeDays?: number; stockStartDay?: string | null };

/** Lili 2026-10-28 16:06 UTC: an inactive chemical is not offered for a dosing or a stock line; its history stays. */
export function ChemicalActive({ chem }: { chem: ChemicalRow }) {
  const tr = useTr();
  const { msg, busy, run } = useSend();
  // the row stays in view after the switch (InactiveListFilter, package item 16): its message is read
  const keep = useKeepRow();
  return (
    <>
      <button
        className="btn btn-row"
        type="button"
        disabled={busy}
        aria-label={chem.active ? tr("{name}: inaktiválás", { name: chem.name }) : tr("{name}: aktiválás", { name: chem.name })}
        onClick={() => {
          keep(chem.id);
          void run(`/api/admin/chemicals/${chem.id}`, { active: !chem.active }, chem.active ? tr("Inaktiválva.") : tr("Újra aktív."), "PATCH");
        }}
      >
        {chem.active ? tr("Inaktiválás") : tr("Aktiválás")}
      </button>
      <Msg msg={msg} />
    </>
  );
}

/**
 * A chemical of the list changed, the feeds' way (FeedEdit): the name is a CORRECTION, it shows on the earlier days too;
 * the stock unit only while nothing was recorded with the chemical, and the server checks it again.
 */
export function ChemicalEdit({ chem, units }: { chem: ChemicalRow; units: Opt[] }) {
  const tr = useTr();
  const startParts = intervalPartsOf({ replacementIntervalDays: chem.replacementIntervalDays ?? null, replacementIntervalMonths: chem.replacementIntervalMonths ?? null });
  // card 0f0e17d8: the timed values as the form holds them (a number and its unit; empty = not timed)
  const start = { name: chem.name, unit: chem.unitId, interval: startParts ? String(startParts.value) : "", intervalUnit: (startParts?.unit ?? "week") as IntervalUnit, notice: String(chem.noticeDays ?? DEFAULT_NOTICE_DAYS), stockStart: chem.stockStartDay ?? "" };
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(start);
  const [localErr, setLocalErr] = useState<string | null>(null);
  const { msg, busy, run } = useSend();
  const reasonsOn = useReasonsOn();
  const locked = chem.uses > 0;
  if (!open)
    return (
      <button
        className="btn btn-row"
        type="button"
        aria-label={tr("{name}: módosítás", { name: chem.name })}
        onClick={() => {
          setF(start);
          setOpen(true);
        }}
      >
        {tr("Módosítás")}
      </button>
    );
  const renamed = f.name.trim() !== chem.name;
  const startChanged = f.stockStart !== start.stockStart && f.stockStart !== "";
  const unitChanged = f.unit !== chem.unitId;
  async function save() {
    const body: Record<string, unknown> = {};
    if (renamed) {
      const asked = askReason(
        reasonsOn,
        tr("Az átnevezés oka (a korábbi napokon is az új név áll):"),
        tr("Átnevezed: {from} -> {to}? A korábbi napokon is az új név fog állni.", { from: chem.name, to: f.name.trim() }),
      );
      if (!asked) return;
      Object.assign(body, { name: f.name.trim(), mode: "correction" }, asked);
    }
    if (unitChanged) body.stockUnitId = f.unit;
    setLocalErr(null);
    const intervalText = f.interval.trim().replace(",", ".");
    const asked = intervalText === "" ? null : intervalFromInput(Number(intervalText), f.intervalUnit);
    if (intervalText !== "" && asked === null) return setLocalErr(tr("A csereidő egész szám legyen (legfeljebb tíz év)."));
    const days = asked?.replacementIntervalDays ?? null;
    const months = asked?.replacementIntervalMonths ?? null;
    // the pair goes together: the server writes the interval as a whole (days or months, never both)
    if (days !== (chem.replacementIntervalDays ?? null) || months !== (chem.replacementIntervalMonths ?? null)) {
      body.replacementIntervalDays = days;
      body.replacementIntervalMonths = months;
    }
    const notice = Number(f.notice.trim());
    if (f.notice.trim() === "" || !Number.isInteger(notice) || notice < 0 || notice > 365) return setLocalErr(tr("Az előre-jelzés 0 és 365 közötti egész nap legyen."));
    if (notice !== (chem.noticeDays ?? DEFAULT_NOTICE_DAYS)) body.noticeDays = notice;
    // card a824641c: the stock's start, corrected by an admin (logged on the server)
    if (startChanged) body.stockStartDay = f.stockStart;
    if (await run(`/api/admin/chemicals/${chem.id}`, body, tr("Vegyszer módosítva."), "PATCH")) setOpen(false);
  }
  const timedChanged = f.interval !== start.interval || f.intervalUnit !== start.intervalUnit || f.notice !== start.notice;
  return (
    <div className="toolbar" data-testid={`chemical-edit-${chem.id}`}>
      <input className="input" aria-label={tr("Vegyszer új neve")} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <select className="input" aria-label={tr("Készlet egysége")} value={f.unit} disabled={locked} onChange={(e) => setF({ ...f, unit: e.target.value })}>
        {units.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name}
          </option>
        ))}
      </select>
      {locked && <span className="hint">{tr("Tétel van rá, a készlet egysége nem változtatható.")}</span>}
      <label className="field">
        {tr("Csereidő")}
        <span style={{ display: "flex", gap: 6 }}>
          <input className="input" inputMode="numeric" style={{ width: 80 }} value={f.interval} placeholder="—" onChange={(e) => setF({ ...f, interval: e.target.value })} aria-label={tr("Csereidő (szer)")} />
          <select className="input" value={f.intervalUnit} onChange={(e) => setF({ ...f, intervalUnit: e.target.value as IntervalUnit })} aria-label={tr("Csereidő egysége (szer)")}>
            <option value="day">{tr("nap")}</option>
            <option value="week">{tr("hét")}</option>
            <option value="month">{tr("hónap")}</option>
          </select>
        </span>
      </label>
      <label className="field">
        {tr("Ennyi nappal előtte szóljon")}
        <input className="input" inputMode="numeric" style={{ width: 80 }} value={f.notice} onChange={(e) => setF({ ...f, notice: e.target.value })} aria-label={tr("Előre-jelzés napjai (szer)")} />
      </label>
      <label className="field">
        {tr("Készlet kezdete")}
        <input className="input" type="date" value={f.stockStart} max={nowLocal().slice(0, 10)} onChange={(e) => setF({ ...f, stockStart: e.target.value })} aria-label={tr("Készlet kezdete (szer)")} />
      </label>
      {localErr && (
        <span className="err" role="status">
          {localErr}
        </span>
      )}
      <button className="btn" type="button" disabled={busy || !f.name.trim() || (!renamed && !unitChanged && !timedChanged && !startChanged)} onClick={() => void save()}>
        {tr("Mentés")}
      </button>
      <button className="btn btn-soft" type="button" disabled={busy} onClick={() => setOpen(false)}>
        {tr("Mégse")}
      </button>
      <Msg msg={msg} />
    </div>
  );
}

export function NewChemical({ units }: { units: Opt[] }) {
  const tr = useTr();
  const [name, setName] = useState("");
  const [unit, setUnit] = useState(units[0]?.id ?? "");
  // card 0f0e17d8: optional timing of the new chemical
  const [interval, setInterval_] = useState("");
  const [intervalUnit, setIntervalUnit] = useState<IntervalUnit>("week");
  const [notice, setNotice] = useState("");
  const [localErr, setLocalErr] = useState<string | null>(null);
  const { msg, busy, run } = useSend();
  function timedBody(): Record<string, unknown> | null {
    setLocalErr(null);
    const body: Record<string, unknown> = {};
    const text = interval.trim().replace(",", ".");
    if (text !== "") {
      const asked = intervalFromInput(Number(text), intervalUnit);
      if (asked === null) {
        setLocalErr(tr("A csereidő egész szám legyen (legfeljebb tíz év)."));
        return null;
      }
      // a new chemical has no old interval: only the one that is set goes (the server refuses a pair with both)
      if (asked.replacementIntervalMonths !== null) body.replacementIntervalMonths = asked.replacementIntervalMonths;
      else body.replacementIntervalDays = asked.replacementIntervalDays;
    }
    if (notice.trim() !== "") {
      const n = Number(notice.trim());
      if (!Number.isInteger(n) || n < 0 || n > 365) {
        setLocalErr(tr("Az előre-jelzés 0 és 365 közötti egész nap legyen."));
        return null;
      }
      body.noticeDays = n;
    }
    return body;
  }
  return (
    <div className="toolbar" data-testid="new-chemical">
      <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("Új vegyszer neve")} aria-label={tr("Új vegyszer neve")} />
      <select className="input" value={unit} onChange={(e) => setUnit(e.target.value)} aria-label={tr("Készlet egysége")}>
        {units.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name}
          </option>
        ))}
      </select>
      <input className="input" inputMode="numeric" style={{ width: 80 }} value={interval} onChange={(e) => setInterval_(e.target.value)} placeholder={tr("csereidő")} aria-label={tr("Új vegyszer csereideje")} />
      <select className="input" value={intervalUnit} onChange={(e) => setIntervalUnit(e.target.value as IntervalUnit)} aria-label={tr("Új vegyszer csereidejének egysége")}>
        <option value="day">{tr("nap")}</option>
        <option value="week">{tr("hét")}</option>
        <option value="month">{tr("hónap")}</option>
      </select>
      <input className="input" inputMode="numeric" style={{ width: 80 }} value={notice} onChange={(e) => setNotice(e.target.value)} placeholder={tr("előre-jelzés (nap)")} aria-label={tr("Új vegyszer előre-jelzése")} />
      {localErr && (
        <span className="err" role="status">
          {localErr}
        </span>
      )}
      <button
        className="btn btn-soft"
        type="button"
        disabled={busy}
        onClick={() => {
          const timed = timedBody();
          if (!timed) return;
          void run("/api/admin/chemicals", { name: name.trim(), stockUnitId: unit, ...timed }, tr("Vegyszer felvéve.")).then((ok) => {
            if (ok) {
              setName("");
              setInterval_("");
              setNotice("");
            }
          });
        }}
      >
        {tr("Felvétel")}
      </button>
      <Msg msg={msg} />
    </div>
  );
}
