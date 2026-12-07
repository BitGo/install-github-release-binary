import type { Octokit } from "./octokit";
import { isNone, isSome, none, Option, some } from "./option";
import { stripTargetTriple } from "./platform";
import type { TargetDuple } from "./types";

import {
  isExactSemanticVersion,
  ExactSemanticVersion,
  RepositorySlug,
  SemanticVersion,
  Sha1Hash,
  TargetTriple,
  BinaryName,
} from "./types";

type GitRefObject = {
  type: string;
  sha: string;
};

// This type is only exported for testing.
export type TagCandidate = {
  ref: string;
  commitSha: Sha1Hash;
};

/**
 * The ref prefix that can contain the exact release tag for a pointer tag.
 *
 * Pointer tags resolve to the commit of their most recent release, but the
 * exact tag name is unrelated to the pointer name: `v7` may point at
 * `v7.24.3`, and `v7-beta` may point at `v7.25.0-beta.1`. Narrowing to the
 * pointer's numeric major (and minor, when present) keeps the request small
 * without assuming the exact tag is stable.
 */
export function exactTagPrefix(target: SemanticVersion): string {
  const match = /^v(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?/.exec(target);
  const major = match?.[1];
  if (major === undefined) {
    throw new Error(`Expected a semantic version tag, got ${target}`);
  }
  const minor = match?.[2];
  if (minor === undefined) {
    return `tags/v${major}.`;
  }
  return `tags/v${major}.${minor}.`;
}

/**
 * Select the exact semantic version tag pointing at `pointerSha`.
 *
 * When more than one exact tag points at the same commit, the
 * lexicographically smallest wins so the choice is stable across runs.
 */
export function selectExactTagForCommit(
  candidates: ReadonlyArray<TagCandidate>,
  pointerSha: Sha1Hash,
): Option<ExactSemanticVersion> {
  const matches = candidates
    .filter((candidate) => candidate.commitSha === pointerSha)
    .map((candidate) => candidate.ref.replace(/^refs\/tags\//, ""))
    .filter(isExactSemanticVersion)
    .sort();

  const [first] = matches;
  return first === undefined ? none() : some(first);
}

async function peelToCommitSha(
  octokit: Octokit,
  slug: RepositorySlug,
  object: GitRefObject,
): Promise<Option<Sha1Hash>> {
  if (object.type === "commit") {
    return some(object.sha as Sha1Hash);
  }
  if (object.type !== "tag") {
    return none();
  }

  const tag = await octokit.rest.git.getTag({
    owner: slug.owner,
    repo: slug.repository,
    tag_sha: object.sha,
  });
  if (tag.data.object.type === "commit") {
    return some(tag.data.object.sha as Sha1Hash);
  }
  return none();
}

async function listTagCandidates(
  octokit: Octokit,
  slug: RepositorySlug,
  prefix: string,
): Promise<TagCandidate[]> {
  // The matching-refs endpoint is not paginated: it returns every ref that
  // shares the prefix in a single response.
  const response = await octokit.rest.git.listMatchingRefs({
    owner: slug.owner,
    repo: slug.repository,
    ref: prefix,
  });

  const candidates: TagCandidate[] = [];
  for (const ref of response.data) {
    const name = ref.ref.slice("refs/tags/".length);
    // Peeling an annotated tag costs a second request, so only exact release
    // tags are worth resolving.
    if (!isExactSemanticVersion(name)) {
      continue;
    }
    const commitSha = await peelToCommitSha(octokit, slug, ref.object);
    if (isSome(commitSha)) {
      candidates.push({ ref: ref.ref, commitSha: commitSha.value });
    }
  }
  return candidates;
}

// Find the exact semantic version tag that this tag maps to.
//
// We need an exact tag because that's the only accepted input
// to GitHub's getReleaseByTag endpoint.
export async function findExactSemanticVersionTag(
  octokit: Octokit,
  slug: RepositorySlug,
  target: SemanticVersion,
): Promise<ExactSemanticVersion> {
  if (isExactSemanticVersion(target)) {
    return target;
  }

  const pointer = await octokit.rest.git.getRef({
    owner: slug.owner,
    repo: slug.repository,
    ref: `tags/${target}`,
  });
  const pointerSha = await peelToCommitSha(octokit, slug, pointer.data.object);
  if (isNone(pointerSha)) {
    throw new Error(
      `Expected tag ${target} in ${slug.owner}/${slug.repository} to point at a commit`,
    );
  }

  const candidates = await listTagCandidates(
    octokit,
    slug,
    exactTagPrefix(target),
  );
  const exactTag = selectExactTagForCommit(candidates, pointerSha.value);
  if (isNone(exactTag)) {
    throw new Error(
      `Expected to find an exact semantic version tag matching ${target} for ${slug.owner}/${slug.repository}`,
    );
  }

  return exactTag.value;
}

type ReleaseAssetMetadata = {
  binaryName: Option<string>;
  assetName: string;
  url: string;
};

/**
 * Type for GitHub release metadata required by our function
 */
export type ReleaseMetadataResponse = {
  data: {
    assets: Array<{
      label?: string | null;
      name?: string;
      url: string;
      // Other fields may exist but we don't use them
    }>;
  };
};

/**
 * Extract matching asset metadata from release assets based on target platform format
 */
export function findMatchingReleaseAssetMetadata(
  releaseMetadata: ReleaseMetadataResponse,
  slug: RepositorySlug,
  binaryName: Option<BinaryName>,
  tag: ExactSemanticVersion,
  targetTriple: TargetTriple,
  targetDuple: TargetDuple,
): ReleaseAssetMetadata {
  // When the binary name is provided, look for matching binary with target triple or target duple
  if (isSome(binaryName)) {
    const targetLabelTraditional = `${binaryName.value}-${targetTriple}`;
    const targetLabelDuple = `${binaryName.value}-${targetDuple}`;

    const asset = releaseMetadata.data.assets.find((asset) => {
      // Check for label match
      if (typeof asset.label === "string") {
        if (
          asset.label === targetLabelTraditional ||
          asset.label === targetLabelDuple
        ) {
          return true;
        }
      }

      // Check for name match
      if (typeof asset.name === "string") {
        if (
          asset.name === targetLabelTraditional ||
          asset.name === targetLabelDuple
        ) {
          return true;
        }
      }

      return false;
    });

    if (asset === undefined) {
      throw new Error(
        `Expected to find asset in release ${slug.owner}/${slug.repository}@${tag} with label or name ${targetLabelTraditional} or ${targetLabelDuple}`,
      );
    }

    const assetName = asset.name ?? asset.label;
    if (assetName === undefined || assetName === null) {
      throw new Error(
        `Expected asset in release ${slug.owner}/${slug.repository}@${tag} to have a name or label`,
      );
    }

    return {
      binaryName: binaryName,
      assetName,
      url: asset.url,
    };
  }

  // When the binary name is not provided, support these use cases:
  // 1. There is only one binary uploaded to this release, a named binary.
  // 2. There is an asset label matching the target triple or target duple.
  // In both cases, we assume that's the binary the user meant.
  // If there is ambiguity, exit with an error.
  const matchingAssets = releaseMetadata.data.assets.filter((asset) => {
    // Check label match
    if (typeof asset.label === "string") {
      if (
        asset.label.endsWith(targetTriple) ||
        asset.label.endsWith(targetDuple)
      ) {
        return true;
      }
    }

    // Check name match
    if (typeof asset.name === "string") {
      if (
        asset.name.endsWith(targetTriple) ||
        asset.name.endsWith(targetDuple)
      ) {
        return true;
      }
    }

    return false;
  });
  if (matchingAssets.length === 0) {
    throw new Error(
      `Expected to find asset in release ${slug.owner}/${slug.repository}@${tag} with label or name ending in ${targetTriple} or ${targetDuple}`,
    );
  }
  if (matchingAssets.length > 1) {
    throw new Error(
      `Ambiguous targets: expected to find a single asset in release ${slug.owner}/${slug.repository}@${tag} matching target triple ${targetTriple} or target duple ${targetDuple}, but found ${matchingAssets.length}.

To resolve, specify the desired binary with the target format ${slug.owner}/${slug.repository}/<binary-name>@${tag}`,
    );
  }
  const asset = matchingAssets.shift()!;

  // Determine which field matched to use for stripping the target triple
  let matchField: string;
  if (
    typeof asset.label === "string" &&
    (asset.label.endsWith(targetTriple) || asset.label.endsWith(targetDuple))
  ) {
    matchField = asset.label;
  } else {
    matchField = asset.name!;
  }

  const targetName = stripTargetTriple(matchField);
  return {
    binaryName: targetName,
    assetName: asset.name ?? matchField,
    url: asset.url,
  };
}

export async function fetchReleaseMetadata(
  octokit: Octokit,
  slug: RepositorySlug,
  tag: ExactSemanticVersion,
): Promise<ReleaseMetadataResponse> {
  return octokit.rest.repos.getReleaseByTag({
    owner: slug.owner,
    repo: slug.repository,
    tag,
  });
}
