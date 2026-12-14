// Log session-storage failures without ever writing a connection string.

export const redactStorageError = (error: unknown) => {
  const name = error instanceof Error ? error.name : "Error";
  const message = error instanceof Error ? error.message : "Unknown storage error";
  let text = `${name}: ${message}`;
  const secret = (process.env["MONGO_DB_CONNECTION_STRING"] ?? "").trim();
  if (secret.length >= 8) {
    text = text.split(secret).join("mongodb://[redacted]");
  }
  text = text
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, "mongodb://[redacted]")
    .replace(/\/\/[^:\s/]+:[^@\s/]+@/g, "//[redacted]@");
  return text.slice(0, 400);
};

export const logSessionStorageError = (
  operation: "list" | "save" | "load" | "update" | "delete",
  error: unknown
) => {
  console.error(`[sessions] ${operation} failed: ${redactStorageError(error)}`);
};

export const logActionStorageError = (
  operation: "list" | "save" | "update",
  error: unknown
) => {
  console.error(`[actions] ${operation} failed: ${redactStorageError(error)}`);
};
