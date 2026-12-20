import { cookies } from "next/headers";
import Link from "next/link";
import { ACCESS_COOKIE_NAME, hasOwnerAccess, verifyAccessToken } from "../../lib/server/access";
import { weeklyOperations } from "../../lib/server/operations";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const names = {
  text: "Text coaching requests",
  voice: "Voice connection credentials",
  sessions: "Session and action-save requests",
  calendar: "Calendar invite requests",
};

export default async function OperationsPage() {
  const access = verifyAccessToken(cookies().get(ACCESS_COOKIE_NAME)?.value);
  if (!hasOwnerAccess(access)) {
    return (
      <main className="shell">
        <h1>Owner access required</h1>
        <p>Sign in to the coaching studio using your dedicated owner code.</p>
        <Link href="/">Back to coaching studio</Link>
      </main>
    );
  }

  let data: Awaited<ReturnType<typeof weeklyOperations>> | null = null;
  try { data = await weeklyOperations(); } catch { /* Show collection failure without credentials. */ }
  return (
    <main className="shell">
      <div className="studio-heading">
        <div>
          <span className="future-eyebrow">PRIVATE OWNER VIEW</span>
          <h1>Coaching operations</h1>
        </div>
        <Link className="future-text-link" href="/">Back to coaching studio</Link>
      </div>
      <p>Request volumes, outcomes and response times. Owner test activity is counted separately.</p>
      <p>No transcripts, recordings, action titles or recipient details are displayed or collected here.</p>
      {data ? (
        <div>
          <p>Seven days (UTC): {data.from} to {data.to}. Counters start after monitoring is enabled.</p>
          {data.rows.map(({ audience, metrics }) => (
            <section key={audience} style={{ marginBlock: "2rem" }}>
              <h2>{audience === "owner" ? "Owner testing" : "Customer usage"}</h2>
              <div style={{ overflowX: "auto" }} tabIndex={0} role="region" aria-label={audience + " request statistics"}>
                <table style={{ width: "100%", minWidth: "42rem", textAlign: "left", borderCollapse: "separate", borderSpacing: "0.6rem" }}>
                  <thead><tr><th scope="col">Operation</th><th scope="col">Requests</th><th scope="col">OK</th><th scope="col">4xx</th><th scope="col">5xx</th><th scope="col">Average</th><th scope="col">≥2 sec</th></tr></thead>
                  <tbody>
                    {metrics.map((row) => (
                      <tr key={row.operation}><th scope="row">{names[row.operation]}</th><td>{row.requests}</td><td>{row.succeeded}</td><td>{row.declined}</td><td>{row.failed}</td><td>{row.averageMs === null ? "—" : row.averageMs + " ms"}</td><td>{row.slow}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
          <p>Voice counts are connection credential requests, not completed calls or minutes. Invite responses are not proof of inbox delivery. Retries can count as requests. Refresh for current totals.</p>
        </div>
      ) : <p role="status">Usage data is unavailable. Check the preview's database configuration and retry.</p>}
    </main>
  );
}
