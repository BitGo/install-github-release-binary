import test from "node:test";
import assert from "node:assert/strict";

import { isErr, isOk } from "../src/either";
import { isNone, isSome } from "../src/option";
import { parseChecksumManifest } from "../src/parse";

test("an empty input disables manifest verification", () => {
  const result = parseChecksumManifest("");
  assert(isOk(result));
  assert(isNone(result.value));
});

test("parses a manifest asset name", () => {
  const result = parseChecksumManifest("SHA256SUMS.txt");
  assert(isOk(result));
  assert(isSome(result.value));
  assert.equal(result.value.value, "SHA256SUMS.txt");
});

test("rejects a path", () => {
  const result = parseChecksumManifest("checksums/SHA256SUMS.txt");
  assert(isErr(result));
});

test("rejects whitespace", () => {
  const result = parseChecksumManifest("SHA256 SUMS.txt");
  assert(isErr(result));
});

test("rejects dot entries", () => {
  assert(isErr(parseChecksumManifest(".")));
  assert(isErr(parseChecksumManifest("..")));
});
