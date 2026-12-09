import { MongoClient, ServerApiVersion } from "mongodb";

type GlobalWithMongo = typeof globalThis & {
  _mongoClient?: MongoClient;
  _mongoClientPromise?: Promise<MongoClient>;
};

const globalForMongo = globalThis as GlobalWithMongo;

const options = {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
  connectTimeoutMS: 10000,
  serverSelectionTimeoutMS: 10000,
};

// Bracket access so Next.js does not inline the connection string into the server bundle.
const readMongoUri = () => process.env["MONGO_DB_CONNECTION_STRING"] ?? "";

const resolveMongoUri = () =>
  readMongoUri()
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/\\n/g, "")
    .trim();

type MongoTestOverride = { client?: MongoClient; failure?: Error };

let testOverride: MongoTestOverride | null = null;

/** Test-only. Pass a fake client, or an error to force the storage-failure path. */
export const __setMongoClientForTests = (client: MongoClient | null, failure?: Error | null) => {
  if (failure) {
    testOverride = { failure };
  } else if (client) {
    testOverride = { client };
  } else {
    testOverride = null;
  }
  globalForMongo._mongoClient = undefined;
  globalForMongo._mongoClientPromise = undefined;
};

const createClientPromise = () => {
  const uri = resolveMongoUri();
  if (!uri) {
    throw new Error("Missing MONGO_DB_CONNECTION_STRING in environment.");
  }
  const client = new MongoClient(uri, options);
  return client.connect().then((connectedClient) => {
    globalForMongo._mongoClient = connectedClient;
    return connectedClient;
  });
};

const getMongoClient = async () => {
  if (testOverride?.failure) {
    throw testOverride.failure;
  }
  if (testOverride?.client) {
    return testOverride.client;
  }

  if (globalForMongo._mongoClient) {
    return globalForMongo._mongoClient;
  }

  if (!globalForMongo._mongoClientPromise) {
    globalForMongo._mongoClientPromise = createClientPromise().catch((error) => {
      globalForMongo._mongoClientPromise = undefined;
      throw error;
    });
  }

  return globalForMongo._mongoClientPromise;
};

export default getMongoClient;
