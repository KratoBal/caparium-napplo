"use client";

// The measurement grid, daily and weekly (VIZ-03..VIZ-09, ÁLT-03, ÁLT-07, ÁLT-12, ÁLT-15, VIZ-02).
// Weekly mode adds the dilution (1–100) and the diluent water (RO/SW) to the nitrate and phosphate cells of
// every pool (src/lib/dilution.ts, caparium-hibak-1), editable in every pool's row, not only the active one
// (caparium-hibak-2): supplementary data, nothing is recalculated from them (VIZ-06, DN-07).
// The values are saved by the "Mentés" button only, not on leaving a cell (Balázs 2026-10-21 09:13 UTC, Caparium
// thread: an autosave on leaving a field mixed things up when a wrong value was corrected). Until then the typed
// values are drafts, freely corrected; leaving the page with drafts asks first. The measurement time is a time of
// day only: its date is the day chosen above (one date on the page, Balázs 2026-10-21). A failed network request
// goes to a local queue with the same request id, so a retry never saves twice. A saved value emptied (by hand or
// with the X) is invalidated on the save, after a confirmation, as a saved cell emptied on the feeding sheet (Lili
// 2026-10-29, Caparium thread 1565386596310716569: an emptied value came back after the save, under "Minden érték
// mentve."); a save the server refuses is never reported as saved.

import { ClearX } from "./ClearX";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { announceReminder, formComplete, reminderTimer, reminderWanted } from "@/lib/save-reminder";
import type { CellView, RangeView } from "@/lib/queries";
import { convertReading, type ReadingConversion } from "@/lib/reading";
import { canonicalDecimal, multiplyDecimal, parseDecimalInput } from "@/lib/decimal";
import { useTr } from "./LangProvider";
import { askReason, useReasonsOn } from "./ReasonSwitch";
import { useLeaveWarning } from "./useLeaveWarning";

type TickKind = "BACKWASH" | "BACKWASH_2" | "BACKWASH_3" | "TOPUP" | "TOPUP_SW" | "TOPUP_RO" | "WATER_CHANGE";
// translated where shown (tr(TICK_TEXT[kind]))
const TICK_TEXT: Record<TickKind, string> = { BACKWASH: "Visszamosás", BACKWASH_2: "Visszamosás", BACKWASH_3: "Visszamosás", TOPUP: "Rátöltés", TOPUP_SW: "Rátöltés", TOPUP_RO: "Rátöltés", WATER_CHANGE: "Vízcsere" };
// Lili 2026-11-01 23:32 UTC: the Nagymedence's three sand filters, one tick each, a number beside it (HSZ1-3 in the Excel)
const FILTER_TICKS: TickKind[] = ["BACKWASH", "BACKWASH_2", "BACKWASH_3"];

type Grid = {
  group: { id: string; name: string };
  day: string;
  layout: {
    /** `adhoc`: a pool of "+ Alkalmi medence" (src/lib/adhoc.ts), on this day only, after the members */
    pools: { id: string; name: string; active: boolean; adhoc?: true }[];
    parameters: { id: string; name: string; decimals: number; unit: { symbol: string }; dilution: boolean; conversion?: ReadingConversion | null; pools?: string[] | null }[];
  };
  /** the pool ticks this group offers (Lili 2026-10-29, item 8): empty for the weekly groups */
  tickKinds: Record<string, TickKind[]>;
  /** "poolId:kind" -> true while the tick is on for the day */
  ticks: Record<string, true>;
  rounds: { id: string; seq: number }[];
  selectedRound: { id: string; seq: number } | null;
  cells: Record<string, CellView>;
  /** the pools in use that day and not on the table: the "+ Alkalmi medence" list */
  adhocChoices: { id: string; name: string }[];
  /** "poolId:parameterId" -> the range valid now in that pool (its own, else the common one) */
  currentRanges: Record<string, RangeView | null>;
};

type CellState = { state: "saving" | "queued" | "error" | "saved"; message?: string };

type QueueItem = {
  key: string;
  url: string;
  method: "POST" | "PATCH";
  body: Record<string, unknown>;
};

type Conflict = { key: string; draft: string; server: { value: string; by?: string; time?: string } };

type Meta = { dilution: number | null; diluentWater: "RO" | "SW" | null };

const DILUTIONS = Array.from({ length: 100 }, (_, i) => i + 1);

