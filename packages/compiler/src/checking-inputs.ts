import { readdirSync, readFileSync, realpathSync, statSync, type Dirent } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { normalizeFilename as pathKey } from "./utils.ts";

/** A filesystem input read by the native TypeScript checking snapshot. */
export interface CapturedCheckingInput {
  /** Canonical absolute filename supplied to TypeScript. */
  readonly filename: string;
  /** Exact UTF-8 bytes returned to TypeScript for this snapshot. */
  readonly source: string;
  /** SHA-256 digest of `source`, prefixed with `sha256-`. */
  readonly digest: string;
}

const immutableInputLists = new WeakSet<readonly CapturedCheckingInput[]>();

/** @internal Only snapshot-created arrays of frozen, string-only rows can use identity comparison. */
export function isImmutableInputList(value: readonly CapturedCheckingInput[]): boolean {
  return immutableInputLists.has(value);
}

/**
 * Immutable-on-read filesystem state for the native TypeScript API.
 *
 * Virtual compiler files win over disk files. A disk file is captured on its first read,
 * and a missing path is remembered so a later filesystem mutation cannot change this snapshot.
 */
export class CheckingInputSnapshot {
  readonly #files: ReadonlyMap<string, string>;
  readonly #virtualPathByIdentity = new Map<string, string>();
  readonly #indexedVirtualPaths = new Set<string>();
  readonly #virtualDirectories = new Set<string>();
  readonly #identities = new Map<string, string>();
  readonly #captured = new Map<string, CapturedCheckingInput>();
  readonly #projectInputs: CapturedCheckingInput[] = [];
  readonly #missing = new Set<string>();
  readonly #readFiles = new Map<string, string | null | undefined>();
  readonly #fileExistence = new Map<string, boolean | undefined>();
  readonly #directoryExistence = new Map<string, boolean | undefined>();
  readonly #accessibleEntries = new Map<string, CheckingInputDirectoryObservation>();
  readonly #realpaths = new Map<string, string | undefined>();
  readonly #pathObservations = new Map<string, CheckingInputPathObservation>();
  #indexedVirtualSize = 0;
  #conflicts = false;
  #incompleteObservations = false;

  constructor(files: ReadonlyMap<string, string>) {
    this.#files = files;
    this.#indexVirtualPaths();
  }

  /** Whether later owned data contradicted an already returned callback result. */
  get hasConflicts(): boolean {
    return this.#conflicts;
  }

  /** @internal Whether a positive file check could not be paired with readable content. */
  get hasIncompleteObservations(): boolean {
    return this.#incompleteObservations;
  }

