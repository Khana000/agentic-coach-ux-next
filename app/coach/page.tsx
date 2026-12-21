"use client";
import { useEffect } from "react";
export default function CoachEntry() {
  useEffect(() => { window.location.replace("/"); }, []);
  return <main className="min-h-screen grid place-items-center p-8"><p>Opening your coaching workspace…</p></main>;
}
