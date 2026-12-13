import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  collectArtifacts,
  installerSuffixes,
  publishDraft,
  validateTag,
  verifyReleaseAssets,
} from "./desktop-release.mjs";

const sha256 = (content) => createHash("sha256").update(content).digest("hex");
// electron-builder 的产物名模板是 ${productName}-${version}-${platform}-${arch}，产品名原样进入文件名。
const APPIMAGE = "ZCodium Exp-4.2.0-linux-x86_64.AppImage";
const DEB = "ZCodium.Exp-4.2.0-linux-amd64.deb";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "zcodium-release-"));
  const distDir = join(root, "dist");
  const destination = join(root, "release-assets");
  await mkdir(distDir);
  const write = (dir, name, content = name) => writeFile(join(dir, name), content);
  t.after(() => rm(root, { recursive: true, force: true }));
  return { distDir, destination, write };
}

test("collects the Linux x64 AppImage and deb with matching checksums", async (t) => {
  const { distDir, destination, write } = await fixture(t);
  await write(distDir, APPIMAGE, "appimage-bytes");
  await write(distDir, DEB, "deb-bytes");
  // blockmap、其他版本和解包目录都不算发行产物。
  await write(distDir, `${APPIMAGE}.blockmap`);
  await write(distDir, "ZCodium Exp-4.1.9-linux-x86_64.AppImage");
  await mkdir(join(distDir, "linux-unpacked"));

  assert.deepEqual(
    await collectArtifacts({
      distDir,
      destination,
      version: "4.2.0",
      platform: "linux",
      arch: "x64",
    }),
    [APPIMAGE, DEB],
  );
  assert.deepEqual((await readdir(destination)).sort(), [APPIMAGE, DEB, "SHA256SUMS"].sort());
  assert.equal(
    await readFile(join(destination, "SHA256SUMS"), "utf8"),
    `${sha256("appimage-bytes")}  ${APPIMAGE}\n${sha256("deb-bytes")}  ${DEB}\n`,
  );
});

test("fails without writing when an installer is missing or ambiguous", async (t) => {
  const { distDir, destination, write } = await fixture(t);
  await write(distDir, APPIMAGE);
  await assert.rejects(
    collectArtifacts({ distDir, destination, version: "4.2.0", platform: "linux", arch: "x64" }),
    /exactly one installer ending with -4\.2\.0-linux-amd64\.deb, found 0/,
  );
  await assert.rejects(readdir(destination), { code: "ENOENT" });

  await write(distDir, DEB);
  await write(distDir, `other-${DEB}`);
  await assert.rejects(
    collectArtifacts({ distDir, destination, version: "4.2.0", platform: "linux", arch: "x64" }),
    /found 2/,
  );
});

test("never writes into a non-empty destination", async (t) => {
  const { distDir, destination, write } = await fixture(t);
  await write(distDir, APPIMAGE);
  await write(distDir, DEB);
  await mkdir(destination);
  await write(destination, "stale.txt");
  await assert.rejects(
    collectArtifacts({ distDir, destination, version: "4.2.0", platform: "linux", arch: "x64" }),
    /must be empty/,
  );
  assert.deepEqual(await readdir(destination), ["stale.txt"]);
});

test("rejects unsupported versions and targets", () => {
  assert.deepEqual(installerSuffixes("4.2.0", "linux", "x64"), [
    "-4.2.0-linux-x86_64.AppImage",
    "-4.2.0-linux-amd64.deb",
  ]);
  assert.deepEqual(installerSuffixes("4.2.0-20261213.443", "linux", "x64"), [
    "-4.2.0-20261213.443-linux-x86_64.AppImage",
    "-4.2.0-20261213.443-linux-amd64.deb",
  ]);
  for (const version of ["4.2", "v4.2.0", "4.2.0+build.1"]) {
    assert.throws(() => installerSuffixes(version, "linux", "x64"), /Unsupported release version/);
  }
  assert.throws(() => installerSuffixes("4.2.0", "win", "x64"), /Unsupported release target/);
});

test("a tag must be exactly v<rolling version> of the tagged commit", () => {
  assert.equal(validateTag("v4.2.0-20261213.447", "4.2.0-20261213.447"), undefined);
  for (const tag of [
    "v4.2.0",
    "4.2.0-20261213.447",
    "v4.2.0-20261213.448",
    "v4.2.0-20261214.447",
    "v4.2.0-20261213.447-1",
    "v4.2.1-20261213.447",
  ]) {
    assert.throws(() => validateTag(tag, "4.2.0-20261213.447"), /Expected tag v4\.2\.0-20261213\.447/);
  }
  // 派生值本身非法时同样拒绝，不能拿非法版本串拼出“匹配”的 tag。
  assert.throws(() => validateTag("v4.2.0+build.1", "4.2.0+build.1"), /Unsupported release version/);
});

