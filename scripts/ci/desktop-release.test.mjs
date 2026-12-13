import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectArtifacts, installerSuffixes } from "./desktop-release.mjs";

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
