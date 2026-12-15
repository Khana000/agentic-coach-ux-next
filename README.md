# Agentic Coach UAT

## Session test

Use the preview in desktop Chrome or Edge with headphones. With consent, expand **UAT recording** before starting the conversation. Choose **Record tab and microphone**, select the coaching tab, enable tab audio and allow microphone access. Browser screen capture requires a tab video track, but the recorder receives audio tracks only. Use **Add timestamped note** while testing. Stop recording or end coaching and download both files before navigating away or refreshing. Treat both as sensitive. The recording is held in browser memory. Normal coaching and session storage continue independently.

The JSON includes a UTC start time, elapsed milliseconds, transcript events, connection and agent mode changes, notes, and approximate microphone and tab sound transitions. The meters sample every 50 ms and mark quiet after about 200 ms. Noise, tab throttling and other audio can affect them. A transcript-to-reply interval includes client and service delays. It cannot identify the internal speech, model or synthesis stage on its own.

The recorder is available in development and Vercel preview builds. For a local production build set NEXT_PUBLIC_UAT_RECORDING=true at build time.

## Action Hub

1. Ask for a plan and end without accepting. Check that the proposal is absent from **Your actions**.
2. Start another session. Confirm a plan explicitly with **Confirm plan** or an immediate affirmative reply. End coaching and check **Action Hub → Your actions**. Direct spoken commitments use English phrase matching, so review the saved list after complex conversations.
3. Choose **Edit schedule** and save a date, optional UK time (default 09:00), and optional reminder email. Reload and check persistence. A due reminder is shown while the hub is open. Mark done to stop reminders. Clearing the email stops future sends but does not cancel a calendar event already delivered.

Actions use the existing signed access session identity. A new access cookie creates a different scope. Session history is a snapshot. Use the saved action editor for later schedule changes.

## Scheduled delivery

The scheduler is opt-in. Use an isolated UAT database matching the preview. Configure GitHub Actions secrets UAT_MONGO_DB_CONNECTION_STRING, RESEND_API_KEY, CALENDAR_FROM_EMAIL (verified sender), UAT_DELIVERY_ALLOWED_RECIPIENTS (comma-separated approved test addresses). Set repository variable UAT_MONGO_DB_NAME to match the preview database (default coaching). Set DELIVERY_ALLOWED_RECIPIENTS to the same addresses in the preview. Manual email also requires RESEND_API_KEY and CALENDAR_FROM_EMAIL in Vercel.

GitHub loads scheduled workflows from the default branch only. Keep UAT_REMINDERS_ENABLED unset until the workflow and job code are installed there and test recipients approved. Setting that repository variable to true enables the 15-minute schedule. Alternatively run the command below from this branch with an external scheduler, using the environment mapping in .github/workflows/uat-reminders.yml. Use one scheduler only.

    node --import ./tests/register-ts.mjs scripts/reminders.mjs

A future open action with an approved reminder email gets a timed invitation at the next run with a 15-minute calendar alarm. Allow time for scheduling and delivery. For already due actions the job sends one reminder per UK calendar day instead. Delivery is subject to scheduler delays, provider acceptance and calendar client settings.

## Verification

Use Node 24. Run npm ci, npm run test:boundary, npx tsc --noEmit and npm run build. For real storage coverage start a disposable MongoDB on 127.0.0.1 port 27119 and run the following. It creates and removes a unique test database and substitutes a fake email provider.

    node --import ./tests/register-ts.mjs tests/uat-mongo.mjs
