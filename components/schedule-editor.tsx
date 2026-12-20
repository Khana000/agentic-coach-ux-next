import { useState } from "react";
import type { TrackedAction } from "../lib/action-record";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function ScheduleEditor({
  action,
  save,
}: {
  action: TrackedAction;
  save: (id: string, patch: object) => Promise<boolean>;
}) {
  const [date, setDate] = useState(action.dueAt || "");
  const [time, setTime] = useState(action.dueTime || "");
  const [email, setEmail] = useState(action.reminderEmail || "");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const canSend = Boolean(action.dueAt && action.reminderEmail && action.updatedAt &&
    date === action.dueAt && (time || null) === (action.dueTime || null) &&
    email.trim() === action.reminderEmail);

  const sendInvite = async () => {
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/actions/" + encodeURIComponent(action.id), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updatedAt: action.updatedAt })
      });
      const body = await response.json();
      setNotice(response.ok ? (body.alreadySent ? "Invite already sent" : "Invite accepted for delivery") :
        (body.error || "Could not send invite"));
    } catch {
      setNotice("Could not send invite");
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="action-editor" open onChange={() => setNotice("")}>
      <summary>Edit schedule</summary>
      <form
        className="form-grid"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          const ok = await save(action.id, {
            dueAt: date || null,
            dueTime: (date && time) || null,
            reminderEmail: (date && email.trim()) || null,
          });
          if (ok && !date) {
            setTime("");
            setEmail("");
          }
          setNotice(ok ? "Schedule saved" : "Could not save schedule");
          setBusy(false);
        }}
      >
        <label>
          Due date
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          UK time
          <Input type="time" disabled={!date} value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
        <label>
          Reminder email (optional)
          <Input type="email" disabled={!date} value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <p className="info">
          Default time is 09:00 UK time. Save an approved email to enable scheduled invites and reminders if
          delivery is configured. To send a calendar invite now, use the separate button after saving.
        </p>
        <Button type="submit" disabled={busy}>
          Save schedule
        </Button>
        {canSend && <Button type="button" variant="outline" disabled={busy} onClick={sendInvite}>
          Send calendar invite to {action.reminderEmail}
        </Button>}
        <span role="status">{notice}</span>
      </form>
    </details>
  );
}
