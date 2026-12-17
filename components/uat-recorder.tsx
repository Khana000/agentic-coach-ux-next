import { transcriptDocument } from "../lib/transcript-document";
import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

type Entry = { ms: number; event: string; value: string; };
type Capture = {
  streams: MediaStream[];
  context?: AudioContext;
  recorder?: MediaRecorder;
  start: number;
  startedAt: string;
  events: Entry[];
  destination?: MediaStreamAudioDestinationNode;
  coachSource?: MediaStreamAudioSourceNode;
  coachTrack?: MediaStreamTrack;
};

function release(c: Capture) {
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
  const coachStream = useRef<MediaStream | null>(null);
  const saving = useRef(false);
  const active = useRef<Capture | null>(null);
  const [phase, setPhase] = useState("idle");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<{ capture: Pick<Capture, "startedAt" | "events">; audio: Blob; coachCaptured: boolean } | null>(
    null,
  );
  const [playbackUrl, setPlaybackUrl] = useState("");
  useEffect(() => {
    if (!result?.audio.size) { setPlaybackUrl(""); return; }
    const url = URL.createObjectURL(result.audio);
    setPlaybackUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [result]);
  const log = (event: string, value: string) => {
    const c = active.current;
    if (!c || c.recorder?.state !== "recording") return;
    const ms = Math.round(performance.now() - c.start);
    c.events.push({ ms, event, value });
  };
  const stop = () => {
    const c = active.current;
    if (!c) return;
    log("capture", "stop");
    active.current = null;
    if (c.recorder?.state === "recording") {
      saving.current = true;
      setPhase("saving");
      c.recorder.stop();
    } else {
      release(c);
      setPhase("idle");
    }
  };
  useEffect(
    () => () => {
      const c = active.current;
      active.current = null;
      if (c) release(c);
    },
    [],
  );
  const connectCoach = (capture: Capture) => {
    const stream = coachStream.current;
    const track = stream?.getAudioTracks().find((item) => item.readyState === "live");
    if (!stream || !track || !capture.context || !capture.destination || capture.coachTrack === track) return;
    capture.coachSource?.disconnect();
    capture.coachSource = capture.context.createMediaStreamSource(new MediaStream([track]));
    capture.coachSource.connect(capture.destination);
    capture.coachTrack = track;
  };
  const captureCoach = (element: Element | null) => {
    // Only subscribe to the identified SDK output, never the page or device mix.
    if (!(element instanceof HTMLAudioElement) || !(element.srcObject instanceof MediaStream)) return;
    coachStream.current = element.srcObject;
    if (active.current) connectCoach(active.current);
  };
  const detachCoach = () => {
    coachStream.current = null;
    const c = active.current;
    if (c) {
      c.coachSource?.disconnect();
      c.coachSource = undefined;
    }
  };
  const start = async () => {
    if (active.current || saving.current) return;
    const c: Capture = { streams: [], events: [], start: 0, startedAt: "" };
    active.current = c;
    setError("");
    setPhase("starting");
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext !== "function" ||
          typeof MediaRecorder !== "function") {
        throw new Error("unsupported");
      }
      const context = (c.context = new AudioContext());
      const resume = context.resume();
      // Attach a rejection handler immediately; permissions can take time.
      void resume.catch(() => {});
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
      c.streams.push(mic);
      if (active.current !== c) return release(c);
      const micTrack = mic.getAudioTracks()[0];
      if (!micTrack) throw new Error("missing microphone");
      micTrack.onended = () => {
        if (active.current === c) stop();
      };
      await resume;
      if (active.current !== c) return release(c);
      const mixed = (c.destination = context.createMediaStreamDestination());
      c.streams.push(mixed.stream);
      context.createMediaStreamSource(mic).connect(mixed);
      connectCoach(c);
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
        saving.current = false;
        const audio = new Blob(parts, { type: recorder.mimeType || parts[0]?.type });
        if (!audio.size) setError("No audio was captured. Check microphone permissions and try again.");
        else if (!c.coachTrack)
          setError("The coach audio stream wasn’t available. This file may contain microphone audio only. The transcript is still available.");
        setResult({ capture: { startedAt: c.startedAt, events: c.events }, audio, coachCaptured: Boolean(c.coachTrack) });
        setPhase("idle");
      };
      c.start = performance.now();
      c.startedAt = new Date().toISOString();
      recorder.start(1000);
      log("capture", "start");
      setPhase("recording");
    } catch (reason) {
      release(c);
      if (active.current !== c) return;
      active.current = null;
      setError(reason instanceof Error && reason.message === "unsupported"
        ? "Audio recording isn't available in this browser or on this page."
        : "Recording didn't start. Allow this site to use your microphone, then try again.");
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
            Record only with consent. This records your microphone and the coach, not your screen. The recording stays in this
            tab. Coaching sessions still save as usual. Download before leaving.
          </p>
          {phase === "idle" && !result && (
            <Button type="button" onClick={start}>
              Record session audio
            </Button>
          )}
          {phase === "starting" && <p>Waiting for microphone…</p>}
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
              {playbackUrl && <audio controls src={playbackUrl} aria-label="Play UAT recording"
                onError={() => setError("This browser could not play the recording. Download the original audio and transcript; the file may need a player that supports WebM/Opus.")} />}
              <Button type="button" onClick={() => download(
                new Blob([transcriptDocument(result.capture.events
                  .filter(item => ["user", "assistant", "note"].includes(item.event))
                  .map(item => `[${new Date(item.ms).toISOString().slice(11, 19)}] ${item.event === "user" ? "You" : item.event === "assistant" ? "Coach" : "Note"}: ${item.value}`)) as BlobPart],
                  { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), name + ".docx")}>Download Word transcript</Button>
              <Button
                type="button"
                disabled={!result.audio.size}
                onClick={() =>
                  download(result.audio, name + (result.audio.type.includes("mp4") ? ".m4a" : result.audio.type.includes("ogg") ? ".ogg" : result.audio.type.includes("wav") ? ".wav" : ".webm"))
                }
              >
                {result.coachCaptured ? "Download audio" : "Download microphone audio only"}
              </Button>
              <Button
                type="button"
                onClick={() =>
                  download(
                    new Blob(
                      [result.capture.events
                        .filter((item) => item.event === "user" || item.event === "assistant" || item.event === "note")
                        .map((item) => `[${new Date(item.ms).toISOString().slice(11, 19)}] ${item.event === "user" ? "You" : item.event === "assistant" ? "Coach" : "Note"}: ${item.value}`)
                        .join("\n\n")],
                      { type: "text/plain;charset=utf-8" },
                    ),
                    name + ".txt",
                  )
                }
              >
                Download text transcript (.txt)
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
  return { log, stop, panel, captureCoach, detachCoach };
}