const ROLLING = "4.2.0-20261213.447";
const ROLLING_APPIMAGE = `ZCodium Exp-${ROLLING}-linux-x86_64.AppImage`;
const ROLLING_DEB = `ZCodium.Exp-${ROLLING}-linux-amd64.deb`;
const RELEASE = { version: ROLLING, platform: "linux", arch: "x64" };

async function releaseAssets(t) {
  const { distDir, destination, write } = await fixture(t);
  await write(distDir, ROLLING_APPIMAGE, "appimage-bytes");
  await write(distDir, ROLLING_DEB, "deb-bytes");
  await collectArtifacts({ distDir, destination, ...RELEASE });
  return { destination, write };
}

test("verifyReleaseAssets accepts exactly the collected installers and checksums", async (t) => {
  const { destination } = await releaseAssets(t);
  assert.deepEqual(await verifyReleaseAssets({ directory: destination, ...RELEASE }), [
    join(destination, ROLLING_APPIMAGE),
    join(destination, ROLLING_DEB),
    join(destination, "SHA256SUMS"),
  ]);
});

test("verifyReleaseAssets rejects missing, extra or tampered assets", async (t) => {
  const { destination, write } = await releaseAssets(t);
  await rm(join(destination, ROLLING_DEB));
  await assert.rejects(
    verifyReleaseAssets({ directory: destination, ...RELEASE }),
    /exactly one asset ending with -4\.2\.0-20261213\.447-linux-amd64\.deb, found 0/,
  );

  await write(destination, ROLLING_DEB, "deb-bytes");
  await write(destination, "notes.txt");
  await assert.rejects(
    verifyReleaseAssets({ directory: destination, ...RELEASE }),
    /Unexpected release assets/,
  );
  await rm(join(destination, "notes.txt"));

  await write(destination, ROLLING_APPIMAGE, "replaced-bytes");
  await assert.rejects(
    verifyReleaseAssets({ directory: destination, ...RELEASE }),
    /SHA256SUMS does not match/,
  );
});

function fakeGh(releases, state = { isDraft: true, isPrerelease: true }) {
  const calls = [];
  const run = async (_command, args) => {
    calls.push(args);
    if (args[1] === "list") return { stdout: JSON.stringify(releases) };
    // 真实 gh 只在 --json 时返回结构化字段。
    return { stdout: args.includes("--json") ? JSON.stringify(state) : "" };
  };
  return { calls, run };
}

test("publishDraft creates a draft prerelease from an existing tag and uploads the assets", async () => {
  const { calls, run } = fakeGh([]);
  await publishDraft({ tag: `v${ROLLING}`, repo: "axiom-desu/ZCodium", files: ["a.deb"], run });

  const create = calls.find((args) => args[1] === "create");
  assert.ok(create.includes("--draft") && create.includes("--prerelease"));
  // tag 不在远端时 gh 必须报错，不能悄悄在别的 commit 上建 tag。
  assert.ok(create.includes("--verify-tag"));
  assert.ok(!create.includes("--latest"));
  assert.deepEqual(
    calls.find((args) => args[1] === "upload")?.slice(0, 3),
    ["release", "upload", `v${ROLLING}`],
  );
  assert.ok(calls.some((args) => args.includes("a.deb")));
  // 上传后回读标记，确认留下的是带 prerelease 的草稿。
  assert.deepEqual(calls.at(-1).slice(0, 3), ["release", "view", `v${ROLLING}`]);
});

test("publishDraft refuses to touch a published release and reuses an existing draft", async () => {
  const tag = `v${ROLLING}`;
  const published = fakeGh([{ tagName: tag, isDraft: false }]);
  await assert.rejects(
    publishDraft({ tag, repo: "axiom-desu/ZCodium", files: ["a.deb"], run: published.run }),
    /Refusing to overwrite published release/,
  );
  assert.equal(published.calls.length, 1);

  const draft = fakeGh([{ tagName: tag, isDraft: true }]);
  await publishDraft({ tag, repo: "axiom-desu/ZCodium", files: ["a.deb"], run: draft.run });
  assert.equal(draft.calls.some((args) => args[1] === "create"), false);
  assert.deepEqual(
    draft.calls.find((args) => args[1] === "upload")?.slice(0, 3),
    ["release", "upload", tag],
  );

  await assert.rejects(
    publishDraft({ tag, repo: "not a repo", files: [], run: fakeGh([]).run }),
    /Invalid GitHub repository/,
  );
});

test("publishDraft fails when the release it produced is not marked prerelease", async () => {
  const { run } = fakeGh([], { isDraft: true, isPrerelease: false });
  await assert.rejects(
    publishDraft({ tag: `v${ROLLING}`, repo: "axiom-desu/ZCodium", files: ["a.deb"], run }),
    /not marked prerelease/,
  );
});
