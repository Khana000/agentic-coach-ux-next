"use client";
import { useState } from "react";
import { acceptedVoicePlan } from "../lib/agreement";
import { isIsoDate, type PlanItem } from "../lib/action-plan";
import { exportedSessionDate, readExportedTranscript } from "../lib/transcript-recovery";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function RecoverActions({ sessionId, onSaved }: { sessionId?: string; onSaved: () => void }) {
  const [raw, setRaw] = useState("");
  const [day, setDay] = useState("");
  const [plan, setPlan] = useState<PlanItem[]>([]);
  const [sourceHash, setSourceHash] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [saved, setSaved] = useState(false);

  const resetReview = () => { setPlan([]); setSourceHash(""); setSaved(false); setNotice(""); };

  const review = async () => {
    setBusy(true); resetReview();
    try {
      if (sessionId) {
        const response = await fetch("/api/actions/recover?sessionId=" + encodeURIComponent(sessionId), { cache: "no-store" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not read the saved session.");
        setPlan(result.plan);
        if (!result.plan.length) setNotice("No explicitly approved actions were found in this session.");
        return;
      }
      if (!raw || !isIsoDate(day)) throw new Error("Choose a TXT transcript and confirm the date of the original session.");
      const messages = readExportedTranscript(raw);
      const result = acceptedVoicePlan(messages, day);
      if (!result.length) { setNotice("No explicitly approved actions were found. Nothing was uploaded."); return; }
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(messages)));
      setSourceHash(Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""));
      setPlan(result);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not review agreed actions.");
    } finally { setBusy(false); }
  };

  const save = async () => {
    setBusy(true); setNotice("");
    try {
      const response = await fetch("/api/actions/recover", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(sessionId ? { sessionId } : { sourceHash }), reviewed: true,
          actions: plan.map((item) => ({ title: item.activity, dueAt: item.dueDate, dueTime: item.time ?? null })),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save the actions.");
      if (!Array.isArray(data.actions) || data.actions.length !== plan.length)
        throw new Error("Could not verify that all actions were saved.");
      setSaved(true);
      setRaw("");
      setNotice("Verified " + data.actions.length + " agreed actions in Action Hub. No email sent.");
      onSaved();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not save the actions.");
    } finally { setBusy(false); }
  };
  return (
    <details className="action-editor">
      <summary>{sessionId ? "Recover agreed actions from this session" : "Recover agreed actions from a transcript"}</summary>
      {!sessionId && (
        <>
          <p>Your TXT stays in this browser. Only the actions you review and save are sent to Action Hub.</p>
          <label>Coaching transcript (.txt)
            <Input type="file" accept=".txt,text/plain" disabled={busy} onChange={async (e) => {
              const file = e.currentTarget.files?.[0];
              setRaw(""); setDay(""); resetReview();
              if (!file) return;
              if (!/\.txt$/i.test(file.name) || file.size > 250_000) { setNotice("Choose a TXT transcript under 250 KB."); return; }
              setBusy(true);
              try { setRaw(await file.text()); setDay(exportedSessionDate(file.name)); }
              catch { setNotice("Could not open that file."); }
              finally { setBusy(false); }
            }} />
          </label>
          <label>Original session date (UK time)
            <Input type="date" value={day} disabled={busy} onChange={(e) => { setDay(e.target.value); resetReview(); }} />
          </label>
        </>
      )}
      <Button type="button" variant="outline" disabled={busy || (!sessionId && (!raw || !day))} onClick={review}>Review agreed actions</Button>
      {plan.length > 0 && (
        <>
          <p>Check the due dates before saving. Leave a date blank if none was agreed.</p>
          <ol>
            {plan.map((item, i) => <li key={item.id || i}>
              <label>{item.activity}
                <Input type="date" value={item.dueDate ?? ""} disabled={busy || saved} onChange={(e) => {
                  const dueDate = e.target.value || null;
                  setPlan((current) => current.map((row, j) => i === j ? { ...row, dueDate, time: dueDate ? row.time : null } : row));
                }} />
              </label>
              {item.time ? <span> {item.time} UK time</span> : null}
            </li>)}
          </ol>
          <Button type="button" disabled={busy || saved} onClick={save}>Confirm and save reviewed actions</Button>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}