function requestId(): string {
  // crypto.randomUUID needs a secure context; getRandomValues does not (plain http on the tailnet)
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** the current time of day, HH:MM, for the measurement time field */
function nowTime(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

// translated where used (tr(LEAVE_WARNING))
const LEAVE_WARNING = "Van még nem mentett mérési érték. Ha most továbblépsz, elveszik. Továbblépsz mentés nélkül?";

function huNumber(v: string): string {
  return v.replace(".", ",");
}

function draftOutOfRange(text: string, range: RangeView | null | undefined): boolean {
  if (!range) return false;
  const n = Number(text.trim().replace(",", "."));
  if (!Number.isFinite(n) || text.trim() === "") return false;
  return (range.min !== null && n < Number(range.min)) || (range.max !== null && n > Number(range.max));
}

function rangeText(r: RangeView | null | undefined): string {
  if (!r) return "";
  const min = r.min === null ? null : huNumber(r.min);
  const max = r.max === null ? null : huNumber(r.max);
  if (min !== null && max !== null) return `ref: ${min}–${max}`;
  if (max !== null) return `ref: ≤ ${max}`;
  return `ref: ≥ ${min}`;
}

export function MeasurementGrid({
  initial,
  groupCode,
  today,
  user,
  canWrite,
  isAdmin,
  people,
  weekly = false,
  basePath = "/vizmeres",
  saveReminder = false,
  tables,
  dayPicker,
}: {
  initial: Grid;
  groupCode: string;
  /** weekly measurement: dilution and RO/SW on the nitrate and phosphate cells */
  weekly?: boolean;
  /** the page of this grid, for the round and day links */
  basePath?: string;
  /** the helper's "Ne felejtsd el menteni!" is on (setting save_reminder, card 0d617f0c) */
  saveReminder?: boolean;
  /** Lili 2026-11-01 22:59 UTC: the page's table picker and day picker, on one row with the save button */
  tables?: ReactNode;
  dayPicker?: ReactNode;
  today: string;
  user: { id: string; role: string };
  /** the effective module level (R-17) allows recording */
  canWrite: boolean;
  /** the effective module level is ADMIN */
  isAdmin: boolean;
  people: { id: string; fullName: string }[];
}) {
  const router = useRouter();
  const tr = useTr();
  const [grid, setGrid] = useState<Grid>(initial);
  // Lili 2026-10-29 (caparium-finomitas-1, item 4): the header row and the pool column stay put, like the feeding
  // sheet's, but ONLY when the table is wider than its place (a phone); where it fits (tablet, desktop) it looks as
  // before. The box is marked while it overflows, and the stickiness lives under that mark (globals.css).
  const scrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const box = scrollRef.current;
    const table = tableRef.current;
    if (!box || !table || typeof ResizeObserver === "undefined") return;
    const measure = () => setOverflow(table.offsetWidth > box.clientWidth + 1);
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    ro.observe(table);
    measure();
    return () => ro.disconnect();
  }, []);
  const [activePool, setActivePool] = useState<string>(initial.layout.pools.find((p) => p.active)?.id ?? "");
  // THE AD-HOC ROWS (Lili 2026-11-28, src/lib/adhoc.ts): a pool picked under the table gets a row here until its first value is
  // saved; from then on the server's grid has it (its measurements make it the day's ad-hoc pool), so nothing else is stored
  const [addedAdhoc, setAddedAdhoc] = useState<{ id: string; name: string }[]>([]);
  const [picking, setPicking] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [metaDrafts, setMetaDrafts] = useState<Record<string, Meta>>({});
  const [cellState, setCellState] = useState<Record<string, CellState>>({});
  const [responsibleId, setResponsibleId] = useState(user.id);
  const [trainee, setTrainee] = useState(false);
  // the time of day only; the date is the chosen day (`grid.day`)
  const [time, setTime] = useState(initial.day === today ? nowTime() : "12:00");
  const [timeTouched, setTimeTouched] = useState(false);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [banner, setBanner] = useState<{ kind: "ok" | "error" | "warn"; text: string } | null>(null);
  const [queueSize, setQueueSize] = useState(0);
  const flushing = useRef(false);
  // The saves of one cell run one after another, each built from the latest state: a dilution
  // and an RO/SW picked in quick succession must not race into two creations of the same cell.
  const gridRef = useRef(grid);
  gridRef.current = grid;
  // the rows: the server's (the members, then the day's ad-hoc pools), then the ad-hoc pools picked here and not saved yet
  const pools = useMemo(
    () => [
      ...grid.layout.pools,
      ...addedAdhoc.filter((a) => !grid.layout.pools.some((p) => p.id === a.id)).map((a) => ({ ...a, active: true, adhoc: true as const })),
    ],
    [grid.layout.pools, addedAdhoc],
  );
  const adhocRef = useRef(new Set<string>());
  adhocRef.current = new Set(pools.filter((p) => p.adhoc).map((p) => p.id));
  const adhocChoices = (grid.adhocChoices ?? []).filter((c) => !pools.some((p) => p.id === c.id));
  // the weekly dilution and RO/SW fields belong to the nitrate and the phosphate only
  const dilutable = useCallback(
    (parameterId: string) => weekly && gridRef.current.layout.parameters.some((p) => p.id === parameterId && p.dilution),
    [weekly],
  );
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const metaRef = useRef(metaDrafts);
  metaRef.current = metaDrafts;
  // point 13 (Lili 2026-11-01): the tester's reading behind a converted draft; the field shows the converted value
  const [rawDrafts, setRawDrafts] = useState<Record<string, string>>({});
  const rawRef = useRef(rawDrafts);
  rawRef.current = rawDrafts;
  const conversionOf = useCallback((parameterId: string) => gridRef.current.layout.parameters.find((p) => p.id === parameterId)?.conversion ?? null, []);
  // the drafts not yet saved: leaving the page with them asks first (the reverse of the old autosave mix-up
  // would be a silently lost measurement)
  // the save reminder's timer (card 0d617f0c, src/lib/save-reminder.ts); leaving with drafts makes it speak at once
  const reminder = useRef<ReturnType<typeof reminderTimer> | null>(null);
  const unsavedRef = useLeaveWarning(new Set([...Object.keys(drafts), ...Object.keys(metaDrafts)]).size, tr(LEAVE_WARNING), () =>
    reminder.current?.leaving(),
  );
  const chains = useRef(new Map<string, Promise<void>>());

  const queueKey = `napplo-queue-v1-${user.id}`;
  const isPastDay = grid.day !== today;
  const readOnly = !canWrite || (isPastDay && !isAdmin);
  const reasonsOn = useReasonsOn();

  const readQueue = useCallback((): QueueItem[] => {
    try {
      return JSON.parse(localStorage.getItem(queueKey) ?? "[]") as QueueItem[];
    } catch {
      return [];
    }
  }, [queueKey]);
  const writeQueue = useCallback(
    (items: QueueItem[]) => {
      try {
        localStorage.setItem(queueKey, JSON.stringify(items));
      } catch {
        /* storage full or blocked: the in-memory state still shows the cell as unsaved */
      }
      setQueueSize(items.length);
    },
    [queueKey],
  );

  // keep the offered time current until the user changes it (ÁLT-07)
  useEffect(() => {
    if (timeTouched || isPastDay) return;
    const t = setInterval(() => setTime(nowTime()), 30_000);
    return () => clearInterval(t);
  }, [timeTouched, isPastDay]);
  const timeLocal = `${grid.day}T${time}`;

  const refresh = useCallback(async () => {
    const seq = grid.selectedRound?.seq;
    const res = await fetch(`/api/grid?groupId=${grid.group.id}&day=${grid.day}${seq ? `&round=${seq}` : ""}`, {
      cache: "no-store",
    });
    if (res.ok) {
      const g = (await res.json()) as Grid;
      gridRef.current = g;
      setGrid(g);
    }
  }, [grid.group.id, grid.day, grid.selectedRound?.seq]);

  // A pool tick (visszamosás, rátöltés, vízcsere) saves on its own click, apart from the values and the Mentés button:
  // it is a fact of the pool and the day, not a measurement. Shown at once, put back with the reason if the server refuses.
  const [tickBusy, setTickBusy] = useState<Record<string, true>>({});
  const toggleTick = useCallback(
    async (poolId: string, kind: TickKind, done: boolean) => {
      const key = `${poolId}:${kind}`;
      // one request per box at a time: a quick on and off could otherwise arrive in the other order and leave the page
      // showing something else than the table holds
      setTickBusy((b) => ({ ...b, [key]: true }));
      const put = (on: boolean) =>
        setGrid((g) => {
          const ticks = { ...g.ticks };
          if (on) ticks[key] = true;
          else delete ticks[key];
          return { ...g, ticks };
        });
      put(done);
      try {
        const res = await fetch("/api/pool-ticks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ requestId: requestId(), groupId: gridRef.current.group.id, poolId, day: gridRef.current.day, kind, done }),
        });
        if (res.ok) return;
        const payload = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        put(!done);
        setBanner({ kind: "error", text: payload.error?.message ?? tr("A jelölő mentése nem sikerült.") });
      } catch {
        put(!done);
        setBanner({ kind: "error", text: tr("Nincs kapcsolat: a jelölő nem mentődött. Próbáld újra.") });
      } finally {
        setTickBusy((b) => {
          const next = { ...b };
          delete next[key];
          return next;
        });
      }
    },
    [tr],
  );

  type SendOutcome = "ok" | "queued" | "failed";

  const send = useCallback(
    async (item: QueueItem, fromQueue: boolean): Promise<SendOutcome> => {
      setCellState((s) => ({ ...s, [item.key]: { state: "saving" } }));
      let res: Response;
      try {
        res = await fetch(item.url, {
          method: item.method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(item.body),
        });
      } catch {
        if (!fromQueue) writeQueue([...readQueue(), item]);
        setCellState((s) => ({ ...s, [item.key]: { state: "queued", message: tr("Nincs kapcsolat, a mentés várakozik") } }));
        return "queued";
      }
      if (res.ok) {
        setCellState((s) => ({ ...s, [item.key]: { state: "saved" } }));
        setDrafts((d) => {
          const next = { ...d };
          delete next[item.key];
          return next;
        });
        return "ok";
      }
      const payload = (await res.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string; existing?: { value: string }; current?: { value: string } };
      };
      const err = payload.error ?? {};
      if (res.status === 401) {
        if (!fromQueue) writeQueue([...readQueue(), item]);
        setBanner({ kind: "error", text: tr("A munkamenet lejárt. Jelentkezz be újra: a be nem küldött értékek megmaradnak ezen az eszközön.") });
        setCellState((s) => ({ ...s, [item.key]: { state: "queued", message: tr("Belépésre vár") } }));
        return "queued";
      }
      if (res.status >= 500) {
        if (!fromQueue) writeQueue([...readQueue(), item]);
        setCellState((s) => ({ ...s, [item.key]: { state: "queued", message: tr("Szerverhiba, újrapróbáljuk") } }));
        return "queued";
      }
      if (err.code === "IMPLAUSIBLE_VALUE" && !item.body.confirmPlausibility) {
        if (window.confirm(`${err.message}\n\n${tr("Beírt érték: {value}", { value: String(item.body.value) })}`)) {
          return send({ ...item, body: { ...item.body, confirmPlausibility: true } }, fromQueue);
        }
      }
      if (err.code === "REASON_REQUIRED" && !item.body.reason) {
        const reason = window.prompt(tr("Korábbi vagy lezárt nap módosítása. Indoklás:"));
        if (reason && reason.trim().length >= 3) return send({ ...item, body: { ...item.body, reason } }, fromQueue);
      }
      if (err.code === "CELL_TAKEN" || err.code === "VERSION_CONFLICT") {
        const server = err.existing ?? err.current;
        setConflict({ key: item.key, draft: String(item.body.value ?? ""), server: { value: server?.value ?? "?" } });
        await refresh();
      }
      setCellState((s) => ({ ...s, [item.key]: { state: "error", message: err.message ?? tr("A mentés nem sikerült.") } }));
      return "failed";
    },
    [readQueue, writeQueue, refresh, tr],
  );

  const flushQueue = useCallback(async () => {
    if (flushing.current) return;
    flushing.current = true;
    try {
      let items = readQueue();
      for (const item of [...items]) {
        const outcome = await send(item, true);
        if (outcome === "queued") break; // still offline: keep the order
        items = items.filter((i) => i !== item && JSON.stringify(i) !== JSON.stringify(item));
        writeQueue(items);
      }
      if (items.length === 0) await refresh();
    } finally {
      flushing.current = false;
    }
  }, [readQueue, writeQueue, send, refresh]);

  useEffect(() => {
    setQueueSize(readQueue().length);
    void flushQueue();
    const t = setInterval(() => void flushQueue(), 15_000);
    const online = () => void flushQueue();
    window.addEventListener("online", online);
    return () => {
      clearInterval(t);
      window.removeEventListener("online", online);
    };
  }, [flushQueue, readQueue]);

  const buildItem = useCallback(
    (poolId: string, parameterId: string, value: string, overwrite?: { version: number }, meta?: Meta, raw?: string): QueueItem => {
      const key = `${poolId}:${parameterId}`;
      const existing = gridRef.current.cells[key];
      const common = {
        requestId: requestId(),
        clientTimestamp: new Date().toISOString(),
        value,
        responsibleUserId: responsibleId,
        traineePerformed: trainee,
        ...(dilutable(parameterId) && meta ? { dilution: meta.dilution, diluentWater: meta.diluentWater } : {}),
        // the reading goes with the value: the server converts it again and keeps it
        ...(raw !== undefined ? { rawReading: raw } : {}),
      };
      if (existing) {
        // an edit keeps the original measurement time unless the user changed the time field
        return {
          key,
          url: `/api/measurements/${existing.id}`,
          method: "PATCH",
          body: { ...common, expectedVersion: overwrite?.version ?? existing.version, ...(timeTouched ? { measuredAtLocal: timeLocal } : {}) },
        };
      }
      return {
        key,
        url: "/api/measurements",
        method: "POST",
        body: {
          ...common,
          groupId: grid.group.id,
          roundId: grid.selectedRound?.id ?? null,
          poolId,
          parameterId,
          measuredAtLocal: timeLocal,
          ...(adhocRef.current.has(poolId) ? { adhoc: true } : {}),
        },
      };
    },
    [grid, responsibleId, trainee, timeLocal, timeTouched, dilutable],
  );

  const invalidateItem = (key: string, id: string, version: number, why: { reason?: string }): QueueItem => ({
    key,
    url: `/api/measurements/${id}/invalidate`,
    method: "POST",
    body: { requestId: requestId(), clientTimestamp: new Date().toISOString(), expectedVersion: version, ...why },
  });

  const metaOf = useCallback(
    (key: string): Meta => {
      const c = grid.cells[key];
      return metaDrafts[key] ?? { dilution: c?.dilution ?? null, diluentWater: c?.diluentWater ?? null };
    },
    [grid.cells, metaDrafts],
  );

  const doSave = useCallback(
    async (poolId: string, parameterId: string, metaOverride?: Meta, emptying?: { reason?: string }): Promise<SendOutcome | "none"> => {
      const key = `${poolId}:${parameterId}`;
      const existing = gridRef.current.cells[key];
      const draftText = draftsRef.current[key];
      const text = draftText ?? (existing ? existing.value : undefined);
      const meta = metaOverride ??
        metaRef.current[key] ?? { dilution: existing?.dilution ?? null, diluentWater: existing?.diluentWater ?? null };
      // a reading typed for a converted parameter, the field not yet left: it is the reading all the same
      const conv = conversionOf(parameterId);
      const raw = rawRef.current[key] ?? (conv && draftText !== undefined && draftText.trim() !== "" ? draftText.trim() : undefined);
      // only what was sent is cleared: a newer edit made while saving stays a draft
      const clear = () => {
        setRawDrafts((d) => {
          if (!(key in d) || d[key] !== raw) return d;
          const next = { ...d };
          delete next[key];
          return next;
        });
        setDrafts((d) => {
          if (d[key] !== draftText) return d;
          const next = { ...d };
          delete next[key];
          return next;
        });
        setMetaDrafts((d) => {
          const m = d[key];
          if (!m || m.dilution !== meta.dilution || m.diluentWater !== meta.diluentWater) return d;
          const next = { ...d };
          delete next[key];
          return next;
        });
      };
      if (text === undefined || text.trim() === "") {
        // an emptied saved value: its measurement is invalidated, on the version shown; only the save button confirms
        // it (`emptying`), any other path leaves the draft as it is rather than drop it
        if (draftText !== undefined && existing) {
          if (!emptying) return "none";
          const outcome = await send(invalidateItem(key, existing.id, existing.version, emptying), false);
          if (outcome === "ok") {
            await refresh();
            clear();
          }
          return outcome;
        }
        if (draftText !== undefined) clear();
        return "none"; // a dilution without a value waits for the value
      }
      // the field holds the value before the dilution (Lili 2026-11-01 22:35 UTC): compared with that
      const valueChanged = !existing || text.trim().replace(",", ".") !== (existing.baseValue ?? existing.value);
      const metaChanged =
        dilutable(parameterId) && (!existing || meta.dilution !== existing.dilution || meta.diluentWater !== existing.diluentWater);
      if (!valueChanged && !metaChanged) {
        clear();
        return "none";
      }
      const outcome = await send(buildItem(poolId, parameterId, text.trim(), undefined, meta, raw), false);
      if (outcome === "ok") {
        await refresh();
        clear();
      }
      return outcome;
    },
    [send, buildItem, refresh, dilutable, conversionOf],
  );

  const saveCell = useCallback(
    (poolId: string, parameterId: string, metaOverride?: Meta, emptying?: { reason?: string }): Promise<SendOutcome | "none" | undefined> => {
      const key = `${poolId}:${parameterId}`;
      const next = (chains.current.get(key) ?? Promise.resolve())
        .then(() => doSave(poolId, parameterId, metaOverride, emptying))
        .catch(() => undefined);
      chains.current.set(
        key,
        next.then(() => undefined),
      );
      return next;
    },
    [doSave],
  );

  const saveAll = useCallback(async () => {
    setBanner(null);
    const emptied = Object.keys(drafts).filter((k) => drafts[k]!.trim() === "" && gridRef.current.cells[k]);
    let emptying: { reason?: string } | null = {};
    if (emptied.length) {
      emptying = askReason(reasonsOn, tr("A kiürített mérések érvénytelenítési oka:"), tr("{n} kiürített mérés érvénytelenítődik. Folytatod?", { n: emptied.length }));
      if (!emptying) return;
    }
    let failed = 0;
    for (const key of new Set([...Object.keys(drafts), ...Object.keys(metaDrafts)])) {
      const [poolId, parameterId] = key.split(":");
      if ((await saveCell(poolId, parameterId, undefined, emptying)) === "failed") failed++;
    }
    await flushQueue();
    const left = readQueue().length;
    setBanner(
      failed
        ? { kind: "error", text: tr("{n} érték nem lett mentve: az ok a cellánál látszik.", { n: failed }) }
        : left
          ? { kind: "warn", text: tr("{n} mentés várakozik a kapcsolatra.", { n: left }) }
          : { kind: "ok", text: tr("Minden érték mentve.") },
    );
    // the page around the table is the server's: a save can change the day's state (an old day keyed in is born open for the
    // backfill), and the header must say what the server holds, or it offers what the server then refuses (Lili 2026-11-02;
    // e2e old-day.spec.ts). The table keeps its own state: `initial` only seeds it.
    router.refresh();
  }, [drafts, metaDrafts, saveCell, flushQueue, readQueue, reasonsOn, router, tr]);

  const openNewRound = useCallback(async () => {
    if (unsavedRef.current > 0) reminder.current?.leaving();
    if (unsavedRef.current > 0 && !window.confirm(tr(LEAVE_WARNING))) return;
    const res = await fetch("/api/rounds", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: requestId(), clientTimestamp: new Date().toISOString(), groupId: grid.group.id, day: grid.day }),
    });
    const body = (await res.json().catch(() => ({}))) as { round?: { seq: number }; error?: { message?: string } };
    if (!res.ok || !body.round) {
      setBanner({ kind: "error", text: body.error?.message ?? tr("Új mérési kör nem nyitható.") });
      return;
    }
    router.push(`${basePath}?csoport=${groupCode}&nap=${grid.day}&kor=${body.round.seq}`);
    router.refresh();
  }, [grid.group.id, grid.day, groupCode, router, basePath, tr]);

  const keepDraft = useCallback(async () => {
    if (!conflict) return;
    const [poolId, parameterId] = conflict.key.split(":");
    const fresh = grid.cells[conflict.key];
    if (!fresh) return;
    setConflict(null);
    // an emptied value kept against a newer one: the newer one is invalidated, as the draft asked
    const item =
      conflict.draft.trim() === ""
        ? invalidateItem(conflict.key, fresh.id, fresh.version, {})
        : buildItem(poolId, parameterId, conflict.draft, { version: fresh.version }, metaOf(conflict.key), rawRef.current[conflict.key]);
    const outcome = await send(item, false);
    if (outcome === "ok") await refresh();
  }, [conflict, grid.cells, send, buildItem, refresh, metaOf]);

  const loadFresh = useCallback(async () => {
    if (!conflict) return;
    setDrafts((d) => {
      const next = { ...d };
      delete next[conflict.key];
      return next;
    });
    setRawDrafts((d) => {
      const next = { ...d };
      delete next[conflict.key];
      return next;
    });
    setCellState((s) => ({ ...s, [conflict.key]: { state: "saved" } }));
    setConflict(null);
    await refresh();
  }, [conflict, refresh]);

  const dropAdhoc = useCallback(
    (poolId: string) => {
      const mine = (k: string) => k.startsWith(`${poolId}:`);
      if ([...Object.keys(draftsRef.current), ...Object.keys(metaRef.current)].some(mine) && !window.confirm(tr("Elveted az alkalmi sort a beírt értékekkel együtt?"))) return;
      const without = <T,>(d: Record<string, T>) => Object.fromEntries(Object.entries(d).filter(([k]) => !mine(k)));
      setDrafts(without);
      setMetaDrafts(without);
      setRawDrafts(without);
      setAddedAdhoc((a) => a.filter((p) => p.id !== poolId));
    },
    [tr],
  );

  // the warning follows what the cells show: a typed, not yet saved value too (it is useful at the moment of typing)
  const anyOut = useMemo(
    () =>
      Object.entries(grid.cells).some(
        ([key, c]) => drafts[key] === undefined && (c.reference === "LOW" || c.reference === "HIGH"),
      ) || Object.entries(drafts).some(([key, draft]) => draftOutOfRange(draft, grid.currentRanges[key])),
    [grid.cells, grid.currentRanges, drafts],
  );
  const unsaved = new Set([...Object.keys(drafts), ...Object.keys(metaDrafts)]).size;
  // every field of the active pools has a value, typed or saved: the form is "filled" for the save reminder
  const complete = formComplete(
    // an ad-hoc row is not part of the table's daily round: a few of its values are enough
    grid.layout.pools.filter((p) => p.active && !p.adhoc).flatMap((p) => grid.layout.parameters.filter((x) => !x.pools || x.pools.includes(p.id)).map((x) => `${p.id}:${x.id}`)),
    (k) => drafts[k] ?? grid.cells[k]?.value,
  );
  useEffect(() => {
    const timer = reminderTimer(announceReminder, {
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (h) => window.clearTimeout(h as number),
    });
    reminder.current = timer;
    // any input on the page is activity: the quiet minute starts again
    const poke = () => timer.poke();
    for (const type of ["keydown", "pointerdown", "input"] as const) document.addEventListener(type, poke, true);
    return () => {
      for (const type of ["keydown", "pointerdown", "input"] as const) document.removeEventListener(type, poke, true);
      timer.dispose();
      reminder.current = null;
      announceReminder(false);
    };
  }, []);
  useEffect(() => {
    reminder.current?.update(reminderWanted({ on: saveReminder && !readOnly, complete, unsaved }));
  });

  return (
    <>
      <div className="toolbar toolbar-end water-head-row" data-testid="water-head-row">
        {/* each slot in its own keyed Fragment: the page builds these elements on the server, and in next dev React warned
            "Each child in a list should have a unique key" for each of them here (card b2cc369c; measured: either slot alone
            triggered it, both empty gave none); inside the Fragment the slot is a single child, not a list member */}
        <Fragment key="tables">{tables}</Fragment>
        <div className="water-head-actions">
          <Fragment key="day-picker">{dayPicker}</Fragment>
          {!readOnly && (
            <button className="btn" type="button" onClick={saveAll} data-testid="save-all">
              {tr("Mentés")}
            </button>
          )}
        </div>
      </div>
      {grid.rounds.length > 0 && (
        <div className="toolbar water-rounds-row">
          <div className="tabs" aria-label={tr("Mérési körök")}>
            {grid.rounds.map((r) => (
              <a
                key={r.id}
                className={`tab${grid.selectedRound?.id === r.id ? " active" : ""}`}
                href={`${basePath}?csoport=${groupCode}&nap=${grid.day}&kor=${r.seq}`}
              >
                {tr("{n}. mérés", { n: r.seq })}
              </a>
            ))}
            {!readOnly && (
              <button className="btn btn-soft" type="button" onClick={openNewRound} data-testid="new-round">
                {tr("Új mérés ma")}
              </button>
            )}
          </div>
        </div>
      )}

      {!canWrite && (
        <div className="banner banner-warn" style={{ marginBottom: 16 }}>
          {tr("Ebben a modulban csak olvasási jogod van.")}
        </div>
      )}
      {canWrite && isPastDay && (
        <div className="banner banner-warn" style={{ marginBottom: 16 }}>
          {tr(
            isAdmin
              ? reasonsOn
                ? "Korábbi nap: minden módosításhoz indoklás kell, és bekerül a módosítási naplóba."
                : "Korábbi nap: minden módosítás bekerül a módosítási naplóba."
              : "Korábbi nap: csak megtekintés. Módosítani adminisztrátor tud.",
          )}
        </div>
      )}

      <div className="card">
        <h2>
          {/* Lili 2026-10-30 18:58 UTC (msg 1565802152033521714): the weekly page said "Napi paraméterek" */}
          {tr(weekly ? "Heti paraméterek" : "Napi paraméterek")}
          {grid.selectedRound ? ` · ${tr("{n}. mérés", { n: grid.selectedRound.seq })}` : ""}
        </h2>
        <p className="hint">
          {tr("A beírt értékek a Mentés gombbal rögzülnek, addig szabadon javíthatók. Egy új mérés nem írja felül a korábbit.")}
        </p>
        {!readOnly && (
          <div className="toolbar">
            <label className="field">
              {tr("Mérés időpontja")}
              <input
                className="input"
                type="time"
                value={time}
                onChange={(e) => {
                  setTime(e.target.value);
                  setTimeTouched(true);
                }}
                data-testid="measured-at"
              />
            </label>
            <label className="field">
              {tr("Mérést végezte")}
              <select className="input" value={responsibleId} onChange={(e) => setResponsibleId(e.target.value)}>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.fullName}
                  </option>
                ))}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={trainee} onChange={(e) => setTrainee(e.target.checked)} />
              {tr("Gyakornok végezte")}
            </label>
          </div>
        )}
        <div ref={scrollRef} className={`table-scroll${overflow ? " grid-overflow" : ""}`} data-testid="grid-scroll">
          <table ref={tableRef} className="grid-table">
            <thead>
              <tr>
                <th>{tr("Medence")}</th>
                {grid.layout.parameters.map((p) => (
                  <th key={p.id}>
                    {tr(p.name)}
                    {p.unit.symbol !== p.name ? ` · ${p.unit.symbol}` : ""}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pools.map((pool) => {
                // an inactive pool (a renovation) is here only on a day it was measured: shown, not written
                const active = pool.id === activePool && !readOnly && pool.active;
                return (
                  <tr
                    key={pool.id}
                    className={`${active ? "active-row" : pool.active ? "" : "pool-off"}${pool.adhoc ? " adhoc-row" : ""}` || undefined}
                    data-testid={`row-${pool.name}`}
                  >
                    <td className="pool-cell">
                      <button type="button" onClick={() => pool.active && setActivePool(pool.id)} aria-pressed={active} disabled={!pool.active}>
                        {pool.name}
                        {!pool.active && <span className="hint"> ({tr("inaktív")})</span>}
                        {pool.adhoc && (
                          <span className="hint" data-testid={`adhoc-${pool.name}`}>
                            {" "}
                            ({tr("alkalmi")})
                          </span>
                        )}
                      </button>
                      {pool.adhoc && !grid.layout.pools.some((p) => p.id === pool.id) && (
                        // a row picked here and not saved yet can be taken back; a saved one goes as its values do (emptied, saved)
                        <button
                          type="button"
                          className="btn btn-soft adhoc-drop"
                          onClick={() => dropAdhoc(pool.id)}
                          aria-label={tr("{pool}: alkalmi sor elvetése", { pool: pool.name })}
                          data-testid={`adhoc-drop-${pool.name}`}
                        >
                          {tr("Mégse")}
                        </button>
                      )}
                      {(grid.tickKinds[pool.id] ?? []).length > 0 && (
                        <div className="pool-ticks">
                          {(() => {
                            const kinds = grid.tickKinds[pool.id] ?? [];
                            const filters = kinds.includes("BACKWASH_2");
                            const box = (kind: TickKind, text: string, label?: string) => (
                              <label key={kind} className="check pool-tick">
                                <input
                                  type="checkbox"
                                  checked={!!grid.ticks[`${pool.id}:${kind}`]}
                                  disabled={readOnly || !pool.active || !!tickBusy[`${pool.id}:${kind}`]}
                                  onChange={(e) => void toggleTick(pool.id, kind, e.target.checked)}
                                  aria-label={label}
                                  data-testid={`tick-${pool.name}-${kind}`}
                                />
                                {text}
                              </label>
                            );
                            // Lili 2026-12-02: the top-up of the big pools' group is two ticks, SW and RO. A day that has the older single top-up
                            // shows that one instead (it can be taken off, and then the two boxes are back): the old days stay as they were.
                            const legacyTopup = !!grid.ticks[`${pool.id}:TOPUP`];
                            return kinds.map((kind) =>
                              kind === "TOPUP_RO" ? null : kind === "TOPUP_SW" ? (
                                legacyTopup ? (
                                  box("TOPUP", tr(TICK_TEXT.TOPUP))
                                ) : (
                                  <span key="topup" className="pool-tick pool-tick-filters" role="group" aria-label={tr("Rátöltés, SW és RO")}>
                                    {tr(TICK_TEXT.TOPUP)}
                                    {box("TOPUP_SW", "SW", tr("Rátöltés, SW"))}
                                    {box("TOPUP_RO", "RO", tr("Rátöltés, RO"))}
                                  </span>
                                )
                              ) : filters && FILTER_TICKS.includes(kind) ? (
                                kind === "BACKWASH" ? (
                                  <span key="filters" className="pool-tick pool-tick-filters" role="group" aria-label={tr("Visszamosás, homokszűrők")}>
                                    {tr(TICK_TEXT.BACKWASH)}
                                    {FILTER_TICKS.map((k, i) => box(k, String(i + 1), tr("Visszamosás, {n}. homokszűrő", { n: i + 1 })))}
                                  </span>
                                ) : null
                              ) : (
                                box(kind, tr(TICK_TEXT[kind]))
                              ),
                            );
                          })()}
                        </div>
                      )}
                    </td>
                    {grid.layout.parameters.map((param) => {
                      const key = `${pool.id}:${param.id}`;
                      const cell = grid.cells[key];
                      const draft = drafts[key];
                      const st = cellState[key];
                      // Lili 2026-11-01 22:35 UTC: the weekly dilution is a factor. The field holds the value before it (as typed), the
                      // result (x dilution) shows under the field; a row that is not open shows the result
                      const dilution = weekly && param.dilution ? metaOf(key).dilution : null;
                      const inputShown = draft ?? (cell ? huNumber(cell.baseValue ?? cell.value) : "");
                      const shown = draft ?? (cell ? huNumber(cell.value) : "");
                      const typed = draft !== undefined ? parseDecimalInput(draft) : null;
                      const draftResult = typed !== null && dilution && dilution > 1 ? canonicalDecimal(multiplyDecimal(typed, String(dilution))) : null;
                      const result = draft !== undefined ? draftResult : dilution && dilution > 1 && cell?.baseValue ? cell.value : null;
                      const out =
                        draft !== undefined
                          ? draftOutOfRange(draftResult ?? draft, grid.currentRanges[key])
                          : cell?.reference === "LOW" || cell?.reference === "HIGH";
                      const range = cell?.range ?? grid.currentRanges[key];
                      // point 9 (Lili 2026-11-01): a measurement started in some pools only; in the others its column is a dash
                      // (an ad-hoc row has every column: the pool was picked, not the parameters)
                      if (!pool.adhoc && param.pools && !param.pools.includes(pool.id) && !cell) {
                        return (
                          <td key={param.id} className="cell-na" data-label={`${tr(param.name)}${param.unit.symbol !== param.name ? ` · ${param.unit.symbol}` : ""}`}>
                            <div className="cell-value empty" data-testid={`na-${pool.name}-${param.name}`} title={tr("Ebben a medencében ezt nem mérik")}>
                              –
                            </div>
                          </td>
                        );
                      }
                      // point 13: a converted value carries a small dot; its title names the reading
                      const rawShown = draft !== undefined ? rawDrafts[key] : (cell?.rawReading ?? undefined);
                      const convLabel = draft !== undefined ? param.conversion?.label : (cell?.conversionLabel ?? undefined);
                      const dot =
                        rawShown !== undefined ? (
                          <span
                            className="conv-dot"
                            data-testid={`conv-${pool.name}-${param.name}`}
                            title={convLabel ? tr("Átváltott érték ({label}), leolvasva: {raw}", { label: convLabel, raw: huNumber(rawShown) }) : tr("Átváltott érték, leolvasva: {raw}", { raw: huNumber(rawShown) })}
                            aria-label={tr("átváltott érték, leolvasva {raw}", { raw: huNumber(rawShown) })}
                          />
                        ) : null;
                      return (
                        <td key={param.id} data-label={`${tr(param.name)}${param.unit.symbol !== param.name ? ` · ${param.unit.symbol}` : ""}`}>
                          {active ? (
                            // Lili 2026-10-29: the same corner X as on the feeding sheet (ClearX)
                            <span className="clearable clearable-block">
                              <input
                                className={`cell-input${out ? " out" : ""}`}
                                inputMode="decimal"
                                autoComplete="off"
                                aria-label={`${pool.name} ${param.name}`}
                                data-testid={`cell-${pool.name}-${param.name}`}
                                value={inputShown}
                                onChange={(e) => {
                                  setDrafts((d) => ({ ...d, [key]: e.target.value }));
                                  // typing again: a new reading, converted when the field is left
                                  setRawDrafts((d) => {
                                    if (!(key in d)) return d;
                                    const next = { ...d };
                                    delete next[key];
                                    return next;
                                  });
                                }}
                                onBlur={() => {
                                  // point 13: the reading becomes the value at once, and stays in the field as if typed
                                  const typed = draftsRef.current[key];
                                  if (!param.conversion || typed === undefined || typed.trim() === "" || rawRef.current[key] !== undefined) return;
                                  const v = convertReading(typed, param.conversion);
                                  if (v === null) return;
                                  setRawDrafts((d) => ({ ...d, [key]: typed.trim() }));
                                  setDrafts((d) => ({ ...d, [key]: huNumber(v) }));
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                                }}
                              />
                              {dot}
                              <ClearX shown={inputShown !== ""} label={tr("Kiürítés, {pool}, {param}", { pool: pool.name, param: param.name })} onClear={() => {
                                  setDrafts((d) => ({ ...d, [key]: "" }));
                                  setRawDrafts((d) => {
                                    if (!(key in d)) return d;
                                    const next = { ...d };
                                    delete next[key];
                                    return next;
                                  });
                                }} />
                            </span>
                          ) : (
                            <div
                              className={`cell-value${shown ? "" : " empty"}${out ? " out" : ""}`}
                              data-testid={`value-${pool.name}-${param.name}`}
                              onClick={() => !readOnly && setActivePool(pool.id)}
                            >
                              {shown || "–"}
                              {dot}
                            </div>
                          )}
                          {weekly && param.dilution && (
                            <WeeklyMeta
                              label={`${pool.name} ${param.name}`}
                              testId={`${pool.name}-${param.name}`}
                              meta={metaOf(key)}
                              // in every pool's row, not only the active one (Balázs 2026-10-20 08:32 UTC, msg
                              // 1562020634588876821): a pick there makes its row the active one for the value
                              editable={!readOnly}
                              onChange={(m) => {
                                if (pool.id !== activePool && pool.active) setActivePool(pool.id);
                                // a draft like the value: saved by the Mentés button, with the value
                                setMetaDrafts((d) => ({ ...d, [key]: m }));
                              }}
                            />
                          )}
                          <div className="cell-meta">
                            {st?.state === "saving" && <span>{tr("Mentés…")}</span>}
                            {st?.state === "queued" && <span className="wait">{st.message}</span>}
                            {st?.state === "error" && <span className="err">{st.message}</span>}
                            {(!st || st.state === "saved") && cell && (
                              <span>
                                {cell.localTime} · {cell.responsibleMonogram}
                              </span>
                            )}
                            {result !== null && dilution && (
                              <span className="dil-result" data-testid={`dil-${pool.name}-${param.name}`}>
                                {" "}
                                ×{dilution} = {huNumber(result)}
                              </span>
                            )}
                            {out && <span className="ref"> {rangeText(range)}</span>}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {/* Lili 2026-11-28: "+ Alkalmi medence" under the table, daily and weekly; the row is for this day only */}
        {!readOnly && adhocChoices.length > 0 && (
          <div className="toolbar adhoc-add" data-testid="adhoc-add">
            {picking ? (
              <>
                <label className="field">
                  {tr("Alkalmi medence")}
                  <select
                    className="input"
                    autoFocus
                    defaultValue=""
                    onChange={(e) => {
                      const choice = adhocChoices.find((c) => c.id === e.target.value);
                      if (!choice) return;
                      setAddedAdhoc((a) => [...a, choice]);
                      setActivePool(choice.id);
                      setPicking(false);
                    }}
                    data-testid="adhoc-pick"
                  >
                    <option value="">{tr("Válassz medencét")}</option>
                    {adhocChoices.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button className="btn btn-soft" type="button" onClick={() => setPicking(false)}>
                  {tr("Mégse")}
                </button>
              </>
            ) : (
              <button className="btn btn-soft" type="button" onClick={() => setPicking(true)} data-testid="adhoc-open">
                + {tr("Alkalmi medence")}
              </button>
            )}
          </div>
        )}
      </div>

      {conflict && (
        <div className="card conflict" role="alertdialog" aria-label={tr("Mentési ütközés")} data-testid="conflict">
          <h2>{tr("Figyelem: a mérés időközben megváltozott")}</h2>
          <p>
            {tr("Más már mentett ide értéket:")} <b>{huNumber(conflict.server.value)}</b>. {tr("A te még nem mentett értéked:")}{" "}
            <b>{conflict.draft.trim() === "" ? tr("üres (érvénytelenítés)") : huNumber(conflict.draft)}</b>. {tr("Egyik változatot sem írjuk felül automatikusan.")}
          </p>
          <div className="versions">
            <div className="field">
              {tr("Szerveren mentve")}
              <span className="pill">{huNumber(conflict.server.value)}</span>
            </div>
            <div className="field">
              {tr("Saját piszkozat")}
              <span className="pill">{conflict.draft.trim() === "" ? tr("üres (érvénytelenítés)") : huNumber(conflict.draft)}</span>
            </div>
          </div>
          <div className="actions">
            <button className="btn btn-dark" type="button" onClick={keepDraft}>
              {tr("Piszkozat megtartása")}
            </button>
            <button className="btn" type="button" onClick={loadFresh}>
              {tr("Friss adat betöltése")}
            </button>
          </div>
          <p className="hint">{tr("A döntésig az eredeti bejegyzés változatlan.")}</p>
        </div>
      )}

      <div className="status-row">
        {queueSize > 0 ? (
          <div className="banner banner-warn" data-testid="queue">
            {tr("{n} mentés várakozik a kapcsolatra, nem veszett el", { n: queueSize })}
          </div>
        ) : (
          <div className="banner banner-ok">
            <span className="dot" />
            {unsaved > 0 ? tr("{n} érték még nincs mentve: a Mentés gombbal rögzül", { n: unsaved }) : tr("Nincs mentetlen érték")}
          </div>
        )}
        {anyOut && <div className="banner banner-error">↗ {tr("Eltérés a referenciaértéktől")}</div>}
        {banner && (
          <div className={`banner banner-${banner.kind}`} role="status" data-testid="banner">
            {banner.text}
          </div>
        )}
      </div>
    </>
  );
}

function WeeklyMeta({
  label,
  testId,
  meta,
  editable,
  onChange,
}: {
  label: string;
  testId: string;
  meta: Meta;
  editable: boolean;
  onChange: (m: Meta) => void;
}) {
  const tr = useTr();
  if (!editable) {
    const parts = [meta.dilution ? `1:${meta.dilution}` : null, meta.diluentWater].filter(Boolean);
    return <div className="cell-meta" data-testid={`meta-${testId}`}>{parts.length ? parts.join(" · ") : " "}</div>;
  }
  return (
    <div className="meta-row">
      <select
        className="meta-select"
        aria-label={tr("{label} hígítás", { label })}
        data-testid={`dilution-${testId}`}
        value={meta.dilution ?? ""}
        onChange={(e) => onChange({ ...meta, dilution: e.target.value ? Number(e.target.value) : null })}
      >
        <option value="">{tr("hígítás")}</option>
        {DILUTIONS.map((d) => (
          <option key={d} value={d}>
            1:{d}
          </option>
        ))}
      </select>
      <select
        className="meta-select"
        aria-label={tr("{label} hígító víz", { label })}
        data-testid={`diluent-${testId}`}
        value={meta.diluentWater ?? ""}
        onChange={(e) => onChange({ ...meta, diluentWater: (e.target.value || null) as Meta["diluentWater"] })}
      >
        <option value="">RO/SW</option>
        <option value="RO">RO</option>
        <option value="SW">SW</option>
      </select>
    </div>
  );
}
