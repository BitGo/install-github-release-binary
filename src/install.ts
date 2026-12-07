import * as path from "node:path";

import { getExpectedChecksum } from "./checksum";
import type { Sha256Hash } from "./types";

export type ChecksumManifestAsset = {
  name: string;
  url: string;
};

export type PlannedAsset = {
  /** Asset file name in the release, used to find the manifest entry. */
  assetName: string;
  url: string;
  /** Checksum supplied in the target string, if any. */
  explicitChecksum: Sha256Hash | undefined;
  destinationDirectory: string;
  destinationFilename: string;
};

export type ReleasePlan = {
  releaseTag: string;
  checksumManifest: ChecksumManifestAsset | undefined;
  assets: ReadonlyArray<PlannedAsset>;
};

export type InstallOptions = {
  stagingDirectory: string;
  ignoreExisting: boolean;
};

/**
 * Side effects used by {@link installReleasePlans}. Tests supply fakes to
 * observe ordering; the action wires the real implementations.
 */
export type InstallEffects = {
  download(url: string, destination: string): Promise<void>;
  readFile(filename: string): string;
  hashFile(filename: string): Promise<Sha256Hash>;
  fileExists(filename: string): boolean;
  mkdir(directory: string): void;
  copyFile(source: string, destination: string): void;
  chmod(filename: string, mode: number): void;
  addPath(directory: string): void;
  info(message: string): void;
};

type StagedAsset = {
  plan: ReleasePlan;
  asset: PlannedAsset;
  stagedFilename: string;
  alreadyInstalled: boolean;
};

/**
 * Download, verify, and install every planned asset.
 *
 * Verification is the boundary: all downloads and checksum checks complete
 * before the first file is written to a destination and before PATH is
 * updated. A missing, ambiguous, or mismatched checksum therefore leaves the
 * runner exactly as it was.
 */
export async function installReleasePlans(
  plans: ReadonlyArray<ReleasePlan>,
  options: InstallOptions,
  effects: InstallEffects,
): Promise<void> {
  const manifests = new Map<ReleasePlan, string>();
  const stagedAssets: StagedAsset[] = [];

  for (let planIndex = 0; planIndex < plans.length; planIndex += 1) {
    const plan = plans[planIndex]!;
    if (plan.checksumManifest !== undefined) {
      const stagedManifest = path.join(
        options.stagingDirectory,
        `${planIndex}-${plan.checksumManifest.name}`,
      );
      await effects.download(plan.checksumManifest.url, stagedManifest);
      manifests.set(plan, effects.readFile(stagedManifest));
    }

    for (let assetIndex = 0; assetIndex < plan.assets.length; assetIndex += 1) {
      const asset = plan.assets[assetIndex]!;
      const alreadyInstalled =
        options.ignoreExisting && effects.fileExists(asset.destinationFilename);
      const stagedFilename = path.join(
        options.stagingDirectory,
        `${planIndex}-${assetIndex}-${asset.assetName}`,
      );

      if (alreadyInstalled) {
        effects.info(
          `Binary already exists at ${asset.destinationFilename}, ignoring and leaving system as-is`,
        );
      } else {
        await effects.download(asset.url, stagedFilename);
      }

      stagedAssets.push({
        plan,
        asset,
        stagedFilename,
        alreadyInstalled,
      });
    }
  }

  for (const staged of stagedAssets) {
    if (staged.alreadyInstalled) {
      continue;
    }

    const manifest = manifests.get(staged.plan);
    const manifestChecksum =
      manifest === undefined
        ? undefined
        : getExpectedChecksum(manifest, staged.asset.assetName);

    if (
      manifestChecksum !== undefined &&
      staged.asset.explicitChecksum !== undefined &&
      manifestChecksum !== staged.asset.explicitChecksum
    ) {
      throw new Error(
        `Checksum in the target for ${staged.asset.assetName} does not match ${staged.plan.releaseTag}/${staged.plan.checksumManifest?.name}`,
      );
    }

    const expected = staged.asset.explicitChecksum ?? manifestChecksum;
    if (expected === undefined) {
      continue;
    }

    const actual = await effects.hashFile(staged.stagedFilename);
    if (actual !== expected) {
      throw new Error(
        `Expected checksum ${expected}, but got ${actual} for ${staged.asset.assetName} in ${staged.plan.releaseTag}`,
      );
    }
  }

  const directories = new Set<string>();
  for (const staged of stagedAssets) {
    directories.add(staged.asset.destinationDirectory);
    if (staged.alreadyInstalled) {
      continue;
    }

    effects.mkdir(staged.asset.destinationDirectory);
    effects.copyFile(staged.stagedFilename, staged.asset.destinationFilename);
    // Permissions are an attribute of the filesystem, not the file.
    effects.chmod(staged.asset.destinationFilename, 0o755);
  }

  directories.forEach((directory) => effects.addPath(directory));
}
