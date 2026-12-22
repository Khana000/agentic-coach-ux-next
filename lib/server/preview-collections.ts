const safePrefix = /^uat_[a-z0-9_]{6,40}$/;

export function getReminderPreviewPrefix(): string | null {
  const value = process.env.SCHEDULED_REMINDERS_COLLECTION_PREFIX?.trim();
  return process.env.VERCEL_ENV !== "production" && value && safePrefix.test(value) ? value : null;
}

export function coachingCollection(name: string) {
  const prefix = getReminderPreviewPrefix();
  return prefix ? `${prefix}_${name}` : name;
}
