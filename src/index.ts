import { arch, platform } from "node:os";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as core from "@actions/core";
import * as tc from "@actions/tool-cache";

import { hashFile } from "./checksum";
import { getErrors, unwrap } from "./either";
import {
  findExactSemanticVersionTag,
  findMatchingReleaseAssetMetadata,
  type ReleaseMetadataResponse,
} from "./fetch";
import { installReleasePlans, type ReleasePlan } from "./install";
import { getOctokit, Octokit } from "./octokit";
import { isSome, type Option, unwrapOrDefault } from "./option";
import {
  parseChecksumManifest,
  parseEnvironmentVariable,
  parseTargetReleases,
  parseToken,
} from "./parse";
import { getTargetDuple, getTargetTriple } from "./platform";
import type {
  ExactSemanticVersion,
  RepositorySlug,
  Sha256Hash,
  TargetDuple,
  TargetRelease,
  TargetTriple,
} from "./types";

type ResolvedTarget = {
  target: TargetRelease;
  releaseTag: ExactSemanticVersion;
};

type PlanOptions = {
  storageDirectory: string;
  currentPlatform: NodeJS.Platform;
  currentArch: string;
  targetTriple: TargetTriple;
  targetDuple: TargetDuple;
  checksumManifest: Option<string>;
};

function deduplicate(
  targets: ReadonlyArray<TargetRelease>,
): ReadonlyArray<TargetRelease> {
  const seen = new Set<string>();
  const unique: TargetRelease[] = [];

  for (const target of targets) {
    const binaryName = isSome(target.binaryName) ? target.binaryName.value : "";
    const key = `${target.slug.owner}/${target.slug.repository}/${binaryName}@${target.tag}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(target);
  }

  return unique;
}

async function buildReleasePlans(
  octokit: Octokit,
  resolvedTargets: ReadonlyArray<ResolvedTarget>,
  options: PlanOptions,
): Promise<ReadonlyArray<ReleasePlan>> {
  const groups = new Map<
    string,
    {
      slug: RepositorySlug;
      releaseTag: ExactSemanticVersion;
      targets: TargetRelease[];
    }
  >();

  for (const { target, releaseTag } of resolvedTargets) {
    const key = `${target.slug.owner.toLowerCase()}/${target.slug.repository.toLowerCase()}@${releaseTag}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { slug: target.slug, releaseTag, targets: [target] });
    } else {
      group.targets.push(target);
    }
  }

  const plans: ReleasePlan[] = [];

  for (const group of Array.from(groups.values())) {
    const metadata: ReleaseMetadataResponse =
      await octokit.rest.repos.getReleaseByTag({
        owner: group.slug.owner,
        repo: group.slug.repository,
        tag: group.releaseTag,
      });

    const assets = group.targets.map((target) => {
      const releaseAsset = findMatchingReleaseAssetMetadata(
        metadata,
        group.slug,
        target.binaryName,
        group.releaseTag,
        options.targetTriple,
        options.targetDuple,
      );
      const destinationBasename = unwrapOrDefault(
        releaseAsset.binaryName,
        group.slug.repository,
      );
      const destinationDirectory = path.join(
        options.storageDirectory,
        group.slug.owner.toLowerCase(),
        group.slug.repository.toLowerCase(),
        group.releaseTag,
        `${options.currentPlatform}-${options.currentArch}`,
      );

      return {
        assetName: releaseAsset.assetName,
        url: releaseAsset.url,
        explicitChecksum: isSome(target.checksum)
          ? (target.checksum.value.toLowerCase() as Sha256Hash)
          : undefined,
        destinationDirectory,
        destinationFilename: path.join(
          destinationDirectory,
          destinationBasename,
        ),
      };
    });

    let checksumManifest: { name: string; url: string } | undefined;
    if (isSome(options.checksumManifest)) {
      const name = options.checksumManifest.value;
      const manifest = metadata.data.assets.find(
        (asset) => asset.name === name,
      );
      if (manifest === undefined) {
        throw new Error(
          `Expected release ${group.slug.owner}/${group.slug.repository}@${group.releaseTag} to contain checksum manifest asset ${name}`,
        );
      }
      checksumManifest = { name, url: manifest.url };
    }

    plans.push({
      releaseTag: group.releaseTag,
      checksumManifest,
      assets,
    });
  }

  return plans;
}

async function main(): Promise<void> {
  const maybeToken = parseToken(
    process.env["GITHUB_TOKEN"] || core.getInput("token"),
  );
  const maybeTargetReleases = parseTargetReleases(core.getInput("targets"));
  const maybeHomeDirectory = parseEnvironmentVariable("HOME");
  const maybeChecksumManifest = parseChecksumManifest(
    core.getInput("checksum-manifest"),
  );
  const ignoreExisting = core.getBooleanInput("ignore-existing-binary");

  const errors = [
    maybeToken,
    maybeTargetReleases,
    maybeHomeDirectory,
    maybeChecksumManifest,
  ].flatMap(getErrors);
  if (errors.length > 0) {
    errors.forEach((error) => core.error(error));
    throw new Error("Invalid inputs");
  }

  const token = unwrap(maybeToken);
  const targetReleases = deduplicate(unwrap(maybeTargetReleases));
  const homeDirectory = unwrap(maybeHomeDirectory);
  const checksumManifest = unwrap(maybeChecksumManifest);

  const storageDirectory = path.join(
    homeDirectory,
    ".install-github-release-binary",
    "bin",
  );
  const octokit = getOctokit(token);
  const currentArch = arch();
  const currentPlatform = platform();

  const resolvedTargets = await Promise.all(
    targetReleases.map(async (target) => ({
      target,
      releaseTag: await findExactSemanticVersionTag(
        octokit,
        target.slug,
        target.tag,
      ),
    })),
  );

  const plans = await buildReleasePlans(octokit, resolvedTargets, {
    storageDirectory,
    currentPlatform,
    currentArch,
    targetTriple: getTargetTriple(currentArch, currentPlatform),
    targetDuple: getTargetDuple(currentArch, currentPlatform),
    checksumManifest,
  });

  const stagingDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "install-github-release-binary-"),
  );

  try {
    await installReleasePlans(
      plans,
      { stagingDirectory, ignoreExisting },
      {
        download: async (url, destination) => {
          await tc.downloadTool(url, destination, `token ${token}`, {
            accept: "application/octet-stream",
          });
        },
        readFile: (filename) => fs.readFileSync(filename, "utf8"),
        hashFile,
        fileExists: (filename) => fs.existsSync(filename),
        mkdir: (directory) => fs.mkdirSync(directory, { recursive: true }),
        copyFile: (source, destination) => fs.copyFileSync(source, destination),
        chmod: (filename, mode) => fs.chmodSync(filename, mode),
        addPath: (directory) => core.addPath(directory),
        info: (message) => core.info(message),
      },
    );
  } finally {
    fs.rmSync(stagingDirectory, { recursive: true, force: true });
  }
}

main();
