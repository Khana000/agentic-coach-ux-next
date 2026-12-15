import { deliverReminders } from "../lib/server/reminder-job.ts";
import getMongoClient from "../lib/mongodb.ts";

try {
  const result = await deliverReminders();
  console.log(result);
  if (result.failed) process.exitCode = 1;
} catch {
  console.error("Reminder job failed. Check database, sender, recipient list and provider configuration.");
  process.exitCode = 1;
} finally {
  await getMongoClient()
    .then((client) => client.close())
    .catch(() => {});
}
