import { constants } from "node:fs";
import { chmod, link, lstat, mkdir, mkdtemp, open, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

import type {
  LegacyDesktopSessionImportInput,
  PendingLegacyDesktopSessionImport,
} from "./contract.js";

const DB = ["cli", "db", "db.sqlite"];
const RECEIPT = ".legacy-session-import-dismissed";
const COPY_TABLES = [
  "session",
  "message",
  "part",
  "session_entry",
  "session_input",
  "session_target",
  "session_task_link",
  "todo",
  "model_usage",
  "tool_usage",
  "turn_usage",
] as const;
const LOCAL_TABLES = new Set(["schema_migration", "zcode_database_identity", "session_purge"]);
const SAFE_ID = /^[a-zA-Z0-9_-]{1,128}$/;

function identifier(value: string) {
  return '"' + value.replaceAll('"', '""') + '"';
}

async function stat(path: string) {
  return await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

/** 校验逐级路径，不接受源库、附件或目标目录被符号链接重定向。 */
async function confined(root: string, segments: readonly string[], directory = false) {
  let path = root;
  for (let index = -1; index < segments.length; index += 1) {
    if (index >= 0) path = join(path, segments[index]!);
    const info = await stat(path);
    if (!info) continue;
    const expectDir = index < segments.length - 1 || directory;
    if (expectDir ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) {
      throw new Error("Legacy import path boundary failed");
    }
  }
  return path;
}

async function sourceFingerprint(root: string) {
  const path = await confined(root, DB);
  const main = await stat(path);
  if (!main) return null;
  const wal = await stat(await confined(root, ["cli", "db", "db.sqlite-wal"]));
  await confined(root, ["cli", "db", "db.sqlite-shm"]);
  return JSON.stringify(
    [main, wal].map((info) =>
      info ? [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs] : null,
    ),
  );
}

function readOnly(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec("pragma trusted_schema=off");
  return db;
}

function ownedSessions(db: DatabaseSync, index: DatabaseSync) {
  const rows = db.prepare("select id, directory from session order by id").all();
  if (!rows.length) return null;
  const local = index.prepare(
    "select 1 from tasks where task_id=? and workspace_path=? and host_id='local' and " +
      "coalesce(deleted,0)=0 and (workspace_identity is null or trim(workspace_identity) in ('',workspace_path))",
  );
  const ids: string[] = [];
  for (const row of rows) {
    if (
      typeof row.id !== "string" ||
      !SAFE_ID.test(row.id) ||
      typeof row.directory !== "string" ||
      !isAbsolute(row.directory) ||
      !local.get(row.id, row.directory)
    )
      continue;
    ids.push(row.id);
  }
  if (!ids.length) return null;
  // 未审核的 workflow / purge 等历史不能默默降级为普通消息导入。
  for (const row of db.prepare("select name from sqlite_schema where type='table'").all()) {
    const name = String(row.name);
    if (!/^(?:dwf_|workflow_|session_purge$)/.test(name)) continue;
    if (db.prepare(`select 1 from ${identifier(name)} limit 1`).get()) return null;
  }
  return ids;
}

async function ownedAtPath(path: string, indexPath: string) {
  const database = readOnly(path);
  try {
    const index = readOnly(indexPath);
    try {
      return ownedSessions(database, index);
    } finally {
      index.close();
    }
  } finally {
    database.close();
  }
}

async function copyArtifactTree(source: string, dest: string) {
  for (const entry of await readdir(source)) {
    const from = join(source, entry);
    const to = join(dest, entry);
    const info = await lstat(from);
    if (info.isDirectory()) {
      await mkdir(to, { mode: 0o700 });
      await copyArtifactTree(from, to);
    } else if (info.isFile() && info.nlink === 1) {
      const input = await open(from, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const opened = await input.stat();
        if (
          !opened.isFile() ||
          opened.nlink !== 1 ||
          opened.ino !== info.ino ||
          opened.dev !== info.dev
        ) {
          throw new Error("Legacy import artifact changed");
        }
        const output = await open(to, "wx", 0o600);
        try {
          const chunk = Buffer.allocUnsafe(256 * 1024);
          let offset = 0;
          while (offset < opened.size) {
            const { bytesRead } = await input.read(
              chunk,
              0,
              Math.min(chunk.length, opened.size - offset),
              offset,
            );
            if (!bytesRead) throw new Error("Legacy import artifact shortened during copy");
            await output.writeFile(chunk.subarray(0, bytesRead));
            offset += bytesRead;
          }
        } finally {
          await output.close();
        }
        const after = await input.stat();
        if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) {
          throw new Error("Legacy import artifact changed during copy");
        }
      } finally {
        await input.close();
      }
    } else {
      throw new Error("Legacy import artifact boundary failed");
    }
  }
}

function targetHasHistory(path: string) {
  const db = readOnly(path);
  try {
    return !!db.prepare("select 1 from session limit 1").get();
  } finally {
    db.close();
  }
}

function tableExists(db: DatabaseSync, schema: "main" | "legacy", table: string) {
  return !!db
    .prepare(`select 1 from ${schema}.sqlite_schema where type='table' and name=?`)
    .get(table);
}

function columnsOf(db: DatabaseSync, schema: "main" | "legacy", table: string) {
  return db
    .prepare(`pragma ${schema}.table_info(${identifier(table)})`)
    .all()
    .map((r) => String(r.name));
}

function importRows(db: DatabaseSync) {
  for (const table of COPY_TABLES) {
    if (!tableExists(db, "legacy", table)) continue;
    const tableName = identifier(table);
    if (
      !tableExists(db, "main", table) ||
      db.prepare(`select 1 from main.${tableName} limit 1`).get()
    ) {
      if (db.prepare(`select 1 from legacy.${tableName} limit 1`).get()) {
        throw new Error("Legacy import destination schema or history conflicts");
      }
      continue;
    }
    const targetColumns = new Set(columnsOf(db, "main", table));
    const sourceColumns = columnsOf(db, "legacy", table);
    const wanted = sourceColumns.filter((name) => !(table === "session" && name === "share_url"));
    if (
      db.prepare(`select 1 from legacy.${tableName} limit 1`).get() &&
      wanted.some((name) => !targetColumns.has(name))
    ) {
      throw new Error("Legacy import destination schema cannot represent history");
    }
    const csv = wanted
      .filter((name) => targetColumns.has(name))
      .map(identifier)
      .join(",");
    db.exec(`insert into main.${tableName} (${csv}) select ${csv} from legacy.${tableName}`);
  }
  if (db.prepare("pragma main.foreign_key_check").get())
    throw new Error("Legacy import invalid references");
}

/** 只在私有副本过滤未选中记录；混合库来源的原库永远不写。 */
function sanitizeSnapshot(path: string, ids: readonly string[]) {
  const db = new DatabaseSync(path);
  try {
    db.exec(
      "pragma trusted_schema=off; pragma foreign_keys=off; pragma secure_delete=on; " +
        "create temp table accepted(id text primary key)",
    );
    const accept = db.prepare("insert into accepted values (?)");
    for (const id of ids) accept.run(id);
    if (
      columnsOf(db, "main", "session").includes("parent_id") &&
      db
        .prepare(
          "select 1 from session where id in accepted and parent_id is not null and parent_id not in accepted limit 1",
        )
        .get()
    ) {
      throw new Error("Legacy import crosses a session parent boundary");
    }
    if (
      tableExists(db, "main", "session_task_link") &&
      db
        .prepare(
          "select 1 from session_task_link where parent_session_id is not null and (parent_session_id in accepted) <> (child_session_id in accepted) limit 1",
        )
        .get()
    ) {
      throw new Error("Legacy import crosses a session link boundary");
    }
    for (const table of COPY_TABLES) {
      if (!tableExists(db, "main", table)) continue;
      const column =
        table === "session"
          ? "id"
          : table === "session_task_link"
            ? "child_session_id"
            : "session_id";
      db.exec(`delete from ${identifier(table)} where ${column} not in accepted`);
    }
    for (const row of db.prepare("select name from sqlite_schema where type='table'").all()) {
      const name = String(row.name);
      if (
        name.startsWith("sqlite_") ||
        LOCAL_TABLES.has(name) ||
        COPY_TABLES.some((table) => table === name)
      )
        continue;
      db.exec(`delete from ${identifier(name)}`);
    }
    if (columnsOf(db, "main", "session").includes("share_url")) {
      db.exec("update session set share_url=null where share_url is not null");
    }
    if (tableExists(db, "main", "session_input")) {
      db.exec(
        "update session_input set status='discarded', status_reason='legacy-import' where status='admitted'",
      );
    }
    if (tableExists(db, "main", "session_target")) {
      db.exec("update session_target set status='paused' where status='active'");
    }
    if (db.prepare("pragma foreign_key_check").get())
      throw new Error("Legacy import invalid references");
    db.exec("pragma journal_mode=delete; vacuum");
  } finally {
    db.close();
  }
}

export async function prepareLegacyDesktopSessionImport({
  legacyRoot,
  desktopRoot,
}: LegacyDesktopSessionImportInput): Promise<PendingLegacyDesktopSessionImport | null> {
  if (
    !isAbsolute(legacyRoot) ||
    !isAbsolute(desktopRoot) ||
    normalize(legacyRoot) === normalize(desktopRoot)
  ) {
    throw new Error("Legacy import requires distinct absolute roots");
  }
  const receipt = await confined(desktopRoot, [RECEIPT]);
  const index = await confined(desktopRoot, ["v2", "tasks-index.sqlite"]);
  const target = await confined(desktopRoot, DB);
  const legacy = await confined(legacyRoot, DB);
  const generation = await sourceFingerprint(legacyRoot);
  if (
    !generation ||
    (await stat(receipt)) ||
    !(await stat(index)) ||
    ((await stat(target)) && targetHasHistory(target))
  )
    return null;
  const ids = await ownedAtPath(legacy, index);
  if (!ids) return null;
  return {
    sessionCount: ids.length,
    async dismiss() {
      await writeFile(receipt, "declined\n", { mode: 0o600, flag: "wx" });
    },
    async importSessions() {
      if ((await stat(receipt)) || (await sourceFingerprint(legacyRoot)) !== generation) {
        throw new Error("Legacy import consent is stale");
      }
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const staging = await mkdtemp(join(dirname(target), ".legacy-import-"));
      const copy = join(staging, "db.sqlite");
      const installed: string[] = [];
      let targetDb: DatabaseSync | undefined;
      try {
        const source = readOnly(legacy);
        try {
          await backup(source, copy);
        } finally {
          source.close();
        }
        const confirmedIds = await ownedAtPath(copy, index);
        if (
          JSON.stringify(confirmedIds) !== JSON.stringify(ids) ||
          (await sourceFingerprint(legacyRoot)) !== generation
        ) {
          throw new Error("Legacy import source changed after confirmation");
        }
        sanitizeSnapshot(copy, ids);
        await chmod(copy, 0o600);
        if (await stat(target)) {
          await confined(desktopRoot, DB);
          await confined(desktopRoot, ["cli", "db", "db.sqlite-wal"]);
          await confined(desktopRoot, ["cli", "db", "db.sqlite-shm"]);
          targetDb = new DatabaseSync(target);
          targetDb.exec("pragma trusted_schema=off; pragma foreign_keys=on");
          targetDb.prepare("attach database ? as legacy").run(copy);
          targetDb.exec("begin immediate; pragma defer_foreign_keys=on");
          if (targetDb.prepare("select 1 from session limit 1").get())
            throw new Error("Legacy import destination is no longer empty");
          importRows(targetDb);
        }
        const artifacts = await confined(desktopRoot, ["cli", "artifacts"], true);
        for (const id of ids) {
          const sourceDir = await confined(legacyRoot, ["cli", "artifacts", id], true);
          if (!(await stat(sourceDir))) continue;
          await mkdir(artifacts, { recursive: true, mode: 0o700 });
          const dest = join(artifacts, id);
          await mkdir(dest, { mode: 0o700 });
          installed.push(dest);
          await copyArtifactTree(sourceDir, dest);
        }
        if (targetDb) targetDb.exec("commit");
        else await link(copy, target); // 不覆盖在检查之后由别的进程创建的新库。
      } catch (error) {
        if (targetDb?.isTransaction) targetDb.exec("rollback");
        await Promise.all(installed.map((path) => rm(path, { recursive: true, force: true })));
        throw error;
      } finally {
        targetDb?.close();
        await rm(staging, { recursive: true, force: true });
      }
    },
  };
}
