import {
  MongoClient,
} from "mongodb";

let connectionPromise;

function getConnection() {
  if (!connectionPromise) {
    connectionPromise = connect()
      .catch((error) => {
        connectionPromise = undefined;
        throw error;
      });
  }

  return connectionPromise;
}

export async function getDatabase() {
  return (await getConnection()).db;
}

// Upload and deletion use the same store lock inside
// a MongoDB transaction to prevent upload/delete races.
export async function withStoreTransaction(action) {
  const {
    client,
    db,
  } = await getConnection();

  return client.withSession(
    (session) =>
      session.withTransaction(
        async () => {
          await db
            .collection("sync_state")
            .updateOne(
              {
                _id: "selani-main",
              },
              {
                $inc: {
                  mutationVersion: 1,
                },
              },
              {
                upsert: true,
                session,
              },
            );

          return action(
            db,
            session,
          );
        },
        {
          readConcern: {
            level: "snapshot",
          },

          writeConcern: {
            w: "majority",
          },

          readPreference: "primary",
          maxCommitTimeMS: 10000,
        },
      ),
  );
}

async function connect() {
  const template =
    process.env.MONGODB_URI_TEMPLATE?.trim();

  const password =
    process.env.MONGODB_PASSWORD;

  if (
    !template?.startsWith("mongodb+srv://") ||
    !password ||
    (template.match(/<(?:db_)?password>/g) || []).length !== 1 ||
    process.env.MONGODB_DB !== "selani_pos"
  ) {
    throw new Error(
      "Database configuration is incomplete.",
    );
  }

  const uri = template.replace(
    /<(?:db_)?password>/,
    () => encodeURIComponent(password),
  );

  const client = new MongoClient(
    uri,
    {
      authSource: "admin",
      appName: "SelaniOwnerPortal",
      maxPoolSize: 3,
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000,
      socketTimeoutMS: 15000,
    },
  );

  try {
    await client.connect();

    const db = client.db(
      "selani_pos",
    );

    await Promise.all([
      db.collection("sales").createIndex({ storeId: 1, kind: 1, issuedAt: -1 }),
      db.collection("sales").createIndex({ storeId: 1, kind: 1, balanceCents: 1 }),

      db.collection("sessions")
        .createIndex(
          { expiresAt: 1 },
          { expireAfterSeconds: 0 },
        ),

      db.collection("login_limits")
        .createIndex(
          { expiresAt: 1 },
          { expireAfterSeconds: 0 },
        ),

      db.collection("sales")
        .createIndex(
          {
            storeId: 1,
            clientId: 1,
          },
          { unique: true },
        ),

      db.collection("sales")
        .createIndex({
          storeId: 1,
          paidAt: -1,
          clientId: 1,
        }),

      db.collection("sales_deleted")
        .createIndex(
          {
            storeId: 1,
            clientId: 1,
          },
          { unique: true },
        ),

      db.collection("sales_deletion_rules")
        .createIndex({
          storeId: 1,
        }),

      db.collection("data_admin_jobs")
        .createIndex(
          { expiresAt: 1 },
          { expireAfterSeconds: 0 },
        ),
    ]);

    return {
      db,
      client,
    };
  } catch (error) {
    await client.close();
    throw error;
  }
}

// SELANI_CREDIT_BILLING_V1
