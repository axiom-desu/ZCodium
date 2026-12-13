import { expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLegacyCredentialCipher } from "@zcode/shared/credential-security";
import { createCredentialService } from "../src/credential/credentialService.js";
import { getCredentialsFilePath, getDataBaseDir, setDataBaseDir } from "../src/paths.js";
import { createLocalOnlyOAuthService } from "../src/oauth/oauth.js";

it("keeps the old IPC shape but never starts or restores an official login", async () => {
  const oauth = createLocalOnlyOAuthService();
  expect(await oauth.getProviders()).toEqual([]);
  expect(await oauth.getWebsiteSession()).toBeNull();
  expect(await oauth.restoreCachedSessionState()).toEqual({ status: "signed-out" });
  expect(await oauth.restoreSession()).toBeNull();
  await expect(oauth.startOAuth("zai")).rejects.toThrow("not supported");
  await expect(oauth.startOAuthWithPolling("bigmodel")).rejects.toThrow("not supported");
  expect(await oauth.handleCallback("zcodium://oauth/callback")).toBeNull();
});

it("leaves archived account credentials untouched while API keys remain readable", async () => {
  const previous = getDataBaseDir();
  const root = await mkdtemp(join(tmpdir(), "zcodium-local-credential-boundary-"));
  setDataBaseDir(root);
  try {
    const cipherProvider = createLegacyCredentialCipher({
      ZCODE_CREDENTIAL_SECRET: "local-account-boundary-test",
    });
    const fixture = createCredentialService({ cipherProvider });
    await fixture.save("zcodejwttoken", "old-auth-fixture");
    await fixture.save("provider:custom-example", "local-key-fixture");
    const file = getCredentialsFilePath();
    const before = await readFile(file);
    const product = createCredentialService({ cipherProvider, disableProductAccount: true });
    expect(await product.loadMany(["zcodejwttoken", "provider:custom-example"])).toEqual({
      "zcodejwttoken": null,
      "provider:custom-example": "local-key-fixture",
    });
    expect(await product.updateMany({ zcodejwttoken: "new-auth-fixture" })).toBe(false);
    await product.delete("zcodejwttoken");
    expect(await readFile(file)).toEqual(before);
  } finally {
    setDataBaseDir(previous);
    await rm(root, { force: true, recursive: true });
  }
});
