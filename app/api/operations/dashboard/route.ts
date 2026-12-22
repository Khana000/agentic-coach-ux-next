import { NextResponse } from "next/server";
import { requireRole } from "../../../../lib/server/access";
import { durableOperationsMetricSnapshot, operationsMetricSnapshot } from "../../../../lib/server/operations-metrics";
import getMongoClient from "../../../../lib/mongodb";
import { ensureOperationalIndexes } from "../../../../lib/server/database-indexes";

export const dynamic = "force-dynamic";
const dbName=()=>process.env["MONGO_DB_NAME"]?.trim()||"coaching";
const monthKey=(d:Date)=>d.toLocaleString("en-GB",{month:"short",year:"2-digit",timeZone:"UTC"});
const durationMinutes=(s:any)=>{
 const direct=Number(s.durationMinutes??s.duration_minutes??s.coachingMinutes??s.coaching_minutes);
 if(Number.isFinite(direct)&&direct>=0)return direct;
 const seconds=Number(s.durationSeconds??s.duration_seconds);
 if(Number.isFinite(seconds)&&seconds>=0)return seconds/60;
 if(Array.isArray(s.messages)){
   const stamps=s.messages.map((m:any)=>new Date(m.createdAt??m.timestamp??m.at??0).getTime()).filter((n:number)=>Number.isFinite(n)&&n>0);
   if(stamps.length>1)return Math.max(0,(Math.max(...stamps)-Math.min(...stamps))/60000);
 }
 return 0;
};

export async function GET(request:Request){
 const access=await requireRole(request,["OPERATIONS"]); if(!access.ok)return access.response;
 const provider=operationsMetricSnapshot(); let durableTelemetry:any=null; let storageHealthy=true;
 let sessions24h:number|null=null,totalSessions:number|null=null,activeUsers:number|null=null;
 const monthly:Array<{month:string;sessions:number;hours:number}>=[]; 
 const licences={live:null as number|null,expiring30:null as number|null,expired:null as number|null,mrr:null as number|null,arr:null as number|null,currency:"GBP",source:"not-connected"};
 const cost={month:null as number|null,costPerHour:null as number|null,grossMargin:null as number|null,currency:"GBP",status:"provider-billing-data-not-connected",note:"Connect provider billing/usage feeds to calculate monthly cost, cost per coaching hour and gross margin."};
 try{
  await ensureOperationalIndexes(); durableTelemetry=await durableOperationsMetricSnapshot(); const client=await getMongoClient(); const db=client.db(dbName()); const collection=db.collection("sessions");
  const now=new Date(),since24=new Date(now.getTime()-86400000),since6=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-5,1));
  const recent=await collection.find({tenantId:access.identity.tenantId,createdAt:{$gte:since6}}).project({createdAt:1,userId:1,durationMinutes:1,duration_minutes:1,coachingMinutes:1,coaching_minutes:1,durationSeconds:1,duration_seconds:1,messages:1}).toArray();
  sessions24h=await collection.countDocuments({tenantId:access.identity.tenantId,createdAt:{$gte:since24}});
  totalSessions=await collection.countDocuments({tenantId:access.identity.tenantId});
  activeUsers=new Set(recent.filter((s:any)=>new Date(s.createdAt)>=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1))).map((s:any)=>s.userId).filter(Boolean)).size;
  for(let i=5;i>=0;i--){const d=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-i,1)); const key=monthKey(d); const rows=recent.filter((s:any)=>{const x=new Date(s.createdAt);return x.getUTCFullYear()===d.getUTCFullYear()&&x.getUTCMonth()===d.getUTCMonth();}); monthly.push({month:key,sessions:rows.length,hours:Number((rows.reduce((a:number,s:any)=>a+durationMinutes(s),0)/60).toFixed(1))});}
 }catch{storageHealthy=false;}
 const reliability={openIssues:provider.failures||0,incidentsMonth:provider.failures||0,downtimeMinutes:null as number|null,availability:null as number|null,status:provider.failures?"attention":"operational",telemetryScope:durableTelemetry?"Global durable telemetry is retained in MongoDB for 30 days. External end-to-end uptime monitoring remains separate.":"Durable telemetry unavailable."};
 return NextResponse.json({reliability,generatedAt:new Date().toISOString(),health:{application:"operational",storage:storageHealthy?"operational":"degraded",aiVoice:provider.failures?"attention":"operational"},sessions:{last24Hours:sessions24h,total:totalSessions,activeUsers,monthly},licences,provider,durableTelemetry,cost});
}