  /** Add a known disk-backed configuration that was loaded before the API host was created. */
  capture(filename: string, source: string): void {
    const canonical = resolve(filename);
    const key = this.#identity(canonical);

    if (this.#captured.has(key) || this.#missing.has(key)) return;

    const input = Object.freeze({ filename: canonical, source, digest: digest(source) });

    this.#captured.set(key, input);

    if (isCheckingInput(canonical)) this.#projectInputs.push(input);
  }

  /** Read one virtual or disk file without allowing a later disk reread. */
  readFile(filename: string): string | null | undefined {
    const canonical = resolve(filename);
    const lexicalKey = pathKey(canonical);

    const key = this.#identity(canonical);

    if (this.#readFiles.has(lexicalKey)) {
      const observed =
        this.#files.get(lexicalKey) ?? this.#virtualSource(key) ?? this.#captured.get(key)?.source;
      const previous = this.#readFiles.get(lexicalKey);

      if (observed !== undefined) {
        this.#observeFileRead(key, "present");

        if (observed !== previous) this.#conflicts = true;
      }

      return previous;
    }

    const lexicalVirtual = this.#files.get(lexicalKey);

    if (lexicalVirtual !== undefined) {
      if (this.#missing.has(key)) this.#conflicts = true;

      this.#readFiles.set(lexicalKey, lexicalVirtual);

      this.#observeFileRead(key, "present");

      return lexicalVirtual;
    }

    const identityVirtual = this.#virtualSource(key);

    if (identityVirtual !== undefined) {
      if (this.#missing.has(key)) this.#conflicts = true;

      this.#readFiles.set(lexicalKey, identityVirtual);

      this.#observeFileRead(key, "present");

      return identityVirtual;
    }

    const captured = this.#captured.get(key);

    if (captured) {
      this.#readFiles.set(lexicalKey, captured.source);

      this.#observeFileRead(key, "present");

      return captured.source;
    }

    if (this.#missing.has(key)) {
      const missing = isCheckingInput(canonical) ? null : undefined;
      this.#readFiles.set(lexicalKey, missing);

      this.#observeFileRead(key, "missing");

      return missing;
    }

    let source: string;

    try {
      source = readFileSync(canonical, "utf8");
    } catch (error) {
      if (isMissingPath(error)) {
        this.#missing.add(key);

        this.#observeFileRead(key, "missing");
      } else {
        this.#observeFileRead(key, "unavailable");
      }

      const unavailable = isMissingPath(error) && isCheckingInput(canonical) ? null : undefined;
      this.#readFiles.set(lexicalKey, unavailable);

      return unavailable;
    }

    this.capture(canonical, source);
    this.#readFiles.set(lexicalKey, source);

    this.#observeFileRead(key, "present");

    return source;
  }

  /** Check one virtual or disk file while preserving the first supported observation. */
  fileExists(filename: string): boolean | undefined {
    const canonical = resolve(filename);
    const lexicalKey = pathKey(canonical);
    const { key, observedMissing } = this.#lookupIdentity(canonical);

    if (this.#fileExistence.has(lexicalKey)) {
      const previous = this.#fileExistence.get(lexicalKey);
      const newlyAvailable =
        this.#files.has(lexicalKey) ||
        this.#virtualSource(key) !== undefined ||
        this.#captured.has(key);

      if (newlyAvailable && previous !== true) this.#conflicts = true;

      return previous;
    }

    if (this.#files.has(lexicalKey)) {
      if (this.#missing.has(key)) this.#conflicts = true;

      this.#fileExistence.set(lexicalKey, true);

      this.#observeFileExistence(key, true);

      return true;
    }

    if (this.#virtualSource(key) !== undefined || this.#captured.has(key)) {
      if (this.#missing.has(key)) this.#conflicts = true;

      this.#fileExistence.set(lexicalKey, true);

      this.#observeFileExistence(key, true);

      return true;
    }

    if (observedMissing && process.platform === "win32") this.#missing.add(key);

    if (this.#missing.has(key)) {
      this.#fileExistence.set(lexicalKey, false);

      this.#observeFileExistence(key, false);

      return false;
    }

    let exists: boolean;

    try {
      exists = statSync(canonical).isFile();
    } catch (error) {
      if (isMissingPath(error)) {
        this.#missing.add(key);
        exists = false;
      } else {
        this.#fileExistence.set(lexicalKey, undefined);

        return undefined;
      }
    }

    this.#fileExistence.set(lexicalKey, exists);

    this.#observeFileExistence(key, exists);

    if (exists) this.readFile(canonical);

    return exists;
  }

  /** Check one virtual or disk directory while preserving fallback for unsupported observations. */
  directoryExists(filename: string): boolean | undefined {
    const canonical = resolve(filename);
    const lexicalKey = pathKey(canonical);
    const key = this.#identity(canonical);

    if (this.#directoryExistence.has(lexicalKey)) {
      const previous = this.#directoryExistence.get(lexicalKey);

      if (this.#isVirtualDirectory(lexicalKey) && previous !== true) this.#conflicts = true;

      return previous;
    }

    if (this.#isVirtualDirectory(lexicalKey)) {
      if (this.#missing.has(key)) this.#conflicts = true;

      this.#directoryExistence.set(lexicalKey, true);

      this.#observeDirectoryExistence(key, true);

      return true;
    }

    try {
      const exists = statSync(canonical).isDirectory();

      if (exists && this.#missing.has(key)) this.#conflicts = true;

      this.#directoryExistence.set(lexicalKey, exists);

      this.#observeDirectoryExistence(key, exists);

      return exists;
    } catch (error) {
      if (isMissingPath(error)) {
        this.#missing.add(key);
        this.#directoryExistence.set(lexicalKey, false);

        this.#observeDirectoryExistence(key, false);

        return false;
      }

      this.#directoryExistence.set(lexicalKey, undefined);

      return undefined;
    }
  }

  /** List one directory from the observed disk and virtual entries, or delegate on an unknown result. */
  getAccessibleEntries(filename: string): CheckingInputDirectoryEntries | undefined {
    const canonical = resolve(filename);
    const lexicalKey = pathKey(canonical);
    const key = this.#identity(canonical);
    const virtualEntries = this.#virtualDirectoryEntries(canonical);

    if (
      this.#missing.has(key) &&
      (virtualEntries.files.length > 0 || virtualEntries.directories.length > 0)
    )
      this.#conflicts = true;

    if (this.#accessibleEntries.has(lexicalKey)) {
      const captured = this.#accessibleEntries.get(lexicalKey);

      if (captured?.kind === "captured") {
        const current = mergeDirectoryEntries(captured.entries, virtualEntries);

        if (!current || !sameDirectoryEntries(captured.entries, current)) this.#conflicts = true;

        return captured.entries;
      }

      if (virtualEntries.files.length > 0 || virtualEntries.directories.length > 0)
        this.#conflicts = true;

      return undefined;
    }

    try {
      const entries = readdirSync(canonical, { withFileTypes: true });
      const disk = classifyDirectoryEntries(canonical, entries);

      if (!disk) {
        this.#accessibleEntries.set(lexicalKey, { kind: "unsupported" });

        return undefined;
      }

      const merged = mergeDirectoryEntries(disk, virtualEntries);

      if (this.#missing.has(key)) this.#conflicts = true;

      this.#accessibleEntries.set(
        lexicalKey,
        merged ? { kind: "captured", entries: merged } : { kind: "unsupported" },
      );

      if (merged) this.#observeDirectoryEntries(key, "present");

      return merged;
    } catch (error) {
      if (isMissingPath(error) && this.#isVirtualDirectory(lexicalKey)) {
        if (this.#missing.has(key)) this.#conflicts = true;

        this.#accessibleEntries.set(lexicalKey, { kind: "captured", entries: virtualEntries });

        this.#observeDirectoryEntries(key, "present");

        return virtualEntries;
      }

      if (isMissingPath(error)) {
        if (hasPathErrorCode(error, "ENOENT")) this.#missing.add(key);

        this.#observeDirectoryEntries(key, "missing");
      }

      this.#accessibleEntries.set(
        lexicalKey,
        isMissingPath(error) ? { kind: "missing" } : { kind: "unsupported" },
      );

      return undefined;
    }
  }

  /** Return an observed disk path or a lexical fallback for a missing virtual-only path. */
  realpath(filename: string): string | undefined {
    const canonical = resolve(filename);
    const lexicalKey = pathKey(canonical);
    const key = this.#identity(canonical);
    const isVirtual = this.#files.has(lexicalKey) || this.#isVirtualDirectory(lexicalKey);

    if (this.#realpaths.has(lexicalKey)) {
      const previous = this.#realpaths.get(lexicalKey);

      if (isVirtual && previous === undefined) this.#conflicts = true;

      return previous;
    }

    try {
      const actual = realpathSync.native(canonical);

      if (this.#missing.has(key)) this.#conflicts = true;

      this.#realpaths.set(lexicalKey, actual);

      return actual;
    } catch (error) {
      if (isMissingPath(error)) {
        if (isVirtual) {
          if (this.#missing.has(key)) this.#conflicts = true;

          this.#realpaths.set(lexicalKey, canonical);

          return canonical;
        }

        this.#missing.add(key);
      }

      this.#realpaths.set(lexicalKey, undefined);

      return undefined;
    }
  }

  /** Project and dependency inputs in first-read order; pinned TypeScript toolchain files are omitted. */
  get captured(): readonly CapturedCheckingInput[] {
    const inputs = Object.freeze([...this.#projectInputs]);

    if (inputs.every((input) => typeof input.source === "string")) immutableInputLists.add(inputs);

    return inputs;
  }

  /** Verify an issued array contains exactly the rows captured by this snapshot owner. */
  ownsCaptured(value: readonly CapturedCheckingInput[]): boolean {
    if (!Array.isArray(value) || !Object.isFrozen(value)) return false;

    return (
      value.length === this.#projectInputs.length &&
      this.#projectInputs.every((input, index) => value[index] === input)
    );
  }

  #identity(filename: string): string {
    return this.#lookupIdentity(filename).key;
  }

  #lookupIdentity(filename: string): CheckingPathIdentity {
    const canonical = resolve(filename);
    const lexicalKey = pathKey(canonical);
    const observed = this.#identities.get(lexicalKey);

    if (observed !== undefined) return { key: observed, observedMissing: false };

    const identity = existingPathIdentity(canonical);

    this.#identities.set(lexicalKey, identity.key);

    return identity;
  }

  #pathObservation(identityKey: string): CheckingInputPathObservation {
    let observation = this.#pathObservations.get(identityKey);

    if (!observation) {
      observation = { fileReadUnavailable: false };
      this.#pathObservations.set(identityKey, observation);
    }

    return observation;
  }

  #observeFileExistence(identityKey: string, exists: boolean): void {
    const observation = this.#pathObservation(identityKey);

    if (observation.fileExists !== undefined && observation.fileExists !== exists)
      this.#conflicts = true;
    else observation.fileExists ??= exists;

    if (exists) {
      if (observation.fileRead === "missing") this.#conflicts = true;

      if (observation.fileReadUnavailable) this.#incompleteObservations = true;
    } else if (observation.fileRead === "present") this.#conflicts = true;
  }

  #observeFileRead(identityKey: string, result: "present" | "missing" | "unavailable"): void {
    const observation = this.#pathObservation(identityKey);

    if (result === "unavailable") {
      observation.fileReadUnavailable = true;

      if (observation.fileExists === true) this.#incompleteObservations = true;

      return;
    }

    if (observation.fileRead !== undefined && observation.fileRead !== result)
      this.#conflicts = true;
    else observation.fileRead ??= result;

    if (
      (observation.fileExists === true && result === "missing") ||
      (observation.fileExists === false && result === "present")
    )
      this.#conflicts = true;
  }

  #observeDirectoryExistence(identityKey: string, exists: boolean): void {
    const observation = this.#pathObservation(identityKey);

    if (observation.directoryExists !== undefined && observation.directoryExists !== exists)
      this.#conflicts = true;
    else observation.directoryExists ??= exists;

    if (
      (exists && observation.directoryEntries === "missing") ||
      (!exists && observation.directoryEntries === "present")
    )
      this.#conflicts = true;
  }

  #observeDirectoryEntries(identityKey: string, result: "present" | "missing"): void {
    const observation = this.#pathObservation(identityKey);

    if (observation.directoryEntries !== undefined && observation.directoryEntries !== result)
      this.#conflicts = true;
    else observation.directoryEntries ??= result;

    if (
      (observation.directoryExists === true && result === "missing") ||
      (observation.directoryExists === false && result === "present")
    )
      this.#conflicts = true;
  }

  #virtualSource(identityKey: string): string | undefined {
    this.#indexVirtualPaths();

    const knownPath = this.#virtualPathByIdentity.get(identityKey);
    const knownSource = knownPath === undefined ? undefined : this.#files.get(knownPath);

    return knownSource;
  }

  #indexVirtualPaths(): void {
    if (this.#files.size <= this.#indexedVirtualSize) return;

    // The checking host only appends virtual paths after snapshot construction.
    for (const filename of this.#files.keys()) {
      const lexicalKey = pathKey(resolve(filename));

      if (this.#indexedVirtualPaths.has(lexicalKey)) continue;

      this.#indexedVirtualPaths.add(lexicalKey);

      let directory = dirname(resolve(filename));

      while (true) {
        this.#virtualDirectories.add(pathKey(directory));

        const parent = dirname(directory);

        if (parent === directory) break;

        directory = parent;
      }

      const identity = this.#identity(filename);

      if (!this.#virtualPathByIdentity.has(identity))
        this.#virtualPathByIdentity.set(identity, lexicalKey);
    }

    this.#indexedVirtualSize = this.#files.size;
  }

  #isVirtualDirectory(lexicalKey: string): boolean {
    this.#indexVirtualPaths();

    return this.#virtualDirectories.has(lexicalKey);
  }

  #virtualDirectoryEntries(directory: string): CheckingInputDirectoryEntries {
    const files = new Map<string, string>();
    const directories = new Map<string, string>();

    for (const filename of this.#files.keys()) {
      const absolute = resolve(filename);
      const childPath = relative(directory, absolute);

      if (
        !childPath ||
        isAbsolute(childPath) ||
        childPath === ".." ||
        childPath.startsWith(`..${sep}`)
      )
        continue;

      const [name, ...rest] = childPath.split(sep);

      if (!name) continue;

      const key = pathKey(name);

      if (rest.length > 0) directories.set(key, name);
      else files.set(key, name);
    }

    return directoryEntries([...files.values()], [...directories.values()]);
  }
}

interface CheckingInputDirectoryEntries {
  readonly files: readonly string[];
  readonly directories: readonly string[];
}

interface CheckingInputPathObservation {
  fileExists?: boolean;
  fileRead?: "present" | "missing";
  fileReadUnavailable: boolean;
  directoryExists?: boolean;
  directoryEntries?: "present" | "missing";
}

type CheckingInputDirectoryObservation =
  | { readonly kind: "captured"; readonly entries: CheckingInputDirectoryEntries }
  | { readonly kind: "missing" | "unsupported" };

function directoryEntries(
  files: readonly string[],
  directories: readonly string[],
): CheckingInputDirectoryEntries {
  return Object.freeze({
    files: Object.freeze([...files]),
    directories: Object.freeze([...directories]),
  });
}

function classifyDirectoryEntries(
  directory: string,
  entries: readonly Dirent[],
): CheckingInputDirectoryEntries | undefined {
  const files: string[] = [];
  const directories: string[] = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      directories.push(entry.name);

      continue;
    }

    if (entry.isFile()) {
      files.push(entry.name);

      continue;
    }

    if (entry.isSymbolicLink()) {
      try {
        const target = statSync(join(directory, entry.name));

        if (target.isDirectory()) directories.push(entry.name);
        else if (target.isFile()) files.push(entry.name);
        else return undefined;
      } catch {
        return undefined;
      }

      continue;
    }

    return undefined;
  }

  return directoryEntries(files, directories);
}

function sameDirectoryEntries(
  left: CheckingInputDirectoryEntries,
  right: CheckingInputDirectoryEntries,
): boolean {
  return (
    left.files.length === right.files.length &&
    left.files.every((name, index) => name === right.files[index]) &&
    left.directories.length === right.directories.length &&
    left.directories.every((name, index) => name === right.directories[index])
  );
}

function mergeDirectoryEntries(
  disk: CheckingInputDirectoryEntries,
  virtual: CheckingInputDirectoryEntries,
): CheckingInputDirectoryEntries | undefined {
  const files = new Map(disk.files.map((name) => [pathKey(name), name]));
  const directories = new Map(disk.directories.map((name) => [pathKey(name), name]));

  for (const name of virtual.files) {
    const key = pathKey(name);

    if (directories.has(key)) return undefined;

    if (!files.has(key)) files.set(key, name);
  }

  for (const name of virtual.directories) {
    const key = pathKey(name);

    if (files.has(key)) return undefined;

    if (!directories.has(key)) directories.set(key, name);
  }

  return directoryEntries([...files.values()], [...directories.values()]);
}

function isMissingPath(error: unknown): boolean {
  return hasPathErrorCode(error, "ENOENT") || hasPathErrorCode(error, "ENOTDIR");
}

function hasPathErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

type CheckingPathIdentity = {
  readonly key: string;
  readonly observedMissing: boolean;
};

function existingPathIdentity(filename: string): CheckingPathIdentity {
  let current = filename;
  let observedMissing = false;
  const suffix: string[] = [];

  while (true) {
    try {
      const key = pathKey(resolve(realpathSync.native(current), ...suffix.reverse()));

      return { key, observedMissing };
    } catch (error) {
      if (current === filename) observedMissing = isMissingPath(error);

      const parent = dirname(current);

      if (parent === current) return { key: pathKey(filename), observedMissing };

      suffix.push(basename(current));
      current = parent;
    }
  }
}

function isCheckingInput(filename: string): boolean {
  const normalized = filename.replaceAll("\\", "/").toLowerCase();
  return (
    !normalized.includes("/node_modules/typescript/") &&
    !/\/node_modules\/@typescript\/typescript-[^/]+\//u.test(normalized)
  );
}

function digest(source: string): string {
  return `sha256-${createHash("sha256").update(source).digest("hex")}`;
}
