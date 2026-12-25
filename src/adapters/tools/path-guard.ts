import { lstat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

import type { TaskBudgets, TaskPolicySnapshot } from "../../domain/index.js";

import { toolError } from "./errors.js";

export type PathAccess = "read" | "write";

export interface GuardedPath {
  absolutePath: string;
  relativePath: string;
  exists: boolean;
}

function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * Folds a path for deny-list comparison. Default macOS and Windows filesystems
 * ignore case, and macOS also ignores Unicode normalization form. Upper-casing
 * first folds characters such as U+017F that lower-casing alone leaves intact.
 */
function foldPath(path: string): string {
  return path
    .replaceAll("\\", "/")
    .normalize("NFD")
    .toUpperCase()
    .toLowerCase()
    .normalize("NFD");
}

async function metadata(
  path: string,
): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export class PathGuard {
  readonly #policy: TaskPolicySnapshot;
  readonly #budgets: TaskBudgets;

  constructor(policy: TaskPolicySnapshot, budgets: TaskBudgets) {
    this.#policy = policy;
    this.#budgets = budgets;
  }

  get maxFileBytes(): number {
    return this.#budgets.maxFileBytes;
  }

  async resolve(
    workspaceRoot: string,
    requestedPath: string,
    access: PathAccess,
    options: { allowDirectory?: boolean; allowMissing?: boolean } = {},
  ): Promise<GuardedPath> {
    const relativePath = this.#validateLexicalPath(requestedPath);
    this.#validatePolicy(relativePath, access);

    if (!isAbsolute(workspaceRoot)) {
      throw toolError("invalid_input", "Workspace root must be absolute");
    }
    const root = resolve(workspaceRoot);
    const rootMetadata = await metadata(root);
    if (!rootMetadata?.isDirectory()) {
      throw toolError("tool_error", "Workspace root is not a directory");
    }
    if (rootMetadata.isSymbolicLink()) {
      throw toolError(
        "policy_denied",
        "Workspace root must not be a symbolic link",
      );
    }

    const absolutePath = resolve(root, relativePath);
    const fromRoot = relative(root, absolutePath);
    if (
      fromRoot === ".." ||
      fromRoot.startsWith(`..${sep}`) ||
      isAbsolute(fromRoot)
    ) {
      throw toolError("policy_denied", "Path escapes the workspace", {
        path: requestedPath,
      });
    }

    let current = root;
    const segments = relativePath.split("/");
    let destinationMetadata: Awaited<ReturnType<typeof lstat>> | null = null;
    for (const [index, segment] of segments.entries()) {
      current = resolve(current, segment);
      const entry = await metadata(current);
      if (entry === null) {
        if (index !== segments.length - 1 || options.allowMissing !== true) {
          throw toolError("invalid_input", "Path does not exist", {
            path: relativePath,
          });
        }
        break;
      }
      if (entry.isSymbolicLink()) {
        throw toolError("policy_denied", "Symbolic links are not allowed", {
          path: segments.slice(0, index + 1).join("/"),
        });
      }
      if (index < segments.length - 1 && !entry.isDirectory()) {
        throw toolError("invalid_input", "Path parent is not a directory", {
          path: segments.slice(0, index + 1).join("/"),
        });
      }
      if (index === segments.length - 1) destinationMetadata = entry;
    }

    if (
      destinationMetadata !== null &&
      !destinationMetadata.isFile() &&
      !(options.allowDirectory === true && destinationMetadata.isDirectory())
    ) {
      throw toolError("policy_denied", "Only regular files are allowed", {
        path: relativePath,
      });
    }

    return {
      absolutePath,
      relativePath,
      exists: destinationMetadata !== null,
    };
  }

  assertWritableExtension(path: string): void {
    const extension = extname(path);
    if (!this.#policy.writableExtensions.includes(extension)) {
      throw toolError("policy_denied", "File extension is not writable", {
        path,
        extension,
      });
    }
  }

  isDenied(path: string): boolean {
    const folded = foldPath(path);
    return (
      folded.split("/").some((segment) => segment === ".git") ||
      this.#policy.deniedPaths.some((prefix) =>
        matchesPrefix(folded, foldPath(prefix)),
      )
    );
  }

  isReadable(path: string): boolean {
    const normalized = path.replaceAll("\\", "/");
    return (
      !this.isDenied(normalized) &&
      this.#policy.readablePaths.some((prefix) =>
        matchesPrefix(normalized, prefix.replaceAll("\\", "/")),
      )
    );
  }

  #validateLexicalPath(path: string): string {
    if (
      path.length === 0 ||
      path.length > 4_096 ||
      path.includes("\0") ||
      isAbsolute(path) ||
      path.startsWith("\\") ||
      /^[A-Za-z]:[\\/]/.test(path)
    ) {
      throw toolError("invalid_input", "Path must be workspace-relative", {
        path,
      });
    }
    const normalized = path.replaceAll("\\", "/");
    const segments = normalized.split("/");
    if (
      segments.some(
        (segment) => segment === "" || segment === "." || segment === "..",
      )
    ) {
      throw toolError("policy_denied", "Path traversal is not allowed", {
        path,
      });
    }
    return normalized;
  }

  #validatePolicy(path: string, access: PathAccess): void {
    if (this.isDenied(path)) {
      throw toolError("policy_denied", "Path is denied by task policy", {
        path,
      });
    }
    const prefixes = (
      access === "read"
        ? this.#policy.readablePaths
        : this.#policy.writablePaths
    ).map((prefix) => prefix.replaceAll("\\", "/"));
    if (!prefixes.some((prefix) => matchesPrefix(path, prefix))) {
      throw toolError(
        "policy_denied",
        `Path is not ${access}able by task policy`,
        {
          path,
        },
      );
    }
  }
}
