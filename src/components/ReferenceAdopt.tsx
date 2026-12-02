"use client";

// The re-link of the corrected pool references (acrobot 64836, 2026-12-02): the list the one-off repair (prisma/reference-adopt.ts) prints as its dry run,
// and a button per row that does it. The admin sees what would move before pressing; the result stays on the page below the table (the row itself
// leaves the list once it is done, so the page refresh would otherwise take the answer with it).
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { AdoptRow } from "@/lib/reference-adopt-view";
import { useTr } from "./LangProvider";

function requestId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function bandText(min: string | null, max: string | null, unit: string): string {
  const text = min !== null && max !== null ? `${min.replace(".", ",")} – ${max.replace(".", ",")}` : max !== null ? `≤ ${max.replace(".", ",")}` : `≥ ${(min ?? "").replace(".", ",")}`;
  return `${text} ${unit}`;
}

export function ReferenceAdopt({ rows }: { rows: AdoptRow[] }) {
  const tr = useTr();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<{ key: string; ok: boolean; text: string }[]>([]);

  async function run(row: AdoptRow) {
    const vars = { pool: row.pool, parameter: row.parameter };
    if (!window.confirm(tr("Átsorolod a {pool} {parameter} méréseit a medence saját határára? A korábbi mérések megítélése is megváltozik.", vars))) return;
    setBusy(row.rangeId);
    let result: { key: string; ok: boolean; text: string };
    try {
      const res = await fetch("/api/admin/reference-adopt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: requestId(), rangeId: row.rangeId }),
      });
      if (res.ok) {
        const b = (await res.json()) as { measurementsMoved?: number };
        result = { key: row.rangeId, ok: true, text: tr("{pool} {parameter}: {n} mérés átkötve.", { ...vars, n: b.measurementsMoved ?? 0 }) };
      } else {
        const b = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        result = { key: row.rangeId, ok: false, text: `${row.pool} ${row.parameter}: ${b.error?.message ?? tr("Az átsorolás nem sikerült.")}` };
      }
    } catch {
      result = { key: row.rangeId, ok: false, text: `${row.pool} ${row.parameter}: ${tr("Nincs kapcsolat a szerverrel.")}` };
    }
    setBusy(null);
    setResults((r) => [result, ...r.filter((x) => x.key !== result.key)]);
    router.refresh();
  }

  return (
    <div data-testid="reference-adopt">
      <h3 style={{ marginTop: 20 }}>{tr("Referencia átsorolás (helyesbítés visszamenőleg)")}</h3>
      <p className="hint">
        {tr("Itt állnak azok a medence-határok, amelyeket 2026. 12. 02. óta helyesbítésként mentettek, de a medence korábbi mérései még a közös határt mutatják. Az Átsorolás gombbal a medence saját határa a korábbi mérésekre is érvényes lesz. Naplózva van, az átkötött mérések listájával.")}
      </p>
      {rows.length === 0 ? (
        <p className="hint" data-testid="reference-adopt-empty">{tr("Nincs átsorolandó referencia.")}</p>
      ) : (
        <div className="table-scroll">
          <table className="log-table" data-testid="reference-adopt-table">
            <thead>
              <tr>
                <th>{tr("Medence")}</th>
                <th>{tr("Paraméter")}</th>
                <th>{tr("Határ")}</th>
                <th>{tr("Mentve")}</th>
                <th>{tr("Átkötendő mérés")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.rangeId} data-testid={`reference-adopt-${r.pool}-${r.parameter}`}>
                  <td>{r.pool}</td>
                  <td>{r.parameter}</td>
                  <td>{bandText(r.min, r.max, r.unit)}</td>
                  <td>{r.savedAt}</td>
                  <td>{tr("{n} mérés", { n: r.toMove })}</td>
                  <td className="keep">
                    <button className="btn" type="button" disabled={busy !== null} aria-label={tr("{pool} {parameter} átsorolása", { pool: r.pool, parameter: r.parameter })} onClick={() => void run(r)}>
                      {tr("Átsorolás")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {results.map((x) => (
        <p key={x.key} className={x.ok ? "hint" : "err"} role="status" data-testid="reference-adopt-result">
          {x.text}
        </p>
      ))}
    </div>
  );
}
