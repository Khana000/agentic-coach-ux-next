import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

type Entry = { ms: number; event: string; value: string; sinceUserTranscriptMs?: number };
type Capture = {
  streams: MediaStream[];
  context?: AudioContext;
  recorder?: MediaRecorder;
  start: number;
  startedAt: string;
  events: Entry[];
  lastUser?: number;
  monitor?: number;
};

function release(c: Capture) {
  window.clearInterval(c.monitor);
  for (const stream of c.streams) stream.getTracks().forEach((track) => track.stop());
  if (c.context && c.context.state !== "closed") void c.context.close();
}

function download(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function useUatRecorder() {
  const active = useRef<Capture | null>(null);
  const [phase, setPhase] = useState("idle");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<{ capture: Pick<Capture, "startedAt" | "events">; audio: Blob } | null>(
    null,
  );
  const log = (event: string, value: string) => {
    const c = active.current;
    if (!c || c.recorder?.state !== "recording") return;
    const ms = Math.round(performance.now() - c.start);
    if (event === "user") c.lastUser = ms;
    const response = event === "assistant" || (event === "mode" && value === "speaking");
    c.events.push({
      ms,
      event,
      value,
      ...(response && c.lastUser !== undefined ? { sinceUserTranscriptMs: ms - c.lastUser } : {}),
    });
  };
  const stop = () => {
    const c = active.current;
    if (!c) return;
    log("capture", "stop");
    active.current = null;
    if (c.recorder?.state === "recording") {
      setPhase("saving");
      c.recorder.stop();
    } else setPhase("idle");
    release(c);
  };
  useEffect(
    () => () => {
      const c = active.current;
      active.current = null;
      if (c) release(c);
    },
    [],
  );
  const start = async () => {
    if (active.current) return;
    const c: Capture = { streams: [], events: [], start: 0, startedAt: "" };
    active.current = c;
    setError("");
    setPhase("starting");
    try {
      const context = (c.context = new AudioContext());
      const tab = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
        preferCurrentTab: true,
      } as DisplayMediaStreamOptions);
      c.streams.push(tab);
      if (active.current !== c) return release(c);
      if (!tab.getAudioTracks().length || tab.getVideoTracks()[0]?.getSettings().displaySurface !== "browser")
        throw new Error("tab");
      tab.getTracks().forEach(
        (track) =>
          (track.onended = () => {
            if (active.current === c) stop();
          }),
      );
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
      c.streams.push(mic);
      if (active.current !== c) return release(c);
      mic.getAudioTracks()[0].onended = () => {
        if (active.current === c) stop();
      };
      await context.resume();
      if (active.current !== c) return release(c);
      const mixed = context.createMediaStreamDestination();
      c.streams.push(mixed.stream);
      const meters = [mic, tab].map((stream, index) => {
        const source = context.createMediaStreamSource(stream);
        source.connect(mixed);
        const meter = context.createAnalyser();
        source.connect(meter);
        const samples = new Float32Array(meter.fftSize);
        let loud = false;
        let lastSound = -Infinity;
        return () => {
          meter.getFloatTimeDomainData(samples);
          const power = samples.reduce((sum, x) => sum + x * x, 0) / samples.length;
          const now = performance.now();
          if (power > 0.0001) lastSound = now;
          const next = now - lastSound < 200;
          if (next !== loud) log(index ? "tabAudio" : "micAudio", next ? "start" : "quiet");
          loud = next;
        };
      });
      c.monitor = window.setInterval(() => meters.forEach((read) => read()), 50);
      const recorder = (c.recorder = new MediaRecorder(mixed.stream));
      const parts: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size) parts.push(e.data);
      };
      recorder.onerror = () => {
        setError("Recording interrupted. Check the audio before using it.");
        stop();
      };
      recorder.onstop = () => {
        release(c);
        if (active.current === c) active.current = null;
        const audio = new Blob(parts, { type: recorder.mimeType });
        if (!audio.size) setError("No audio captured. Try again with tab audio enabled.");
        setResult({ capture: { startedAt: c.startedAt, events: c.events }, audio });
        setPhase("idle");
      };
      c.start = performance.now();
      c.startedAt = new Date().toISOString();
      recorder.start(1000);
      log("capture", "start");
      setPhase("recording");
    } catch {
      release(c);
      if (active.current !== c) return;
      active.current = null;
      setError(
        "Recording didn't start. Use desktop Chrome or Edge, share this tab with audio and allow microphone access.",
      );
      setPhase("idle");
    }
  };
  useEffect(() => {
    const close = () => stop();
    window.addEventListener("pagehide", close);
    return () => window.removeEventListener("pagehide", close);
  }, []);
  const name = "uat-" + result?.capture.startedAt.replace(/:/g, "-");
  const panel =
    process.env.NEXT_PUBLIC_UAT_RECORDING === "true" || process.env.NODE_ENV === "development" ? (
      <details className="uat-panel">
        <summary>{phase === "recording" ? "● Recording UAT audio" : "UAT recording"}</summary>
        <div className="form-grid">
          <p>
            Record only with consent. Share this tab with audio and use headphones. The recording stays in this
            tab. Coaching sessions still save as usual. Download before leaving.
          </p>
          {phase === "idle" && !result && (
            <Button type="button" onClick={start}>
              Record tab and microphone
            </Button>
          )}
          {phase === "starting" && <p>Waiting for tab and microphone…</p>}
          {phase === "recording" && (
            <>
              <Textarea
                aria-label="UAT note"
                placeholder="What happened?"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <Button
                type="button"
                disabled={!note.trim()}
                onClick={() => {
                  log("note", note.trim());
                  setNote("");
                }}
              >
                Add timestamped note
              </Button>
              <Button type="button" variant="destructive" onClick={stop}>
                Stop recording
              </Button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          {result && (
            <>
              <Button
                type="button"
                disabled={!result.audio.size}
                onClick={() =>
                  download(result.audio, name + (result.audio.type.includes("mp4") ? ".m4a" : ".webm"))
                }
              >
                Download audio
              </Button>
              <Button
                type="button"
                onClick={() =>
                  download(
                    new Blob(
                      [
                        JSON.stringify(
                          { startedAt: result.capture.startedAt, events: result.capture.events },
                          null,
                          2,
                        ),
                      ],
                      { type: "application/json" },
                    ),
                    name + ".json",
                  )
                }
              >
                Download transcript and JSON
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setResult(null);
                  setNote("");
                }}
              >
                Discard recording
              </Button>
            </>
          )}
        </div>
      </details>
    ) : null;
  return { log, stop, panel };
}
