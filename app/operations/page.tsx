"use client";
import { useEffect, useState } from "react";
export default function OperationsPage() {
  const [state,setState]=useState("Checking operations access…");
  useEffect(()=>{fetch("/api/operations/status",{cache:"no-store"}).then(async r=>{if(r.status===401){window.location.replace("/");return;} if(!r.ok){setState("Access denied. This area is for operations users only.");return;} setState("Operations workspace");}).catch(()=>setState("Operations workspace is temporarily unavailable."));},[]);
  return <main className="min-h-screen p-10 max-w-5xl mx-auto"><h1 className="text-3xl font-semibold">Operations</h1><p className="mt-3">{state}</p><section className="mt-8 grid gap-4 md:grid-cols-2"><article className="rounded-xl border p-5"><h2 className="font-semibold">Service health</h2><p className="mt-2 text-sm">Monitor sessions, failures and platform health.</p></article><article className="rounded-xl border p-5"><h2 className="font-semibold">AI & voice operations</h2><p className="mt-2 text-sm">Monitor provider usage, latency and service performance.</p></article></section></main>;
}
