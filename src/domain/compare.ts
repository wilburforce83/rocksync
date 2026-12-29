import type { ComparisonInput, ComparisonResult, FileEvidence } from "../shared/types";

type EvidenceMatch = "same" | "different" | "unknown";

function compareEvidence(a?: FileEvidence, b?: FileEvidence): EvidenceMatch {
  if (!a || !b) return "different";
  if (a.status !== "complete" || b.status !== "complete") return "unknown";
  if (!a.sha256 || !b.sha256) return "unknown";
  return a.sha256 === b.sha256 ? "same" : "different";
}

export function comparePath(relativePath: string, input: ComparisonInput): ComparisonResult {
  const { library: l, device: d, baseline: b, selected, managed } = input;
  const bytes = l?.bytes ?? d?.bytes ?? 0n;
  if (!l && !d) {
    if (b) {
      return {
        relativePath,
        status: "retain",
        reason:
          "This managed path is absent from both the library and device; no action is required.",
        bytes,
        requiresApproval: false,
      };
    }
    return {
      relativePath,
      status: "unknown",
      reason: "No evidence for this path.",
      bytes,
      requiresApproval: true,
    };
  }
  if ((l && l.status !== "complete") || (d && d.status !== "complete")) {
    return {
      relativePath,
      status: "unknown",
      reason: "The scan is incomplete or the file is unreadable.",
      bytes,
      requiresApproval: true,
    };
  }

  if (l && d) {
    const current = compareEvidence(l, d);
    if (current === "same") {
      const baselineMatch = b ? compareEvidence(l, b) : "unknown";
      if (managed && !b) {
        return {
          relativePath,
          status: "unknown",
          reason: "Managed ownership exists without a verified baseline.",
          bytes,
          requiresApproval: true,
        };
      }
      if (managed && baselineMatch === "unknown") {
        return {
          relativePath,
          status: "unknown",
          reason: "The managed baseline is incomplete or unreadable.",
          bytes,
          requiresApproval: true,
        };
      }
      if (managed && baselineMatch === "different") {
        return {
          relativePath,
          status: "conflict",
          reason: "The library and device changed together since the last verified baseline.",
          bytes,
          requiresApproval: true,
        };
      }
      if (!managed && selected && b && baselineMatch === "different") {
        return {
          relativePath,
          status: "collision",
          reason: "Matching files have a different unowned baseline; do not adopt silently.",
          bytes,
          requiresApproval: true,
        };
      }
      if (!managed && selected && b && baselineMatch === "unknown") {
        return {
          relativePath,
          status: "unknown",
          reason: "The existing baseline is incomplete or unreadable.",
          bytes,
          requiresApproval: true,
        };
      }
      if (selected && managed) {
        return {
          relativePath,
          status: "unchanged",
          reason: "Both verified files match the managed baseline.",
          bytes,
          requiresApproval: false,
        };
      }
      if (selected && !managed) {
        return {
          relativePath,
          status: "adopt",
          reason: "The device copy matches the library but is not managed yet.",
          bytes,
          requiresApproval: true,
        };
      }
      if (!selected && managed) {
        return {
          relativePath,
          status: "remove",
          reason: "This managed file is no longer selected for the device.",
          bytes,
          requiresApproval: true,
        };
      }
      return {
        relativePath,
        status: "retain",
        reason: "An unmanaged matching file is retained.",
        bytes,
        requiresApproval: false,
      };
    }

    if (!b) {
      return {
        relativePath,
        status: "collision",
        reason: "Both sides exist but no verified baseline explains their difference.",
        bytes,
        requiresApproval: true,
      };
    }

    const libraryChange = compareEvidence(l, b);
    const deviceChange = compareEvidence(d, b);
    if (libraryChange === "same" && deviceChange === "different") {
      return {
        relativePath,
        status: "conflict",
        reason: "The device changed since the last verified baseline.",
        bytes,
        requiresApproval: true,
      };
    }
    if (libraryChange === "different" && deviceChange === "same") {
      return selected
        ? {
            relativePath,
            status: "update",
            reason: "The library changed and the device still matches the baseline.",
            bytes,
            requiresApproval: true,
          }
        : {
            relativePath,
            status: "retain",
            reason: "The library changed, but this path is not selected.",
            bytes,
            requiresApproval: false,
          };
    }
    return {
      relativePath,
      status: "conflict",
      reason: "The library and device changed independently.",
      bytes,
      requiresApproval: true,
    };
  }

  if (l && !d) {
    if (selected) {
      return b
        ? {
            relativePath,
            status: "restore",
            reason: "The managed device copy is missing; restore requires review.",
            bytes,
            requiresApproval: true,
          }
        : {
            relativePath,
            status: "add",
            reason: "Selected library file has a vacant device path.",
            bytes,
            requiresApproval: true,
          };
    }
    return {
      relativePath,
      status: "retain",
      reason: "The library file is not selected for this device.",
      bytes,
      requiresApproval: false,
    };
  }

  if (b) {
    return {
      relativePath,
      status: "library-missing",
      reason: "The library copy is missing; do not infer a deletion.",
      bytes,
      requiresApproval: true,
    };
  }
  return {
    relativePath,
    status: "device-only",
    reason: "The device file is not present in the library evidence.",
    bytes,
    requiresApproval: false,
  };
}
