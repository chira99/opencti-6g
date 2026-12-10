import { SSTIX_OBSERVATION_IDENTITY_FIELDS, SSTIX_RESOURCE_IDENTITY_FIELDS } from './sstix-constants';

// References inside SSTIX payloads.
//
// A payload names other objects by the ID they had when the producer sent them. The
// platform gives most objects another ID, so on export every such reference is written
// with the current ID of its target. The stored payload is never changed.
//
// This file holds no database access: it is imported by the STIX converter, which has
// none. The lookup that fills the map is in sstix-loader.ts.

// A string is a reference when it has the form of a STIX ID
const REFERENCE_PATTERN = /^[a-z][a-z0-9-]*--[0-9a-f-]{36}$/;
export const isSstixReference = (value: unknown): value is string => {
  return typeof value === 'string' && REFERENCE_PATTERN.test(value);
};

// The key that identifies a source record: its ID is computed from it (extension registry,
// identity.carrier_identity.e01_record)
const SSTIX_RECORD_KEY_FIELD = 'record_key';

// Properties whose value an ID is computed from. Nothing under such a property is rewritten,
// even when it has the form of an ID: the exported object would no longer agree with its own
// computed ID. These properties hold URIs, codes and free strings, not references.
export const SSTIX_IDENTITY_PROPERTIES: ReadonlySet<string> = new Set<string>([
  ...SSTIX_OBSERVATION_IDENTITY_FIELDS,
  ...SSTIX_RESOURCE_IDENTITY_FIELDS,
  SSTIX_RECORD_KEY_FIELD,
]);

// Every reference inside a payload, added to "found"
export const collectSstixReferences = (value: unknown, found: Set<string>): void => {
  if (Array.isArray(value)) {
    value.forEach((item) => collectSstixReferences(item, found));
  } else if (value !== null && typeof value === 'object') {
    Object.entries(value as Record<string, unknown>).forEach(([name, item]) => {
      if (!SSTIX_IDENTITY_PROPERTIES.has(name)) {
        collectSstixReferences(item, found);
      }
    });
  } else if (isSstixReference(value)) {
    found.add(value);
  }
};

// A copy of the payload in which every reference found in "refs" is replaced by its
// current ID. A reference that is not in "refs" stays as it is; property names never change.
export const applySstixReferences = <T>(value: T, refs: Record<string, string>): T => {
  if (Array.isArray(value)) {
    return value.map((item) => applySstixReferences(item, refs)) as T;
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    Object.entries(value as Record<string, unknown>).forEach(([name, item]) => {
      result[name] = SSTIX_IDENTITY_PROPERTIES.has(name) ? item : applySstixReferences(item, refs);
    });
    return result as T;
  }
  if (isSstixReference(value) && Object.prototype.hasOwnProperty.call(refs, value)) {
    return refs[value] as T;
  }
  return value;
};

// What the loader attaches to a loaded instance for the converter. It is kept under a
// symbol: it is not a stored attribute, and JSON has no symbols, so it cannot reach the
// index, a queue or a serialised event.
const SSTIX_EXPORT_DATA = Symbol('sstixExportData');

export interface SstixExportData {
  // Stored reference -> current standard ID of its target, for the targets the user may see
  refs: Record<string, string>;
  // Base64 of the stored file of an Artifact, when it was asked for and restored
  payloadBin?: string;
  // Standard IDs that the producer's part of a Note's links leaves out: set only on the
  // form before a link was added, when an event is built (sstix-event.ts)
  notListed?: string[];
}

export const setSstixExportData = (instance: object, data: SstixExportData): void => {
  (instance as Record<symbol, unknown>)[SSTIX_EXPORT_DATA] = data;
};

export const getSstixExportData = (instance: object): SstixExportData | undefined => {
  return (instance as Record<symbol, unknown>)[SSTIX_EXPORT_DATA] as SstixExportData | undefined;
};
