import fs from "node:fs";
import path from "node:path";

import {
  promisify,
} from "node:util";

import {
  createHash,
  randomBytes,
  scrypt,
} from "node:crypto";

import {
  getDatabase,
} from "../server/db.mjs";

const derive = promisify(scrypt);

class SetupError extends Error {}

function secret(label) {
  if (
    !process.stdin.isTTY ||
    !process.stdin.setRawMode
  ) {
    throw new SetupError(
      "Run this command directly in a PowerShell terminal.",
    );
  }

  return new Promise(
    (resolve, reject) => {
      let value = "";

      process.stdout.write(label);

      process.stdin.setEncoding("utf8");
      process.stdin.setRawMode(true);
      process.stdin.resume();

      const finish = (error) => {
        process.stdin.removeListener(
          "data",
          onData,
        );

        process.stdin.setRawMode(false);
        process.stdin.pause();

        process.stdout.write("\n");

        if (error) {
          reject(error);
        } else {
          resolve(value);
        }
      };

      const onData = (chunk) => {
        if (chunk.includes("\x1b")) {
          return;
        }

        for (const char of chunk) {
          if (char === "\x03") {
            return finish(
              new SetupError(
                "Setup cancelled.",
              ),
            );
          }

          if (
            char === "\r" ||
            char === "\n"
          ) {
            return finish();
          }

          if (
            char === "\x7f" ||
            char === "\b"
          ) {
            if (value) {
              value = [...value]
                .slice(0, -1)
                .join("");

              process.stdout.write(
                "\b \b",
              );
            }
          } else if (
            char >= " " &&
            value.length < 256
          ) {
            value += char;
            process.stdout.write("*");
          }
        }
      };

      process.stdin.on(
        "data",
        onData,
      );
    },
  );
}

async function main() {
  if (
    process.platform !== "win32" ||
    !process.env.APPDATA
  ) {
    throw new SetupError(
      "Run this on the Windows POS development PC.",
    );
  }

  const db = await getDatabase();

  const previous = await db
    .collection("sync_admin_devices")
    .findOne({
      _id: "selani-main",
    });

  if (
    previous &&
    !process.argv.includes("--rotate")
  ) {
    throw new SetupError(
      "A management key already exists. Keep the existing data-admin.json, or use --rotate intentionally; older management keys will stop working.",
    );
  }

  const password = await secret(
    "Management password (10+ characters): ",
  );

  if (password.length < 10) {
    throw new SetupError(
      "Use at least 10 characters.",
    );
  }

  const confirmed = await secret(
    "Confirm password: ",
  );

  if (confirmed !== password) {
    throw new SetupError(
      "Passwords do not match.",
    );
  }

  const salt = randomBytes(16)
    .toString("hex");

  const passwordHash = (
    await derive(
      password,
      Buffer.from(salt, "hex"),
      64,
      {
        N: 65536,
        r: 8,
        p: 1,
        maxmem: 128 * 1024 * 1024,
      },
    )
  ).toString("hex");

  const token = randomBytes(32)
    .toString("hex");

  const folder = path.join(
    process.env.APPDATA,
    "selani-pos",
  );

  fs.mkdirSync(
    folder,
    {
      recursive: true,
    },
  );

  const filename = path.join(
    folder,
    "data-admin.json",
  );

  const temporary =
    filename + ".tmp";

  const config = {
    version: 1,

    endpoint:
      "https://selani-owner-portal.vercel.app/api/data-admin",

    token,
    salt,
    passwordHash,
  };

  fs.writeFileSync(
    temporary,
    JSON.stringify(
      config,
      null,
      2,
    ),
  );

  const descriptor =
    fs.openSync(temporary, "r+");

  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }

  const tokenHash = createHash("sha256")
    .update(token)
    .digest("hex");

  if (previous) {
    const result = await db
      .collection("sync_admin_devices")
      .updateOne(
        {
          _id: "selani-main",
          tokenHash: previous.tokenHash,
        },
        {
          $set: {
            tokenHash,
            updatedAt: new Date(),
          },
        },
      );

    if (result.matchedCount !== 1) {
      throw new SetupError(
        "Management configuration changed during setup. Run setup again.",
      );
    }
  } else {
    await db
      .collection("sync_admin_devices")
      .insertOne({
        _id: "selani-main",
        tokenHash,
        updatedAt: new Date(),
      });
  }

  fs.renameSync(
    temporary,
    filename,
  );

  console.log(
    "[OK] Management password and separate cloud management key configured.",
  );

  console.log(
    "[OK] Configuration:",
    filename,
  );

  console.log(
    "[OK] Keep this file private. No password or key was printed.",
  );
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((error) => {
    console.error(
      "[ERROR]",
      error instanceof SetupError
        ? error.message
        : "Setup failed. Check Atlas connectivity and the local configuration folder.",
    );

    process.exit(1);
  });