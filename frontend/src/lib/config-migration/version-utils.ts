/**
 * Configuration format version and semantic version utilities
 *
 * Semantic versioning comparison and validation utilities
 */

/**
 * Version of the configuration format the web app writes
 */
export const CURRENT_VERSION = "2.12.0";

/**
 * Parse semantic version string into components
 */
export function parseVersion(
  version: string
): { major: number; minor: number; patch: number } | null {
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null;

  return {
    major: parseInt(match[1] || "0", 10),
    minor: parseInt(match[2] || "0", 10),
    patch: parseInt(match[3] || "0", 10),
  };
}

/**
 * Check if version string is valid semantic version (X.Y.Z)
 */
export function isValidVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(version);
}

/**
 * Compare two semantic version strings
 *
 * @returns -1 if a < b, 0 if a === b, 1 if a > b
 */
export function compareVersions(a: string, b: string): number {
  const parsedA = parseVersion(a);
  const parsedB = parseVersion(b);

  if (!parsedA || !parsedB) {
    throw new Error(`Invalid version format: ${!parsedA ? a : b}`);
  }

  // Compare major version
  if (parsedA.major !== parsedB.major) {
    return parsedA.major - parsedB.major;
  }

  // Compare minor version
  if (parsedA.minor !== parsedB.minor) {
    return parsedA.minor - parsedB.minor;
  }

  // Compare patch version
  return parsedA.patch - parsedB.patch;
}
