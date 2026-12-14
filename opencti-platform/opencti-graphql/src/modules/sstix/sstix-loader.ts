import { createHash } from 'node:crypto';
import nconf, { isFeatureEnabled, logApp, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { elFindByIds } from '../../database/engine';
import { getFileContent, getFileSize } from '../../database/raw-file-storage';
import { ENTITY_HASHED_OBSERVABLE_ARTIFACT } from '../../schema/stixCyberObservable';
import type { AuthContext, AuthUser } from '../../types/user';
import { isBypassUser } from '../../utils/access';
import { hasValue, SSTIX_E01_ATTRIBUTE, SSTIX_E02_ATTRIBUTE, SSTIX_E03_ATTRIBUTE, SSTIX_OBJECT_REFS_ATTRIBUTE } from './sstix-names';
import { collectSstixReferences, isSstixReference, setSstixExportData, type SstixExportData } from './sstix-references';

// What an SSTIX export needs and the synchronous STIX converter cannot fetch. Called by
// the loader (loadElementsWithDependencies) on the instances it has just built, so every
// output that goes through the loader gets the same data. Nothing is stored or changed.
//
// 1. References. Each reference inside a stored SSTIX payload, and each entry of the
//    object_refs a Note's producer sent, is looked up by any ID the platform knows for an
//    object, with the rights of the requesting user. The instance gets a map from the
//    stored reference to the current standard ID of its target.
// 2. Artifact bytes, only when the load asks for them (the exchange bundle does): the
//    stored file of an Artifact is read back as payload_bin, under a size cap.

// The option a load sets to get the bytes of Artifacts. Every other load leaves the file
// store alone: the loader also serves updates, deletions, rules and tasks.
export const SSTIX_LOAD_ARTIFACT_PAYLOAD = 'sstixArtifactPayload';

// Cap on the size of a restored payload, in bytes of the file (not of its base64 text)
export const SSTIX_ARTIFACT_PAYLOAD_DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const SSTIX_ARTIFACT_PAYLOAD_CONF = 'sstix:artifact_payload_max_bytes';
// Files of one Artifact that are tried, in stored order
const SSTIX_ARTIFACT_MAX_FILES = 3;
const SHA_256 = 'SHA-256';

export const sstixArtifactPayloadMaxBytes = (): number => {
  const configured = Number(nconf.get(SSTIX_ARTIFACT_PAYLOAD_CONF));
  return Number.isFinite(configured) && configured >= 0 && hasValue(nconf.get(SSTIX_ARTIFACT_PAYLOAD_CONF))
    ? configured
    : SSTIX_ARTIFACT_PAYLOAD_DEFAULT_MAX_BYTES;
};

type LoadedInstance = Record<string, any>;

const PAYLOAD_ATTRIBUTES = [SSTIX_E01_ATTRIBUTE, SSTIX_E02_ATTRIBUTE, SSTIX_E03_ATTRIBUTE];

// The references of one instance: inside its payload, and in the received object_refs
export const sstixReferencesOf = (instance: LoadedInstance): Set<string> => {
  const found = new Set<string>();
  PAYLOAD_ATTRIBUTES.forEach((attribute) => {
    const stored = instance[attribute];
    if (typeof stored === 'string' && stored.length > 0) {
      collectSstixReferences(JSON.parse(stored), found);
    }
  });
  const received = instance[SSTIX_OBJECT_REFS_ATTRIBUTE];
  if (hasValue(instance[SSTIX_E01_ATTRIBUTE]) && Array.isArray(received)) {
    received.filter((entry) => isSstixReference(entry)).forEach((entry) => found.add(entry));
  }
  return found;
};

// Stored reference -> current standard ID, for the references that have exactly one target
export const resolveSstixReferences = async (context: AuthContext, user: AuthUser, references: string[]): Promise<Record<string, string>> => {
  if (references.length === 0) {
    return {};
  }
  const wanted = new Set(references);
  const targets = await elFindByIds(context, user, references, {
    baseData: true,
    baseFields: ['x_opencti_stix_ids'],
  }) as unknown as LoadedInstance[];
  const candidates = new Map<string, Set<string>>();
  targets.forEach((target) => {
    [target.standard_id, ...(target.x_opencti_stix_ids ?? [])].filter((id) => wanted.has(id)).forEach((id) => {
      candidates.set(id, (candidates.get(id) ?? new Set<string>()).add(target.standard_id));
    });
  });
  const refs: Record<string, string> = {};
  candidates.forEach((standardIds, reference) => {
    if (standardIds.size === 1) {
      [refs[reference]] = [...standardIds];
    } else {
      // Two stored objects know this ID: the reference is emitted as it was stored
      logApp.warn('[SSTIX] A payload reference matches several objects and is not rewritten', { reference, matches: [...standardIds] });
    }
  });
  return refs;
};

const userMaySeeFile = (user: AuthUser, file: { file_markings?: string[] }): boolean => {
  const markings = file.file_markings ?? [];
  if (markings.length === 0 || isBypassUser(user)) {
    return true;
  }
  const allowed = new Set((user.allowed_marking ?? []).map((marking) => marking.internal_id));
  return markings.every((marking) => allowed.has(marking));
};

type ArtifactFile = { id: string; file_markings?: string[] };

const artifactSha256 = (instance: LoadedInstance): string | undefined => {
  return hasValue(instance.hashes?.[SHA_256]) ? String(instance.hashes[SHA_256]).toLowerCase() : undefined;
};

// The files of an Artifact that can become its payload_bin, in stored order; none when the
// Artifact has a url or a stored payload_bin, or has no SHA-256 and not exactly one file
const artifactPayloadFiles = (user: AuthUser, instance: LoadedInstance): ArtifactFile[] => {
  if (instance.entity_type !== ENTITY_HASHED_OBSERVABLE_ARTIFACT || hasValue(instance.url) || hasValue(instance.payload_bin)) {
    return [];
  }
  const files: ArtifactFile[] = (instance.x_opencti_files ?? []).filter((file: ArtifactFile) => userMaySeeFile(user, file));
  return artifactSha256(instance) === undefined && files.length !== 1 ? [] : files;
};

// The size in bytes of the first file restoreSstixArtifactPayload would try, asked from the
// file store without reading the file. Undefined when there is none or it cannot be asked.
// A TAXII page uses it to stay within its budget of file bytes (sstix-taxii-page.ts).
export const sstixArtifactFileSize = async (user: AuthUser, instance: LoadedInstance): Promise<number | undefined> => {
  const [file] = artifactPayloadFiles(user, instance);
  if (file === undefined) {
    return undefined;
  }
  try {
    return await getFileSize(user, file.id);
  } catch (err) {
    logApp.warn('[SSTIX] The size of the file of an Artifact could not be read', { id: instance.internal_id, file: file.id, cause: err });
    return undefined;
  }
};

// payload_bin of an Artifact from its stored file, when all of these hold:
// - the Artifact has neither a url nor a stored payload_bin;
// - the file is no larger than the cap (asked from the file store before any byte is read);
// - the SHA-256 of the bytes equals the Artifact's SHA-256; an Artifact without a SHA-256
//   has exactly one file.
// Otherwise undefined, and the Artifact is exported as the platform exports it.
export const restoreSstixArtifactPayload = async (user: AuthUser, instance: LoadedInstance, maxBytes: number): Promise<string | undefined> => {
  const files = artifactPayloadFiles(user, instance);
  const expected = artifactSha256(instance);
  if (files.length === 0) {
    return undefined;
  }
  for (let index = 0; index < Math.min(files.length, SSTIX_ARTIFACT_MAX_FILES); index += 1) {
    const file = files[index];
    try {
      const size = await getFileSize(user, file.id);
      if (size !== undefined && size <= maxBytes) {
        const base64 = await getFileContent(file.id, 'base64');
        if (base64 !== undefined && base64.length > 0) {
          const digest = createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');
          if (expected === undefined || digest === expected) {
            return base64;
          }
        }
      }
    } catch (err) {
      logApp.warn('[SSTIX] The file of an Artifact could not be read for its payload', { id: instance.internal_id, file: file.id, cause: err });
    }
  }
  return undefined;
};

export const attachSstixExportData = async (
  context: AuthContext,
  user: AuthUser,
  instances: LoadedInstance[],
  opts: Record<string, unknown> = {},
): Promise<void> => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG) || instances.length === 0) {
    return;
  }
  try {
    await attachExportData(context, user, instances, opts);
  } catch (err) {
    // The load itself must not fail: without the data the objects are exported with their
    // references as stored and without restored bytes, which is the defined fallback
    logApp.warn('[SSTIX] Export data could not be prepared; references are emitted as stored', { cause: err });
  }
};

