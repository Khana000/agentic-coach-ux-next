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
  return (
    <details className="action-editor" onChange={() => setNotice("")}>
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
          Default time is 09:00. Add an email to request an invite and daily reminders until done. Requires
          delivery setup. Clear the email to stop.
        </p>
        <Button type="submit" disabled={busy}>
          Save schedule
        </Button>
        <span role="status">{notice}</span>
      </form>
    </details>
  );
}
