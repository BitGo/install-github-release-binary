import test from "node:test";
import assert from "node:assert/strict";

import {
  installReleasePlans,
  type InstallEffects,
  type PlannedAsset,
  type ReleasePlan,
} from "../src/install";
import type { Sha256Hash } from "../src/types";

const goodChecksum = "a".repeat(64) as Sha256Hash;
const otherChecksum = "b".repeat(64) as Sha256Hash;

type FakeOptions = {
  checksums: Record<string, Sha256Hash>;
  manifest: string;
  existing: ReadonlySet<string>;
};

function makeEffects(options: FakeOptions): {
  effects: InstallEffects;
  calls: string[];
} {
  const calls: string[] = [];
  const urlByFile = new Map<string, string>();

  const effects: InstallEffects = {
    download: async (url, destination) => {
      calls.push(`download ${url}`);
      urlByFile.set(destination, url);
    },
    readFile: (filename) => {
      calls.push(`read ${filename}`);
      return options.manifest;
    },
    hashFile: async (filename) => {
      const url = urlByFile.get(filename);
      const checksum = url === undefined ? undefined : options.checksums[url];
      if (checksum === undefined) {
        throw new Error(`no fake checksum for ${filename}`);
      }
      return checksum;
    },
    fileExists: (filename) => options.existing.has(filename),
    mkdir: (directory) => calls.push(`mkdir ${directory}`),
    copyFile: (source, destination) =>
      calls.push(`copy ${source} ${destination}`),
    chmod: (filename, mode) => calls.push(`chmod ${filename} ${mode}`),
    addPath: (directory) => calls.push(`addPath ${directory}`),
    info: (message) => calls.push(`info ${message}`),
  };

  return { effects, calls };
}

function asset(
  name: string,
  explicitChecksum: Sha256Hash | undefined = undefined,
): PlannedAsset {
  return {
    assetName: name,
    url: `https://example.com/${name}`,
    explicitChecksum,
    destinationDirectory: "/dest/bin",
    destinationFilename: `/dest/bin/${name}`,
  };
}

function plan(
  checksumManifestName: string | undefined,
  assets: PlannedAsset[],
): ReleasePlan {
  return {
    releaseTag: "v7.24.3",
    checksumManifest:
      checksumManifestName === undefined
        ? undefined
        : {
            name: checksumManifestName,
            url: "https://example.com/SHA256SUMS.txt",
          },
    assets,
  };
}

test("downloads and verifies everything before installing anything", async () => {
  const assets = [asset("bin-a"), asset("bin-b")];
  const { effects, calls } = makeEffects({
    checksums: {
      "https://example.com/bin-a": goodChecksum,
      "https://example.com/bin-b": goodChecksum,
    },
    manifest: `${goodChecksum}  bin-a\n${goodChecksum}  bin-b\n`,
    existing: new Set(),
  });

  await installReleasePlans(
    [plan("SHA256SUMS.txt", assets)],
    { stagingDirectory: "/staging", ignoreExisting: false },
    effects,
  );

  const lastDownload = calls.reduce(
    (last, call, index) => (call.startsWith("download") ? index : last),
    -1,
  );
  const firstInstall = calls.findIndex(
    (call) => call.startsWith("mkdir") || call.startsWith("copy"),
  );
  assert.ok(firstInstall > lastDownload);
  assert.deepEqual(
    calls.filter((call) => call.startsWith("addPath")),
    ["addPath /dest/bin"],
  );
});

test("a mismatched asset installs nothing and does not update PATH", async () => {
  const assets = [asset("bin-a"), asset("bin-b")];
  const { effects, calls } = makeEffects({
    checksums: {
      "https://example.com/bin-a": goodChecksum,
      "https://example.com/bin-b": otherChecksum,
    },
    manifest: `${goodChecksum}  bin-a\n${goodChecksum}  bin-b\n`,
    existing: new Set(),
  });

  await assert.rejects(
    installReleasePlans(
      [plan("SHA256SUMS.txt", assets)],
      { stagingDirectory: "/staging", ignoreExisting: false },
      effects,
    ),
    /Expected checksum .* for bin-b/,
  );

  assert.deepEqual(
    calls.filter(
      (call) =>
        call.startsWith("mkdir") ||
        call.startsWith("copy") ||
        call.startsWith("chmod") ||
        call.startsWith("addPath"),
    ),
    [],
  );
});

test("a missing manifest entry fails before installation", async () => {
  const { effects, calls } = makeEffects({
    checksums: { "https://example.com/bin-a": goodChecksum },
    manifest: `${goodChecksum}  bin-b\n`,
    existing: new Set(),
  });

  await assert.rejects(
    installReleasePlans(
      [plan("SHA256SUMS.txt", [asset("bin-a")])],
      { stagingDirectory: "/staging", ignoreExisting: false },
      effects,
    ),
    /Expected one sha256sum entry for bin-a/,
  );
  assert.equal(
    calls.some(
      (call) => call.startsWith("mkdir") || call.startsWith("addPath"),
    ),
    false,
  );
});

test("a duplicate manifest entry fails before installation", async () => {
  const { effects } = makeEffects({
    checksums: { "https://example.com/bin-a": goodChecksum },
    manifest: `${goodChecksum}  bin-a\n${goodChecksum}  bin-a\n`,
    existing: new Set(),
  });

  await assert.rejects(
    installReleasePlans(
      [plan("SHA256SUMS.txt", [asset("bin-a")])],
      { stagingDirectory: "/staging", ignoreExisting: false },
      effects,
    ),
    /but found 2/,
  );
});

test("an explicit checksum that disagrees with the manifest fails", async () => {
  const { effects } = makeEffects({
    checksums: { "https://example.com/bin-a": goodChecksum },
    manifest: `${goodChecksum}  bin-a\n`,
    existing: new Set(),
  });

  await assert.rejects(
    installReleasePlans(
      [plan("SHA256SUMS.txt", [asset("bin-a", otherChecksum)])],
      { stagingDirectory: "/staging", ignoreExisting: false },
      effects,
    ),
    /does not match/,
  );
});

test("an explicit checksum is verified without a manifest", async () => {
  const { effects, calls } = makeEffects({
    checksums: { "https://example.com/bin-a": goodChecksum },
    manifest: "",
    existing: new Set(),
  });

  await installReleasePlans(
    [plan(undefined, [asset("bin-a", goodChecksum)])],
    { stagingDirectory: "/staging", ignoreExisting: false },
    effects,
  );

  assert.ok(calls.includes("addPath /dest/bin"));
});

test("an existing binary is left alone but its directory is still added to PATH", async () => {
  const { effects, calls } = makeEffects({
    checksums: {},
    manifest: "",
    existing: new Set(["/dest/bin/bin-a"]),
  });

  await installReleasePlans(
    [plan(undefined, [asset("bin-a")])],
    { stagingDirectory: "/staging", ignoreExisting: true },
    effects,
  );

  assert.equal(
    calls.some((call) => call.startsWith("download")),
    false,
  );
  assert.equal(
    calls.some((call) => call.startsWith("copy")),
    false,
  );
  assert.ok(calls.includes("addPath /dest/bin"));
});
