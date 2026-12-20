# Coaching Studio and Owner Operations (preview)

- The coaching studio is the customer experience. Users choose English or Français before a session. English is the default and is the only language in this acceptance pass. The shared speech agent was not reconfigured.
- The owner uses the same studio, signed in with a different code. The Owner Operations link opens a private seven-day view. Owner tests and customer traffic appear separately.
- Set a strong, unique random value of at least 32 characters as `OWNER_ADMIN_ACCESS_CODE` on the intended preview branch only, alongside its configured `ACCESS_COOKIE_SECRET` and MongoDB connection. Use a vetted secret-sharing process, never Git or chat. A missing, weak or overlapping owner code disables owner access. Staff or user codes never grant it. Don't enable the dev gate in a hosted environment.
- Operations counts authenticated request attempts and their outcome/latency; it does not count client seats, unique users, completed voice calls, voice minutes, email delivery or historical usage. No transcripts, prompts, titles, dates, audio or email addresses are saved by the monitoring layer. A separate preview database is recommended to isolate synthetic coaching records. Operations counters are in a separate collection and separated by deployment environment, not per tenant.
- The metrics write is best effort with a short timeout budget and is not a billing ledger. No production release or shared integrations were changed.

Run `npm run test:boundary`, `npm run test:action-hub-flow`, `npm run test:owner-operations` and `npm run build` for the English preview.
