import { v5 as uuidv5, validate as uuidValidate, version as uuidVersion } from 'uuid';
import { canonicalJson } from './sstix-canonical';
import { SSTIX_CARRIER_NAMESPACE } from './sstix-constants';

// E01: a source record or an assessment carried by a note.
// Pure functions only: kind, identity (extension-registry.json, identity.carrier_identity,
// e01_record and e01_assertion) and derived attributes. No database access here.

export type SstixE01Kind = 'record' | 'assertion';

export interface SstixE01Record {
  record_key: Record<string, unknown>;
  evidence_kind: string;
  [key: string]: unknown;
}

export interface SstixE01Assertion {
  assertion_kind: string;
  [key: string]: unknown;
}

export interface SstixE01Payload {
  extension_type: string;
  record?: SstixE01Record;
  assertion?: SstixE01Assertion;
  [key: string]: unknown;
}

// Properties of the note that the identity recipes use, exactly as the producer sent
// them: before any reference is resolved, dropped or rewritten by the import.
export interface SstixNoteReceived {
  created_by_ref?: string | null;
  content?: string | null;
  object_refs?: string[] | null;
}

const NOTE_ID_PREFIX = 'note--';
const UUID_VERSION_NAME_BASED = 5;

const isPresent = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

// A payload holds exactly one of "record" and "assertion" (checked by the JSON Schema)
export const e01KindOf = (payload: SstixE01Payload): SstixE01Kind => {
  return payload.record !== undefined ? 'record' : 'assertion';
};

// The object that is hashed.
// - source record: created_by_ref and the record key
// - assessment: created_by_ref, content, object_refs and the whole extension object
// created_by_ref is left out when the note has none, as the model specifies.
export const noteIdentityInput = (payload: SstixE01Payload, received: SstixNoteReceived): Record<string, unknown> => {
  const input: Record<string, unknown> = {};
  if (isPresent(received.created_by_ref)) {
    input.created_by_ref = received.created_by_ref;
  }
  if (e01KindOf(payload) === 'record') {
    input.record_key = payload.record?.record_key;
    return input;
  }
  input.content = received.content ?? '';
  input.object_refs = received.object_refs ?? [];
  input.extension = payload;
  return input;
};

// note--UUIDv5(carrier namespace, canonical JSON of the identity input)
export const computeNoteId = (payload: SstixE01Payload, received: SstixNoteReceived): string => {
  return `${NOTE_ID_PREFIX}${uuidv5(canonicalJson(noteIdentityInput(payload, received)), SSTIX_CARRIER_NAMESPACE)}`;
};

// A note ID with a name-based UUID was fixed by its producer, or by the platform that
// first stored the note. The hash cannot be recomputed from an exported note, because an
// export rewrites created_by_ref and object_refs, so such an ID is kept as it is.
export const isFixedNoteId = (id: unknown): boolean => {
  if (typeof id !== 'string' || !id.startsWith(NOTE_ID_PREFIX)) {
    return false;
  }
  const uuid = id.substring(NOTE_ID_PREFIX.length);
  return uuidValidate(uuid) && uuidVersion(uuid) === UUID_VERSION_NAME_BASED;
};

// Two source records are the same record when their record keys are equal
export const sameRecordKey = (left: SstixE01Payload, right: SstixE01Payload): boolean => {
  return canonicalJson(left.record?.record_key ?? null) === canonicalJson(right.record?.record_key ?? null);
};

// Scalar attributes derived from the payload, for search and filters. Never used to rebuild it.
// A value that the payload does not have is left out.
export const deriveE01Attributes = (payload: SstixE01Payload): Record<string, string> => {
  const kind = e01KindOf(payload);
  const derived: Record<string, string> = { x_sstix_e01_kind: kind };
  if (kind === 'record') {
    const recordKey = payload.record?.record_key ?? {};
    if (isPresent(payload.record?.evidence_kind)) {
      derived.x_sstix_evidence_kind = String(payload.record?.evidence_kind);
    }
    if (isPresent(recordKey.source_namespace)) {
      derived.x_sstix_source_namespace = String(recordKey.source_namespace);
    }
    if (isPresent(recordKey.record_locator)) {
      derived.x_sstix_record_locator = String(recordKey.record_locator);
    }
  } else if (isPresent(payload.assertion?.assertion_kind)) {
    derived.x_sstix_assertion_kind = String(payload.assertion?.assertion_kind);
  }
  return derived;
};
