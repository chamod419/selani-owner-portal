const fs = require("node:fs");
const path = require("node:path");

const root = process.cwd();
const marker = "// SELANI_DATA_ADMIN_V1";
const changes = new Map();

function once(
  source,
  search,
  replacement,
  label,
) {
  if (
    source.split(search).length !== 2
  ) {
    throw new Error(
      `Unexpected ${label}. No source files were changed. Send the current file to the developer.`,
    );
  }

  return source.replace(
    search,
    replacement,
  );
}

function change(file, action) {
  const filename = path.join(
    root,
    file,
  );

  const source = fs
    .readFileSync(filename, "utf8")
    .replaceAll("\r\n", "\n");

  if (source.includes(marker)) {
    return;
  }

  changes.set(
    file,
    action(source) +
      "\n" +
      marker +
      "\n",
  );
}

try {
  if (
    process.argv.includes("--portal")
  ) {
    for (const file of [
      "server/db.mjs",
      "server/data-management.mjs",
      "server/router.mjs",
    ]) {
      if (
        !fs.existsSync(
          path.join(root, file),
        )
      ) {
        throw new Error(
          `Create ${file} first.`,
        );
      }
    }

    change(
      "server/sync.mjs",
      (source) => {
        let s = once(
          source,
          'import { getDatabase } from "./db.mjs";',
          'import { getDatabase, withStoreTransaction } from "./db.mjs";\n' +
            'import { retainLiveOrders } from "./data-management.mjs";',
          "sync imports",
        );

        const start = s.indexOf(
          "    if (orders.length) {",
          s.indexOf(
            "    const now = new Date();",
          ),
        );

        const end = s.indexOf(
          "    return response({",
          start,
        );

        if (
          start < 0 ||
          end < 0
        ) {
          throw new Error(
            "Unexpected upload block. No source files were changed.",
          );
        }

        let block = s.slice(
          start,
          end,
        );

        block = once(
          block,
          "if (orders.length)",
          "if (liveOrders.length)",
          "upload batch",
        );

        block = once(
          block,
          "const operations = orders.map(",
          "const operations = liveOrders.map(",
          "upload operations",
        );

        block = once(
          block,
          "ordered: true,",
          "ordered: true,\n            session,",
          "bulk session",
        );

        block = once(
          block,
          "upsert: true,\n        },",
          "upsert: true,\n          session,\n        },",
          "sync state session",
        );

        s =
          s.slice(0, start) +
          "    await withStoreTransaction(async (_database, session) => {\n" +
          "      const liveOrders = await retainLiveOrders(db, orders, session);\n" +
          block +
          "    });\n\n" +
          s.slice(end);

        return once(
          s,
          "      numberingVersion: 1,",
          "      numberingVersion: 1,\n      deletionVersion: 1,",
          "sync response",
        );
      },
    );
  } else {
    for (const file of [
      "electron/data-admin.cjs",
      "src/components/DataManagement.jsx",
      "src/components/DataManagement.css",
    ]) {
      if (
        !fs.existsSync(
          path.join(root, file),
        )
      ) {
        throw new Error(
          `Create ${file} first.`,
        );
      }
    }

    const numbers = fs.readFileSync(
      path.join(
        root,
        "electron/order-numbers.cjs",
      ),
      "utf8",
    );

    if (
      !numbers.includes("retireNumbers")
    ) {
      throw new Error(
        "Replace order-numbers.cjs first.",
      );
    }

    change(
      "electron/database.cjs",
      (source) => {
        const needle =
          '  if (\n    ![\n      "Dine-in",';

        return once(
          source,
          needle,
          '  if (db.prepare("SELECT 1 FROM app_settings WHERE key = ?").get("selani_deleted_client:" + clientId)) {\n' +
            '    throw new Error("This bill was deleted. Start a new order.");\n' +
            "  }\n\n" +
            needle,
          "draft validation",
        );
      },
    );

    change(
      "electron/preload.cjs",
      (source) =>
        once(
          source,
          'contextBridge.exposeInMainWorld("selani", {',
          'contextBridge.exposeInMainWorld("selani", {\n' +
            '  getDataAdminStatus: () => ipcRenderer.invoke("data-admin:status"),\n' +
            '  unlockDataAdmin: (payload) => ipcRenderer.invoke("data-admin:unlock", payload),\n' +
            '  lockDataAdmin: () => ipcRenderer.invoke("data-admin:lock"),\n' +
            '  previewDataDeletion: (payload) => ipcRenderer.invoke("data-admin:preview", payload),\n' +
            '  executeDataDeletion: (payload) => ipcRenderer.invoke("data-admin:execute", payload),\n' +
            '  resumeDataDeletion: (payload) => ipcRenderer.invoke("data-admin:resume", payload),\n',
          "preload bridge",
        ),
    );

    change(
      "electron/main.cjs",
      (source) => {
        let s = once(
          source,
          'const path = require("node:path");',
          'const path = require("node:path");\n' +
            'const { createDataAdmin } = require("./data-admin.cjs");\n' +
            "let dataAdmin = null;",
          "main imports",
        );

        s = once(
          s,
          "async function handleRequest(event, action) {",
          "async function handleRequest(event, action, management = false) {",
          "request handler",
        );

        s = once(
          s,
          "    if (restoring || backups?.fatal) {",
          "    if (!management && (dataAdmin?.busy || dataAdmin?.pending)) {\n" +
            '      throw new Error("Data deletion is pending or running. Click Selani POS five times and finish Data Management.");\n' +
            "    }\n\n" +
            "    if (restoring || backups?.fatal) {",
          "maintenance gate",
        );

        s = once(
          s,
          '      console.log(\n        "[Selani POS] Database:",',
          "      dataAdmin = createDataAdmin({\n" +
            "        databasePath,\n" +
            '        userDataPath: app.getPath("userData"),\n' +
            "        makeBackup: () => backups.manual(),\n" +
            "        onDeleted: () => { closePrintWindow(); customerDisplay?.reset(); },\n" +
            "      });\n\n" +
            '      console.log(\n        "[Selani POS] Database:",',
          "management initialization",
        );

        s = once(
          s,
          '      ipcMain.handle(\n        "orders:save",',
          "      const managementActions = {\n" +
            "        status: () => dataAdmin.status(),\n" +
            "        unlock: (payload) => dataAdmin.unlock(payload?.password),\n" +
            "        lock: () => { dataAdmin.lock(); return { locked: true }; },\n" +
            "        preview: (payload) => dataAdmin.preview(payload),\n" +
            "        execute: (payload) => dataAdmin.execute(payload),\n" +
            "        resume: (payload) => dataAdmin.resume(payload),\n" +
            "      };\n" +
            "      for (const [name, action] of Object.entries(managementActions)) {\n" +
            '        ipcMain.handle("data-admin:" + name, (event, payload) =>\n' +
            "          handleRequest(event, () => action(payload), true));\n" +
            "      }\n\n" +
            '      ipcMain.handle(\n        "orders:save",',
          "management IPC",
        );

        s = once(
          s,
          '  mainWindow.on("closed", () => {',
          '  mainWindow.webContents.on("did-start-loading", () => dataAdmin?.lock());\n\n' +
            '  mainWindow.on("closed", () => {\n' +
            "    dataAdmin?.lock();",
          "session cleanup",
        );

        s = once(
          s,
          "      backups?.busy ||",
          "      dataAdmin?.busy ||\n" +
            "      backups?.busy ||",
          "shutdown gate",
        );

        return once(
          s,
          "          !backupDialogOpen &&\n          !restoring",
          "          !backupDialogOpen &&\n" +
            "          !dataAdmin?.busy &&\n" +
            "          !dataAdmin?.pending &&\n" +
            "          !restoring",
          "automatic backup gate",
        );
      },
    );

    change(
      "src/App.jsx",
      (source) => {
        let s = once(
          source,
          'import PrinterSettings from "./components/PrinterSettings";',
          'import PrinterSettings from "./components/PrinterSettings";\n' +
            'import DataManagement from "./components/DataManagement";',
          "component imports",
        );

        s = once(
          s,
          "  const [printersOpen, setPrintersOpen] = useState(false);",
          "  const [printersOpen, setPrintersOpen] = useState(false);\n" +
            "  const [dataAdminOpen, setDataAdminOpen] = useState(false);\n" +
            "  const adminClicks = useRef({ count: 0, started: 0 });",
          "component state",
        );

        s = once(
          s,
          '  return (\n    <div className="pos-app">',
          "  function handleBrandClick() {\n" +
            "    if (busyLock.current || paymentDraft) return;\n" +
            "    const now = Date.now();\n" +
            "    if (now - adminClicks.current.started > 3000) adminClicks.current = { count: 0, started: now };\n" +
            "    adminClicks.current.count++;\n" +
            "    if (adminClicks.current.count >= 5) {\n" +
            "      adminClicks.current = { count: 0, started: 0 };\n" +
            "      setDataAdminOpen(true);\n" +
            "    }\n" +
            "  }\n\n" +
            '  return (\n    <div className="pos-app">',
          "brand click handler",
        );

        s = once(
          s,
          "      } else {\n        setPrintFeedback(feedback);",
          '      } else if (feedback.status === "previewed") {\n' +
            '        setNotice("Print previews closed. Payment remains saved.");\n' +
            "      } else {\n" +
            "        setPrintFeedback(feedback);",
          "preview notification",
        );

        s = once(
          s,
          ': "Printing cancelled.",',
          ': result.status === "previewed" ? "Preview closed without printing." : "Printing cancelled.",',
          "manual preview notice",
        );

        s = once(
          s,
          "<h1>Selani POS</h1>",
          '<h1 role="button" tabIndex={0} onClick={handleBrandClick}\n' +
            "              onKeyDown={(event) => {\n" +
            '                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); handleBrandClick(); }\n' +
            "              }}>Selani POS</h1>",
          "brand title",
        );

        return once(
          s,
          "      {menuOpen && (",
          "      {dataAdminOpen && <DataManagement onClose={() => setDataAdminOpen(false)} />}\n\n" +
            "      {menuOpen && (",
          "management dialog",
        );
      },
    );
  }

  if (!changes.size) {
    console.log(
      "[OK] Source integration was already installed.",
    );

    process.exit(0);
  }

  const folder = path.join(
    root,
    "tools",
    "data-admin-source-backup",
    String(Date.now()),
  );

  for (const file of changes.keys()) {
    const backup = path.join(
      folder,
      file,
    );

    fs.mkdirSync(
      path.dirname(backup),
      {
        recursive: true,
      },
    );

    fs.copyFileSync(
      path.join(root, file),
      backup,
    );
  }

  const written = [];

  try {
    for (const [file, value] of changes) {
      const filename = path.join(
        root,
        file,
      );

      fs.writeFileSync(
        filename + ".admin-tmp",
        value,
      );

      fs.renameSync(
        filename + ".admin-tmp",
        filename,
      );

      written.push(file);

      console.log(
        "[OK] Updated",
        file,
      );
    }
  } catch (error) {
    for (const file of written) {
      fs.copyFileSync(
        path.join(folder, file),
        path.join(root, file),
      );
    }

    throw error;
  }

  console.log(
    "[OK] Original source copies:",
    folder,
  );

  console.log(
    "[OK] Integration installed. No bills or cloud records were deleted.",
  );
} catch (error) {
  console.error(
    "[ERROR]",
    error.message,
  );

  process.exitCode = 1;
}