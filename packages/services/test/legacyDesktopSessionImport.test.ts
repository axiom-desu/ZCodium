import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { prepareLegacyDesktopSessionImport } from "../src/startup-storage/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "zcodium-session-import-"));
  roots.push(root);
  const rootsInput = { legacyRoot: join(root, "old"), desktopRoot: join(root, "new") };
  const legacyDb = join(rootsInput.legacyRoot, "cli", "db", "db.sqlite");
  const desktopDb = join(rootsInput.desktopRoot, "cli", "db", "db.sqlite");
  const index = join(rootsInput.desktopRoot, "v2", "tasks-index.sqlite");
  await Promise.all(
    [index, desktopDb, legacyDb].map((path) => mkdir(dirname(path), { recursive: true })),
  );
  const sessionSchema =
    "create table session(id text primary key,directory text not null,share_url text); " +
    "create table message(id text primary key,session_id text not null references session(id),body text);";
  const legacy = new DatabaseSync(legacyDb);
  legacy.exec(
    sessionSchema +
      "create table local_setting(value text); insert into local_setting values ('not history');",
  );
  legacy.exec(
    "pragma journal_mode=wal; insert into session values ('sess_fixture','/demo',null); insert into message values ('message','sess_fixture','fixture');",
  );
  const desktop = new DatabaseSync(desktopDb);
  desktop.exec(sessionSchema);
  desktop.close();
  const tasks = new DatabaseSync(index);
  tasks.exec(
    "create table tasks(task_id text,workspace_path text,workspace_identity text,host_id text,deleted integer); insert into tasks values ('sess_fixture','/demo',null,'local',0);",
  );
  tasks.close();
  return { rootsInput, legacy, legacyDb, desktopDb };
}

it("imports committed WAL history and only the owned session's files after explicit confirmation", async () => {
  const { rootsInput, legacy, desktopDb } = await fixture();
  try {
    const artifact = join("cli", "artifacts", "sess_fixture", "image.png");
    await mkdir(dirname(join(rootsInput.legacyRoot, artifact)), { recursive: true });
    await writeFile(join(rootsInput.legacyRoot, artifact), "fixture-image");
    const pending = await prepareLegacyDesktopSessionImport(rootsInput);
    expect(pending?.sessionCount).toBe(1);
    const before = new DatabaseSync(desktopDb, { readOnly: true });
    expect(before.prepare("select count(*) as n from session").get()?.n).toBe(0);
    before.close();
    await pending?.importSessions();
    expect(await readFile(join(rootsInput.desktopRoot, artifact), "utf8")).toBe("fixture-image");
    const result = new DatabaseSync(desktopDb, { readOnly: true });
    expect(result.prepare("select body from message").get()?.body).toBe("fixture");
    expect(
      result.prepare("select name from sqlite_schema where name='local_setting'").get(),
    ).toBeUndefined();
    result.close();
    expect(await prepareLegacyDesktopSessionImport(rootsInput)).toBeNull();
  } finally {
    legacy.close();
  }
});

it("rejects a newly added unowned session rather than writing an old confirmation to the new store", async () => {
  const { rootsInput, legacy, desktopDb } = await fixture();
  try {
    const pending = await prepareLegacyDesktopSessionImport(rootsInput);
    expect(pending?.sessionCount).toBe(1);
    legacy.exec("insert into session values ('sess_unowned','/other',null)");
    await expect(pending?.importSessions()).rejects.toThrow();
    const result = new DatabaseSync(desktopDb, { readOnly: true });
    expect(result.prepare("select count(*) as n from session").get()?.n).toBe(0);
    result.close();
    legacy.exec("insert into message values ('private','sess_unowned','unrelated')");
    const next = await prepareLegacyDesktopSessionImport(rootsInput);
    expect(next?.sessionCount).toBe(1);
    await next?.importSessions();
    const owned = new DatabaseSync(desktopDb, { readOnly: true });
    expect(owned.prepare("select id from session").all()).toEqual([{ id: "sess_fixture" }]);
    expect(owned.prepare("select id from message").all()).toEqual([{ id: "message" }]);
    owned.close();
  } finally {
    legacy.close();
  }
});

it("remembering a decline never replaces the empty target", async () => {
  const { rootsInput, legacy, desktopDb } = await fixture();
  try {
    const pending = await prepareLegacyDesktopSessionImport(rootsInput);
    await pending?.dismiss();
    expect(await prepareLegacyDesktopSessionImport(rootsInput)).toBeNull();
    const db = new DatabaseSync(desktopDb, { readOnly: true });
    expect(db.prepare("select count(*) as n from session").get()?.n).toBe(0);
    db.close();
  } finally {
    legacy.close();
  }
});

it.skipIf(process.platform === "win32")("does not import an artifact directory alias", async () => {
  const { rootsInput, legacy } = await fixture();
  try {
    const artifactRoot = join(rootsInput.legacyRoot, "cli", "artifacts");
    await mkdir(artifactRoot, { recursive: true });
    await symlink(rootsInput.legacyRoot, join(artifactRoot, "sess_fixture"));
    const pending = await prepareLegacyDesktopSessionImport(rootsInput);
    await expect(pending?.importSessions()).rejects.toThrow();
  } finally {
    legacy.close();
  }
});
