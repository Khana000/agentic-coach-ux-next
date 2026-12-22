"use client";

import { useState, type FormEvent } from "react";
import { Button } from "./ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

type AccessGateProps = { configured: boolean; onUnlocked: () => void; onBack: () => void; };

export function AccessGate({ configured, onUnlocked, onBack }: AccessGateProps) {
  const [mode,setMode]=useState<"tester"|"admin">("tester");
  const [code,setCode]=useState(""); const [username,setUsername]=useState(""); const [password,setPassword]=useState("");
  const [error,setError]=useState(""); const [busy,setBusy]=useState(false); const [adminReady,setAdminReady]=useState(false);

  const submitTester=async(event:FormEvent)=>{event.preventDefault();if(!code.trim()){setError("Enter your access code.");return;}setBusy(true);setError("");try{const response=await fetch("/api/access",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code:code.trim()})});const data=await response.json().catch(()=>({})) as {error?:string};if(!response.ok){setError(data.error??"We couldn't check that code. Please try again.");return;}setCode("");onUnlocked();}catch{setError("We couldn't reach the server. Check your connection and try again.");}finally{setBusy(false);}};
  const submitAdmin=async(event:FormEvent)=>{event.preventDefault();if(!username.trim()||!password){setError("Enter your username and password.");return;}setBusy(true);setError("");try{const response=await fetch("/api/access/owner",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:username.trim(),password})});const data=await response.json().catch(()=>({})) as {error?:string};if(!response.ok){setError(data.error??"We couldn't sign you in. Please try again.");return;}setPassword("");setAdminReady(true);}catch{setError("We couldn't reach the server. Check your connection and try again.");}finally{setBusy(false);}};

  if(adminReady) return <section className="welcome-grid"><Card><CardHeader><CardTitle>Where would you like to go?</CardTitle><CardDescription>Private admin access. Choose the experience you want to test.</CardDescription></CardHeader><CardContent><div className="form-grid"><Button type="button" onClick={onUnlocked}>UAT Application</Button><Button type="button" variant="outline" onClick={()=>window.location.assign("/operations")}>Operations Centre</Button><Button type="button" variant="ghost" onClick={()=>setAdminReady(false)}>Back</Button></div></CardContent></Card></section>;

  return <section className="welcome-grid"><Card><CardHeader><CardTitle>{mode==="admin"?"Private admin access":"Enter your access code"}</CardTitle><CardDescription>{mode==="admin"?"Sign in to choose the UAT application or Operations Centre.":"Agentic Coach is in private beta. Use the access code you were given to continue."}</CardDescription></CardHeader><CardContent>
    {mode==="tester" ? (configured?<form className="form-grid" onSubmit={submitTester} noValidate><div className="field"><Label htmlFor="access-code">Access code</Label><Input id="access-code" type="password" autoComplete="one-time-code" value={code} onChange={e=>setCode(e.target.value)} aria-invalid={Boolean(error)}/></div>{error?<p className="error" role="alert">{error}</p>:null}<div className="inline-actions"><Button type="submit" disabled={busy}>{busy?"Checking...":"Continue"}</Button><Button type="button" variant="outline" onClick={onBack}>Back</Button></div><Button type="button" variant="ghost" onClick={()=>{setMode("admin");setError("");}}>Admin / Operations Centre</Button></form>:<p className="error">Coaching access isn&apos;t set up yet. Please contact the Agentic Coach team.</p>)
    : <form className="form-grid" onSubmit={submitAdmin} noValidate><div className="field"><Label htmlFor="admin-username">Username</Label><Input id="admin-username" autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} /></div><div className="field"><Label htmlFor="admin-password">Password</Label><Input id="admin-password" type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} /></div>{error?<p className="error" role="alert">{error}</p>:null}<div className="inline-actions"><Button type="submit" disabled={busy}>{busy?"Signing in...":"Sign in"}</Button><Button type="button" variant="outline" onClick={()=>{setMode("tester");setError("");}}>Back</Button></div></form>}
  </CardContent></Card></section>;
}