const attachExportData = async (context: AuthContext, user: AuthUser, instances: LoadedInstance[], opts: Record<string, unknown>): Promise<void> => {
  const data = new Map<LoadedInstance, SstixExportData>();
  // 1. References
  const perInstance = new Map<LoadedInstance, Set<string>>();
  const all = new Set<string>();
  instances.forEach((instance) => {
    const references = sstixReferencesOf(instance);
    if (references.size > 0 || PAYLOAD_ATTRIBUTES.some((attribute) => hasValue(instance[attribute]))) {
      perInstance.set(instance, references);
      references.forEach((reference) => all.add(reference));
    }
  });
  if (perInstance.size > 0) {
    const resolved = await resolveSstixReferences(context, user, [...all]);
    perInstance.forEach((references, instance) => {
      const refs: Record<string, string> = {};
      references.forEach((reference) => {
        if (Object.prototype.hasOwnProperty.call(resolved, reference)) {
          refs[reference] = resolved[reference];
        }
      });
      data.set(instance, { refs });
    });
  }
  // 2. Artifact bytes, when asked for
  if (opts[SSTIX_LOAD_ARTIFACT_PAYLOAD] === true) {
    const maxBytes = sstixArtifactPayloadMaxBytes();
    for (let index = 0; index < instances.length; index += 1) {
      const instance = instances[index];
      if (instance.entity_type === ENTITY_HASHED_OBSERVABLE_ARTIFACT) {
        const payloadBin = await restoreSstixArtifactPayload(user, instance, maxBytes);
        if (payloadBin !== undefined) {
          data.set(instance, { ...(data.get(instance) ?? { refs: {} }), payloadBin });
        }
      }
    }
  }
  data.forEach((value, instance) => setSstixExportData(instance, value));
};
