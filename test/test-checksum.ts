import test from "node:test";
import assert from "node:assert/strict";

import { getExpectedChecksum } from "../src/checksum";

const digest = "a".repeat(64);
const uppercaseDigest = "A".repeat(64);
const asset = "get-release-context-x86_64-unknown-linux-musl";

function manifest(...lines: string[]): string {
  return `${lines.join("\n")}\n`;
}

test("returns the checksum of the requested file", () => {
  assert.equal(
    getExpectedChecksum(
      manifest(`${digest}  ${asset}`, `${digest}  other-binary`),
      asset,
    ),
    digest,
  );
});

test("accepts the binary-mode separator", () => {
  assert.equal(
    getExpectedChecksum(manifest(`${digest} *${asset}`), asset),
    digest,
  );
});

test("normalizes uppercase checksums", () => {
  assert.equal(
    getExpectedChecksum(manifest(`${uppercaseDigest}  ${asset}`), asset),
    digest,
  );
});

test("accepts carriage returns", () => {
  assert.equal(
    getExpectedChecksum(manifest(`${digest}  ${asset}\r`), asset),
    digest,
  );
});

test("ignores entries for other files", () => {
  assert.equal(
    getExpectedChecksum(
      manifest(`${digest}  other`, `${digest} *${asset}`),
      asset,
    ),
    digest,
  );
});

test("rejects a missing entry", () => {
  assert.throws(
    () => getExpectedChecksum(manifest(`${digest}  other`), asset),
    /Expected one sha256sum entry for .* but found none/,
  );
});

test("rejects duplicate entries", () => {
  assert.throws(
    () =>
      getExpectedChecksum(
        manifest(`${digest}  ${asset}`, `${digest}  ${asset}`),
        asset,
      ),
    /but found 2/,
  );
});

test("rejects a malformed checksum", () => {
  assert.throws(
    () => getExpectedChecksum(manifest(`${"z".repeat(64)}  ${asset}`), asset),
    /but found none/,
  );
});

test("rejects a missing separator", () => {
  assert.throws(
    () => getExpectedChecksum(manifest(`${digest} ${asset}`), asset),
    /but found none/,
  );
});

test("does not match a path-bearing entry", () => {
  assert.throws(
    () => getExpectedChecksum(manifest(`${digest}  ./${asset}`), asset),
    /but found none/,
  );
});
