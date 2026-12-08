import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

import type { Sha256Hash } from "./types";

const SHA256_HEX = /^[0-9a-fA-F]{64}$/;

/**
 * Return the single checksum recorded for `assetName` in a sha256sum-format
 * manifest.
 *
 * Entries are matched by exact file name. A line that carries a path, extra
 * fields, or a malformed checksum never matches, so the manifest cannot
 * redirect verification at a different file. Zero or multiple matching
 * entries are errors: the caller has no unambiguous checksum to verify.
 */
export function getExpectedChecksum(
  manifest: string,
  assetName: string,
): Sha256Hash {
  const matches: string[] = [];

  for (const rawLine of manifest.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") {
      continue;
    }

    const checksum = line.slice(0, 64);
    const separator = line.slice(64, 66);
    const filename = line.slice(66);

    if (filename !== assetName) {
      continue;
    }
    if (
      !SHA256_HEX.test(checksum) ||
      (separator !== "  " && separator !== " *")
    ) {
      continue;
    }
    matches.push(checksum.toLowerCase());
  }

  if (matches.length === 0) {
    throw new Error(
      `Expected one sha256sum entry for ${assetName} in the checksum manifest, but found none`,
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `Expected one sha256sum entry for ${assetName} in the checksum manifest, but found ${matches.length}`,
    );
  }

  return matches[0] as Sha256Hash;
}

/**
 * Hash a file on disk without loading it into memory.
 */
export async function hashFile(filename: string): Promise<Sha256Hash> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) {
    hash.update(chunk);
  }
  return hash.digest("hex") as Sha256Hash;
}
