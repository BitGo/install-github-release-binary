import test from "node:test";
import assert from "node:assert/strict";

import {
  exactTagPrefix,
  selectExactTagForCommit,
  type TagCandidate,
} from "../src/fetch";
import { isNone } from "../src/option";
import type {
  ExactSemanticVersion,
  SemanticVersion,
  Sha1Hash,
} from "../src/types";

import noReleaseCandidates from "./no-release-candidate-workflow.json";
import withReleaseCandidates from "./beta-workflow.json";

type FixtureTag = { name: string; commit: { sha: string } };

function candidates(fixture: ReadonlyArray<FixtureTag>): TagCandidate[] {
  return fixture.map((tag) => ({
    ref: `refs/tags/${tag.name}`,
    commitSha: tag.commit.sha as Sha1Hash,
  }));
}

function pointerSha(
  fixture: ReadonlyArray<FixtureTag>,
  pointer: string,
): Sha1Hash {
  const tag = fixture.find((candidate) => candidate.name === pointer);
  assert(tag !== undefined, `fixture contains ${pointer}`);
  return tag.commit.sha as Sha1Hash;
}

function version(value: string): SemanticVersion {
  return value as SemanticVersion;
}

test("narrows a major pointer to the major tag prefix", () => {
  assert.equal(exactTagPrefix(version("v7")), "tags/v7.");
  assert.equal(exactTagPrefix(version("v7-beta")), "tags/v7.");
});

test("narrows a major.minor pointer to the major.minor tag prefix", () => {
  assert.equal(exactTagPrefix(version("v7.24")), "tags/v7.24.");
  assert.equal(exactTagPrefix(version("v7.24-beta")), "tags/v7.24.");
});

test("resolves a stable pointer to the exact tag on the same commit", () => {
  const fixture = noReleaseCandidates as unknown as ReadonlyArray<FixtureTag>;
  const result = selectExactTagForCommit(
    candidates(fixture),
    pointerSha(fixture, "v1"),
  );
  assert.deepEqual(result, {
    tag: "some",
    value: "v1.0.8" as ExactSemanticVersion,
  });
});

test("resolves a prerelease pointer to the exact prerelease tag", () => {
  const fixture = withReleaseCandidates as unknown as ReadonlyArray<FixtureTag>;
  const result = selectExactTagForCommit(
    candidates(fixture),
    pointerSha(fixture, "v1"),
  );
  assert.deepEqual(result, {
    tag: "some",
    value: "v1.1.0-beta.1" as ExactSemanticVersion,
  });
});

test("returns none when no exact tag points at the commit", () => {
  const fixture = noReleaseCandidates as unknown as ReadonlyArray<FixtureTag>;
  const result = selectExactTagForCommit(
    candidates(fixture),
    "0".repeat(40) as Sha1Hash,
  );
  assert(isNone(result));
});

test("prefers the lexicographically smallest exact tag on a shared commit", () => {
  const sha = "1".repeat(40) as Sha1Hash;
  const result = selectExactTagForCommit(
    [
      { ref: "refs/tags/v2.0.0", commitSha: sha },
      { ref: "refs/tags/v1.9.0", commitSha: sha },
    ],
    sha,
  );
  assert.deepEqual(result, {
    tag: "some",
    value: "v1.9.0" as ExactSemanticVersion,
  });
});
