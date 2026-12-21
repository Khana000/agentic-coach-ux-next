"use client";
import { useEffect, useState } from "react";
export default function AdminPage() {
  const [state,setState]=useState("Checking admin access…");
  useEffect(()=>{fetch("/api/admin/status",{cache:"no-store"}).then(async r=>{if(r.status===401){window.location.replace("/");return;} if(!r.ok){setState("Access denied. This area is for administrators only.");return;} setState("Admin workspace");}).catch(()=>setState("Admin workspace is temporarily unavailable."));},[]);
  return <main className="min-h-screen p-10 max-w-5xl mx-auto"><h1 className="text-3xl font-semibold">Administration</h1><p className="mt-3">{state}</p><section className="mt-8 grid gap-4 md:grid-cols-2"><article className="rounded-xl border p-5"><h2 className="font-semibold">People & organisations</h2><p className="mt-2 text-sm">Manage users, organisations and tester access.</p></article><article className="rounded-xl border p-5"><h2 className="font-semibold">Entitlements & coaching configuration</h2><p className="mt-2 text-sm">Manage session entitlements and coaching configuration.</p></article></section></main>;
}
