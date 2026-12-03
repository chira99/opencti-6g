import { v5 as uuidv5 } from 'uuid';
import registry from './schemas/extension-registry.json';
import { canonicalJson } from './sstix-canonical';
import { SSTIX_CARRIER_NAMESPACE, SSTIX_RESOURCE_IDENTITY_FIELDS } from './sstix-constants';

// E02: scoped resource identifiers on an infrastructure or an identity.
// Pure functions only: identity (rule V03 of the model), derived attributes and the
// merge of two descriptions of the same resource. No database access here.

export interface SstixScopedIdentifier {
  identifier_kind: string;
  identifier_value: string;
  namespace?: string;
  scope_type?: string;
  scope_contexts?: unknown;
  temporary?: string;
  [key: string]: unknown;
}

export interface SstixE02Payload {
  extension_type: string;
  asset_kind: string;
  scoped_identifiers: SstixScopedIdentifier[];
  [key: string]: unknown;
}

export interface SstixE02Conflict {
  field: string;
  stored: unknown;
  incoming: unknown;
}

export interface SstixE02MergeResult {
  payload: SstixE02Payload;
  changed: boolean;
  conflicts: SstixE02Conflict[]; // fields outside scoped_identifiers where the stored value was kept
  added: number; // identifiers that the stored payload did not have
  replaced: number; // identifiers whose stored entry was replaced by the incoming one
}

const SCOPED_IDENTIFIERS = 'scoped_identifiers';
const ELIGIBLE_TEMPORARY: string = registry.identity.carrier_identity.e02_resource.eligible.temporary;
const NOT_ELIGIBLE_SCOPE_TYPE: string = registry.identity.carrier_identity.e02_resource.eligible.scope_type_not;

// The properties of one scoped identifier that identify a resource, as one object.
// A property that the identifier does not have is left out, as the model specifies.
export const identifierIdentityInput = (identifier: SstixScopedIdentifier): Record<string, unknown> => {
  const input: Record<string, unknown> = {};
  SSTIX_RESOURCE_IDENTITY_FIELDS.forEach((field) => {
    if (field in identifier) {
      input[field] = identifier[field];
    }
  });
  return input;
};

// Canonical JSON of the identity input: the key that says "same identifier"
export const identifierIdentityKey = (identifier: SstixScopedIdentifier): string => {
  return canonicalJson(identifierIdentityInput(identifier));
};

// Only an identifier that is not temporary and has a known scope may identify a resource
export const isEligibleIdentifier = (identifier: SstixScopedIdentifier): boolean => {
  return identifier.temporary === ELIGIBLE_TEMPORARY
    && identifier.scope_type !== undefined
    && identifier.scope_type !== null
    && identifier.scope_type !== NOT_ELIGIBLE_SCOPE_TYPE;
};

const compareText = (left: string, right: string): number => {
  if (left < right) return -1;
  return left > right ? 1 : 0;
};

// One computed ID per eligible identifier: <stix type>--UUIDv5(carrier namespace, identity key).
// The list is ordered by identity key, so the first entry is the same whatever order
// the identifiers arrived in. It is the main ID of a resource created from this payload.
export const computeResourceIds = (stixType: string, payload: SstixE02Payload): string[] => {
  const keys = (payload.scoped_identifiers ?? [])
    .filter((identifier) => isEligibleIdentifier(identifier))
    .map((identifier) => identifierIdentityKey(identifier))
    .sort(compareText);
  return [...new Set(keys)].map((key) => `${stixType}--${uuidv5(key, SSTIX_CARRIER_NAMESPACE)}`);
};

// Scalar attributes derived from the payload, for search and filters. Never used to rebuild it.
export const deriveE02Attributes = (payload: SstixE02Payload) => {
  const identifiers = payload.scoped_identifiers ?? [];
  return {
    x_sstix_asset_kind: payload.asset_kind,
    x_sstix_identifier_values: [...new Set(identifiers.map((identifier) => identifier.identifier_value))],
    x_sstix_identifier_kinds: [...new Set(identifiers.map((identifier) => identifier.identifier_kind))],
  };
};

// An incoming description in which every part that is the same as the stored one, by the
// given comparison, is written as the stored part. The comparison is "equal after
// references are resolved" (sstix-same-version.ts), so a property or an identifier that
// differs from the stored one only in how its references are written is not taken for a
// change by the merge below. A part without a stored counterpart is left as it is.
export const alignE02Payload = (stored: SstixE02Payload, incoming: SstixE02Payload, isSame: (left: unknown, right: unknown) => boolean): SstixE02Payload => {
  const aligned: SstixE02Payload = { ...incoming };
  Object.keys(incoming).filter((field) => field !== SCOPED_IDENTIFIERS && field in stored).forEach((field) => {
    if (isSame(stored[field], incoming[field])) {
      aligned[field] = stored[field];
    }
  });
  if (Array.isArray(incoming.scoped_identifiers)) {
    const storedByKey = new Map<string, SstixScopedIdentifier>();
    (stored.scoped_identifiers ?? []).forEach((identifier) => storedByKey.set(identifierIdentityKey(identifier), identifier));
    aligned.scoped_identifiers = incoming.scoped_identifiers.map((identifier) => {
      const counterpart = storedByKey.get(identifierIdentityKey(identifier));
      return counterpart !== undefined && isSame(counterpart, identifier) ? counterpart : identifier;
    });
  }
  return aligned;
};

// Merge an incoming description of a resource into the stored one.
// - scoped_identifiers: union on the identity key. A stored identifier is never removed.
//   An incoming entry replaces the stored entry with the same key only when
//   replaceExisting is true (the incoming version is not older and may be applied).
// - every other property: the stored value is kept. A different incoming value is not
//   applied; it is returned as a conflict for the caller to report. A property that the
//   stored payload does not have is taken from the incoming one.
// After a merge the payload does not say which producer supplied which identifier.
export const mergeE02Payloads = (stored: SstixE02Payload, incoming: SstixE02Payload, replaceExisting: boolean): SstixE02MergeResult => {
  const conflicts: SstixE02Conflict[] = [];
  const merged: SstixE02Payload = { ...stored };
  Object.keys(incoming).filter((field) => field !== SCOPED_IDENTIFIERS).forEach((field) => {
    if (!(field in stored)) {
      merged[field] = incoming[field];
    } else if (canonicalJson(stored[field]) !== canonicalJson(incoming[field])) {
      conflicts.push({ field, stored: stored[field], incoming: incoming[field] });
    }
  });
  const identifiers = [...(stored.scoped_identifiers ?? [])];
  const positions = new Map<string, number>();
  identifiers.forEach((identifier, index) => positions.set(identifierIdentityKey(identifier), index));
  let added = 0;
  let replaced = 0;
  (incoming.scoped_identifiers ?? []).forEach((identifier) => {
    const key = identifierIdentityKey(identifier);
    const position = positions.get(key);
    if (position === undefined) {
      positions.set(key, identifiers.length);
      identifiers.push(identifier);
      added += 1;
    } else if (replaceExisting && canonicalJson(identifiers[position]) !== canonicalJson(identifier)) {
      identifiers[position] = identifier;
      replaced += 1;
    }
  });
  merged.scoped_identifiers = identifiers;
  return { payload: merged, changed: canonicalJson(merged) !== canonicalJson(stored), conflicts, added, replaced };
};
