import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

import {
  getDatabase,
  withStoreTransaction,
} from "./db.mjs";

const STORE = "selani-main";
const MAX_ORDERS = 50000;

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const sha = (value) =>
  createHash("sha256")
    .update(value)
    .digest("hex");

class AdminError extends Error {
  constructor(
    message,
    status = 400,
    notCommitted = false,
  ) {
    super(message);
    this.status = status;
    this.notCommitted = notCommitted;
  }
}

function response(body, status = 200) {
  return Response.json(body, {
    status,

    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function equalsHash(expected, actual) {
  return (
    /^[a-f0-9]{64}$/.test(expected || "") &&
    timingSafeEqual(
      Buffer.from(expected, "hex"),
      Buffer.from(actual, "hex"),
    )
  );
}

function calendar(value) {
  if (
    typeof value !== "string" ||
    !/^20\d{2}-\d{2}-\d{2}$/.test(value)
  ) {
    throw new AdminError(
      "Choose a valid date.",
    );
  }

  const date = new Date(
    value + "T00:00:00Z",
  );

  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new AdminError(
      "Choose a valid date.",
    );
  }

  return value;
}

function selection(input) {
  if (input?.mode === "all") {
    return { mode: "all" };
  }

  if (input?.mode !== "range") {
    throw new AdminError(
      "Invalid deletion selection.",
    );
  }

  const from = calendar(input.from);
  const to = calendar(input.to);

  if (from > to) {
    throw new AdminError(
      "From date must not be after To date.",
    );
  }

  return {
    mode: "range",
    from,
    to,

    start: new Date(
      from + "T00:00:00+05:30",
    ),

    end: new Date(
      new Date(
        to + "T00:00:00+05:30",
      ).getTime() + 86400000,
    ),
  };
}

function clientIds(input) {
  if (
    !Array.isArray(input) ||
    input.length > MAX_ORDERS ||
    input.some(
      (id) =>
        typeof id !== "string" ||
        !UUID.test(id),
    )
  ) {
    throw new AdminError(
      "Invalid local bill list.",
    );
  }

  const ids = [
    ...new Set(input),
  ].sort();

  if (ids.length !== input.length) {
    throw new AdminError(
      "Duplicate local bill IDs.",
    );
  }

  return ids;
}

function saleQuery(filter, cutoff, ids) {
  const clauses =
    filter.mode === "range"
      ? [
          {
            paidAt: {
              $gte: filter.start,
              $lt: filter.end,
            },
          },
          {
            kind: "credit",
            issuedAt: {
              $gte: new Date(filter.start).toISOString(),
              $lt: new Date(filter.end).toISOString(),
            },
          },
        ]
      : [{}];

  if (ids.length) {
    clauses.push({
      clientId: {
        $in: ids,
      },
    });
  }

  return {
    storeId: STORE,
    $or: clauses,
  };
}

async function snapshot(
  db,
  query,
  session,
) {
  const rows = await db
    .collection("sales")
    .find(
      query,
      {
        session,

        projection: {
          clientId: 1,
          fingerprint: 1,
          totalCents: 1,
          paidAt: 1,
        },
      },
    )
    .sort({
      clientId: 1,
    })
    .limit(MAX_ORDERS + 1)
    .toArray();

  if (rows.length > MAX_ORDERS) {
    throw new AdminError(
      "More than 50,000 bills selected. Delete smaller date ranges.",
    );
  }

  const hash = createHash("sha256");
  let totalCents = 0;

  for (const row of rows) {
    hash.update(
      JSON.stringify([
        row.clientId,
        row.fingerprint,
        row.totalCents,
        row.paidAt,
      ]),
    );

    totalCents += row.totalCents;
  }

  if (!Number.isSafeInteger(totalCents)) {
    throw new AdminError(
      "Invalid cloud sales total.",
    );
  }

  return {
    rows,
    digest: hash.digest("hex"),
    count: rows.length,
    totalCents,
  };
}

// Called by uploads inside the same transaction used
// for deleting sales. Deleted bills are acknowledged
// without recreating their financial records.
export async function retainLiveOrders(
  db,
  orders,
  session,
) {
  if (!orders.length) {
    return [];
  }

  const ids = orders.map(
    (order) =>
      order.financial.clientId,
  );

  const deleted = await db
    .collection("sales_deleted")
    .find(
      {
        storeId: STORE,

        clientId: {
          $in: ids,
        },
      },
      {
        session,

        projection: {
          clientId: 1,
        },
      },
    )
    .toArray();

  const blocked = new Set(
    deleted.map(
      (row) => row.clientId,
    ),
  );

  const rules = await db
    .collection("sales_deletion_rules")
    .find(
      {
        storeId: STORE,
      },
      {
        session,
      },
    )
    .toArray();

  return orders.filter((order) => {
    if (
      blocked.has(
        order.financial.clientId,
      )
    ) {
      return false;
    }

    const paidAt = new Date(
      order.financial.paidAt,
    );

    return !rules.some(
      (rule) =>
        paidAt <= rule.cutoff &&
        (
          rule.mode === "all" ||
          (
            paidAt >= rule.start &&
            paidAt < rule.end
          )
        ),
    );
  });
}

export async function handleDataManagement(
  request,
) {
  let committedPossible = false;

  try {
    if (request.method !== "POST") {
      return response(
        { error: "Use POST." },
        405,
      );
    }

    if (request.headers.has("origin")) {
      return response(
        {
          error:
            "Browser requests are not allowed.",
        },
        403,
      );
    }

    const auth =
      /^Bearer ([a-f0-9]{64})$/.exec(
        request.headers.get(
          "authorization",
        ) || "",
      );

    if (!auth) {
      return response(
        {
          error:
            "Management key required.",
        },
        401,
      );
    }

    const db = await getDatabase();

    const device = await db
      .collection("sync_admin_devices")
      .findOne({
        _id: STORE,
      });

    if (
      !equalsHash(
        device?.tokenHash,
        sha(auth[1]),
      )
    ) {
      return response(
        {
          error:
            "Management key is invalid.",
        },
        401,
      );
    }

    if (
      !/^application\/json(?:;|$)/i.test(
        request.headers.get(
          "content-type",
        ) || "",
      )
    ) {
      return response(
        { error: "Send JSON." },
        415,
      );
    }

    const raw =
      await request.text();

    if (
      Buffer.byteLength(raw) >
      2500000
    ) {
      return response(
        {
          error:
            "Request is too large.",
        },
        413,
      );
    }

    let body;

    try {
      body = JSON.parse(raw);
    } catch {
      throw new AdminError(
        "Invalid JSON.",
      );
    }

    if (body?.version !== 1) {
      throw new AdminError(
        "Invalid management request.",
      );
    }

    const ids = clientIds(
      body.clientIds,
    );

    const localDigest = sha(
      JSON.stringify(ids),
    );

    if (body.action === "prepare") {
      const filter = selection(
        body.selection,
      );

      const cutoff = new Date();
      const operationId = randomUUID();

      const proof = randomBytes(32)
        .toString("hex");

      const result =
        await withStoreTransaction(
          async (database, session) => {
            const current = await snapshot(
              database,
              saleQuery(
                filter,
                cutoff,
                ids,
              ),
              session,
            );

            await database
              .collection("data_admin_jobs")
              .insertOne(
                {
                  _id: operationId,
                  storeId: STORE,
                  proofHash: sha(proof),
                  localDigest,
                  filter,
                  cutoff,
                  cloudDigest:
                    current.digest,
                  status: "prepared",

                  expiresAt: new Date(
                    Date.now() +
                      15 * 60000,
                  ),

                  count: current.count,
                  totalCents:
                    current.totalCents,
                },
                {
                  session,
                },
              );

            return {
              count: current.count,
              totalCents:
                current.totalCents,
            };
          },
        );

      return response({
        ok: true,
        deletionVersion: 1,
        operationId,
        proof,
        cutoff: cutoff.toISOString(),
        ...result,
      });
    }

    if (
      body.action !== "execute" ||
      !UUID.test(
        body.operationId || "",
      ) ||
      !/^[a-f0-9]{64}$/.test(
        body.proof || "",
      )
    ) {
      throw new AdminError(
        "Invalid deletion request.",
      );
    }

    committedPossible = true;

    const result =
      await withStoreTransaction(
        async (database, session) => {
          const job = await database
            .collection("data_admin_jobs")
            .findOne(
              {
                _id: body.operationId,
                storeId: STORE,
              },
              {
                session,
              },
            );

          if (!job) {
            throw new AdminError(
              "Deletion preview expired. Review the selection again.",
              409,
              true,
            );
          }

          if (
            !equalsHash(
              job.proofHash,
              sha(body.proof),
            ) ||
            job.localDigest !==
              localDigest
          ) {
            throw new AdminError(
              "Deletion preview does not match this request.",
              409,
            );
          }

          // Return the original result when a response
          // was lost after an earlier successful commit.
          if (
            job.status === "completed"
          ) {
            return job.result;
          }

          if (
            job.expiresAt < new Date()
          ) {
            throw new AdminError(
              "Deletion preview expired. Review the selection again.",
              409,
              true,
            );
          }

          const query = saleQuery(
            job.filter,
            job.cutoff,
            ids,
          );

          const current = await snapshot(
            database,
            query,
            session,
          );

          if (
            current.digest !==
            job.cloudDigest
          ) {
            throw new AdminError(
              "Cloud bills changed. Review the selection again.",
              409,
              true,
            );
          }

          const allIds = [
            ...new Set([
              ...ids,
              ...current.rows.map(
                (row) => row.clientId,
              ),
            ]),
          ];

          const now = new Date();

          for (
            let offset = 0;
            offset < allIds.length;
            offset += 500
          ) {
            const operations = allIds
              .slice(
                offset,
                offset + 500,
              )
              .map((clientId) => ({
                updateOne: {
                  filter: {
                    storeId: STORE,
                    clientId,
                  },

                  update: {
                    $setOnInsert: {
                      storeId: STORE,
                      clientId,
                      operationId: job._id,
                      deletedAt: now,
                    },
                  },

                  upsert: true,
                },
              }));

            await database
              .collection("sales_deleted")
              .bulkWrite(
                operations,
                {
                  ordered: true,
                  session,
                },
              );
          }

          await database
            .collection("sales_deletion_rules")
            .updateOne(
              {
                _id: job._id,
              },
              {
                $setOnInsert: {
                  storeId: STORE,
                  mode: job.filter.mode,
                  start: job.filter.start,
                  end: job.filter.end,
                  cutoff: job.cutoff,
                  deletedAt: now,
                },
              },
              {
                upsert: true,
                session,
              },
            );

          const removed = await database
            .collection("sales")
            .deleteMany(
              query,
              {
                session,
              },
            );

          const outcome = {
            operationId: job._id,
            cloudDeleted:
              removed.deletedCount,
            completedAt:
              now.toISOString(),
          };

          await database
            .collection("data_admin_jobs")
            .updateOne(
              {
                _id: job._id,
              },
              {
                $set: {
                  status: "completed",
                  result: outcome,
                },

                $unset: {
                  expiresAt: "",
                  totalCents: "",
                  cloudDigest: "",
                  count: "",
                  filter: "",
                  cutoff: "",
                },
              },
              {
                session,
              },
            );

          return outcome;
        },
      );

    return response({
      ok: true,
      deletionVersion: 1,
      ...result,
    });
  } catch (error) {
    if (error instanceof AdminError) {
      return response(
        {
          error: error.message,
          notCommitted:
            error.notCommitted,
        },
        error.status,
      );
    }

    console.error(
      "[Selani Data Management]",
      error.name,
      error.code || "",
    );

    return response(
      {
        error:
          "Cloud deletion is unavailable. Retry this operation.",

        notCommitted:
          !committedPossible,
      },
      503,
    );
  }
}

// SELANI_CREDIT_BILLING_V1
