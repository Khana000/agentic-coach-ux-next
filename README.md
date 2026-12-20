# Agentic Coach UAT

## Session test

Use the UAT preview with headphones. With consent, expand **UAT recording** before starting the conversation, choose **Record session audio** and allow microphone access. No screen or tab sharing is required. End coaching or stop recording, then download the audio and text transcript before navigating away or refreshing. Check playback for both voices. The recorder uses the coach’s audio stream, whether the session uses WebRTC or WebSocket. If the coach stream cannot be found, the app warns that only microphone audio was captured. Treat both files as sensitive. They are held in browser memory. Normal coaching and session storage are independent.

## Action Hub

1. Ask for a plan and end without accepting. Check that the proposal is absent from **Your actions**.
2. Start another session. Agree to the discussed plan in the conversation, or press **Move to Action Hub**. The actions appear under **Your actions** with a date, UK time and reminder email, and you can send a calendar invite from there. Ending the session without agreeing leaves **Your actions** unchanged; the move button stays available. Direct spoken commitments use English phrase matching, so review the saved list after complex conversations.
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
