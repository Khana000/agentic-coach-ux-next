import { register } from "node:module";

// Lets `node --test` import the app's extensionless TypeScript and `next/server`.
register("./ts-resolver.mjs", import.meta.url);
