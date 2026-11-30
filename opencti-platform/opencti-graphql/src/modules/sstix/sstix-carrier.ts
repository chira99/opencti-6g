import { v4 as uuidv4 } from 'uuid';
import { isFeatureEnabled, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { error, FunctionalError, UnsupportedError } from '../../config/errors';
import {
  ENTITY_TYPE_CONTAINER_NOTE,
  ENTITY_TYPE_IDENTITY_INDIVIDUAL,
  ENTITY_TYPE_IDENTITY_SECTOR,
  ENTITY_TYPE_IDENTITY_SYSTEM,
  ENTITY_TYPE_INFRASTRUCTURE,
} from '../../schema/stixDomainObject';
import type { AuthContext, AuthUser } from '../../types/user';
import { ENTITY_TYPE_IDENTITY_ORGANIZATION } from '../organization/organization-types';
import { canonicalJson } from './sstix-canonical';
import { computeResourceIds, deriveE02Attributes, mergeE02Payloads, type SstixE02Conflict, type SstixE02Payload } from './sstix-e02';
import {
  ENTITY_TYPE_SSTIX_OBSERVATION,
  hasValue,
  SSTIX_CREATED_BY_REF_ATTRIBUTE,
  SSTIX_E01_ATTRIBUTE,
  SSTIX_E02_ATTRIBUTE,
  SSTIX_E03_ATTRIBUTE,
  SSTIX_FIELD_CONFLICT,
  SSTIX_ID_ATTRIBUTE,
  SSTIX_NOTE_ID_CONFLICT,
  SSTIX_OBJECT_REFS_ATTRIBUTE,
  SSTIX_OBSERVATION_CONFLICT,
  SSTIX_PRODUCER_MODIFIED_ATTRIBUTE,
  SSTIX_RESOURCE_BINDING_CONFLICT,
  toTime,
} from './sstix-names';
import { assertNoteMatch, prepareNoteCreateInput, prepareNoteUpsertPatch } from './sstix-note';
import { assertObservationMatch, prepareObservationCreateInput, prepareObservationUpsertPatch } from './sstix-observation';
import { assertSstixPayload } from './sstix-validation';
import { reportSstixWorkMessage } from './sstix-work';

// Write path of SSTIX carriers: how an incoming payload becomes stored attributes and
// identifiers. E02 (infrastructure, identity) is handled here, E01 (note) in sstix-note.ts
// and E03 (the sstix-observation type) in sstix-observation.ts.
// Three entry points are called from the platform's own code:
//   prepareSstixCreateInput - on every creation, before the platform looks for an existing object
//   assertSstixSingleMatch  - when existing objects were found, before the platform merges anything
//   prepareSstixUpsertPatch - when the incoming object is applied to one existing object
// An input without SSTIX content, for objects without SSTIX content, goes through all three unchanged.

export * from './sstix-names';
export { sstixWorkMessages } from './sstix-work';

const STIX_TYPE_INFRASTRUCTURE = 'infrastructure';
const STIX_TYPE_IDENTITY = 'identity';

// Entity types that can carry E02, with their STIX type
export const SSTIX_E02_ENTITY_TYPES: Record<string, string> = {
  [ENTITY_TYPE_INFRASTRUCTURE]: STIX_TYPE_INFRASTRUCTURE,
  [ENTITY_TYPE_IDENTITY_INDIVIDUAL]: STIX_TYPE_IDENTITY,
  [ENTITY_TYPE_IDENTITY_ORGANIZATION]: STIX_TYPE_IDENTITY,
  [ENTITY_TYPE_IDENTITY_SECTOR]: STIX_TYPE_IDENTITY,
  [ENTITY_TYPE_IDENTITY_SYSTEM]: STIX_TYPE_IDENTITY,
};

export const hasSstixContent = (input: Record<string, any> | undefined | null): boolean => {
  return hasValue(input?.[SSTIX_E02_ATTRIBUTE]) || hasValue(input?.[SSTIX_E01_ATTRIBUTE]) || hasValue(input?.[SSTIX_E03_ATTRIBUTE]);
};

const readE02Payload = (raw: unknown): SstixE02Payload => {
  if (typeof raw !== 'string') {
    return raw as SstixE02Payload;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw FunctionalError('SSTIX E02 payload is not valid JSON');
  }
};

// Creation. Validates the payload, stores it in canonical form, derives the search
// attributes and computes the identifiers:
// - one ID per eligible scoped identifier; the first in canonical order is the main ID
// - the main ID is stored in x_sstix_id and given to the platform as standard_id
// - the other IDs are added to x_opencti_stix_ids, which the platform searches when it
//   looks for an existing object, together with the ID the object arrived with
// - without an eligible identifier the object keeps the ID it arrived with
export const prepareSstixCreateInput = (type: string, input: Record<string, any>): Record<string, any> => {
  const hasE01 = hasValue(input[SSTIX_E01_ATTRIBUTE]);
  const hasE02 = hasValue(input[SSTIX_E02_ATTRIBUTE]);
  if (!hasE01 && (hasValue(input[SSTIX_CREATED_BY_REF_ATTRIBUTE]) || hasValue(input[SSTIX_OBJECT_REFS_ATTRIBUTE]))) {
    throw FunctionalError(`${SSTIX_CREATED_BY_REF_ATTRIBUTE} and ${SSTIX_OBJECT_REFS_ATTRIBUTE} are accepted only together with ${SSTIX_E01_ATTRIBUTE}`, { type });
  }
  const isObservation = type === ENTITY_TYPE_SSTIX_OBSERVATION;
  if (!isObservation && hasValue(input[SSTIX_E03_ATTRIBUTE])) {
    throw FunctionalError(`${SSTIX_E03_ATTRIBUTE} is accepted on an sstix-observation only`, { type });
  }
  if (!hasE01 && !hasE02 && !isObservation) {
    return input;
  }
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    throw UnsupportedError('Feature is disabled', { flag: SSTIX_FEATURE_FLAG });
  }
  if (isObservation) {
    if (hasE01 || hasE02) {
      throw FunctionalError('An sstix-observation carries neither E01 nor E02', { type });
    }
    return prepareObservationCreateInput(input);
  }
  if (hasE01) {
    if (type !== ENTITY_TYPE_CONTAINER_NOTE || hasE02) {
      throw FunctionalError('SSTIX E01 payload is supported on a note only, and never together with E02', { type });
    }
    return prepareNoteCreateInput(input);
  }
  const stixType = SSTIX_E02_ENTITY_TYPES[type];
  if (!stixType) {
    throw FunctionalError('SSTIX E02 payload is not supported on this type', { type });
  }
  const payload = readE02Payload(input[SSTIX_E02_ATTRIBUTE]);
  assertSstixPayload('E02', payload);
  const ids = computeResourceIds(stixType, payload);
  // An ID supplied by the platform itself (a restored or synchronised object) is kept when it is one of the computed IDs
  const supplied = input[SSTIX_ID_ATTRIBUTE];
  let mainId: string;
  if (ids.length > 0) {
    mainId = ids.includes(supplied) ? supplied : ids[0];
  } else if (hasValue(supplied)) {
    mainId = supplied;
  } else {
    mainId = hasValue(input.stix_id) ? String(input.stix_id).toLowerCase() : `${stixType}--${uuidv4()}`;
  }
  const alternativeIds = ids.filter((id) => id !== mainId);
  const prepared: Record<string, any> = {
    ...input,
    ...deriveE02Attributes(payload),
    [SSTIX_E02_ATTRIBUTE]: canonicalJson(payload),
    [SSTIX_ID_ATTRIBUTE]: mainId,
    standard_id: mainId,
    x_opencti_stix_ids: [...new Set([...(input.x_opencti_stix_ids ?? []), ...alternativeIds])],
  };
  if (hasValue(input.modified)) {
    prepared[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE] = input.modified;
  } else {
    delete prepared[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE];
  }
  return prepared;
};

// An incoming object that matches two or more stored objects would make the platform
// merge them. An SSTIX carrier is never merged on one description: when the incoming
// object or one of the matches carries SSTIX content, the incoming object is rejected
// and the stored objects are left as they are.
// Interim rule, until the binding record of stage 1a step 7: an incoming object WITHOUT
// SSTIX content is rejected too when one of its matches carries SSTIX content. This is
// the one place where a plain object does not follow the platform's own behaviour, and
// it applies only while the SSTIX flag is on.
// An incoming E01 note that matches one stored SSTIX note is checked against it, and so
// is an incoming observation that matches a stored one.
export const assertSstixSingleMatch = (input: Record<string, any>, matches: Array<Record<string, any>>): void => {
  const isNote = matches[0]?.entity_type === ENTITY_TYPE_CONTAINER_NOTE;
  const isObservation = matches[0]?.entity_type === ENTITY_TYPE_SSTIX_OBSERVATION;
  if (matches.length < 2) {
    if (isNote && matches.length === 1 && hasValue(input[SSTIX_E01_ATTRIBUTE])) {
      assertNoteMatch(input, matches[0]);
    }
    if (isObservation && matches.length === 1) {
      assertObservationMatch(input, matches[0]);
    }
    return;
  }
  if (!hasSstixContent(input)) {
    const aMatchCarriesSstix = matches.some((match) => hasValue(match[SSTIX_ID_ATTRIBUTE]));
    if (!aMatchCarriesSstix || !isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
      return;
    }
  }
  let name = isNote ? SSTIX_NOTE_ID_CONFLICT : SSTIX_RESOURCE_BINDING_CONFLICT;
  let kind = isNote ? 'note' : 'resource';
  if (isObservation) {
    name = SSTIX_OBSERVATION_CONFLICT;
    kind = 'observation';
  }
  const matchingIds = matches.map((match) => match.standard_id);
  const incomingId = input.stix_id ?? input[SSTIX_ID_ATTRIBUTE];
  const message = `${name}: incoming ${kind} ${incomingId} matches ${matches.length} stored objects (${matchingIds.join(', ')}). `
    + 'Nothing was merged and no stored object was changed.';
  throw error(name, message, {
    http_status: 400,
    genre: 'BUSINESS',
    incoming_id: incomingId,
    matching_ids: matchingIds,
    matching_internal_ids: matches.map((match) => match.internal_id),
  });
};

const describeConflict = (resourceId: string, incomingId: unknown, conflict: SstixE02Conflict): string => {
  return `${SSTIX_FIELD_CONFLICT}: resource ${resourceId} keeps its stored ${conflict.field} ${JSON.stringify(conflict.stored)}; `
    + `incoming object ${incomingId} has ${JSON.stringify(conflict.incoming)}, which was not applied.`;
};

// Upsert into one existing object.
// - The stored main ID never changes. A stored object without SSTIX content takes the
//   computed ID and keeps its previous ID as an alias.
// - Scoped identifiers are merged as a union; a stored entry is replaced only by a
//   version that is not older, from a source the platform would let update the object.
// - Every other payload property keeps its stored value; a difference is reported.
// - Every computed ID of the merged payload, except the main one, becomes an alias.
export const prepareSstixUpsertPatch = async (
  context: AuthContext,
  user: AuthUser,
  resolvedElement: Record<string, any>,
  type: string,
  updatePatch: Record<string, any>,
  confidenceForUpsert: { isConfidenceMatch: boolean },
): Promise<Record<string, any>> => {
  if (type === ENTITY_TYPE_CONTAINER_NOTE) {
    return prepareNoteUpsertPatch(context, user, resolvedElement, updatePatch, confidenceForUpsert);
  }
  if (type === ENTITY_TYPE_SSTIX_OBSERVATION) {
    return prepareObservationUpsertPatch(updatePatch);
  }
  if (!hasValue(updatePatch[SSTIX_E02_ATTRIBUTE])) {
    return updatePatch;
  }
  const stixType = SSTIX_E02_ENTITY_TYPES[type];
  const patch: Record<string, any> = { ...updatePatch };
  // The platform must not move the standard ID to the one computed for the incoming object alone
  delete patch.standard_id;
  const incoming = readE02Payload(patch[SSTIX_E02_ATTRIBUTE]);
  const incomingTime = toTime(patch[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE]);
  const storedTime = toTime(resolvedElement[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE]);
  let merged = incoming;
  if (hasValue(resolvedElement[SSTIX_E02_ATTRIBUTE])) {
    const stored = readE02Payload(resolvedElement[SSTIX_E02_ATTRIBUTE]);
    const incomingIsNotOlder = incomingTime === undefined || storedTime === undefined || incomingTime >= storedTime;
    const result = mergeE02Payloads(stored, incoming, incomingIsNotOlder && confidenceForUpsert.isConfidenceMatch);
    merged = result.payload;
    if (result.changed) {
      assertSstixPayload('E02', merged);
    }
    for (let index = 0; index < result.conflicts.length; index += 1) {
      await reportSstixWorkMessage(context, user, describeConflict(resolvedElement.standard_id, updatePatch.stix_id, result.conflicts[index]));
    }
  }
  // The producer's time only moves forward
  if (incomingTime === undefined || (storedTime !== undefined && incomingTime <= storedTime)) {
    delete patch[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE];
  }
  const aliasIds = [...(patch.x_opencti_stix_ids ?? []), ...computeResourceIds(stixType, merged)];
  let mainId = resolvedElement[SSTIX_ID_ATTRIBUTE];
  if (hasValue(mainId)) {
    delete patch[SSTIX_ID_ATTRIBUTE];
  } else {
    // A plain object gains SSTIX content: x_sstix_id goes from empty to the computed value
    mainId = patch[SSTIX_ID_ATTRIBUTE];
    aliasIds.push(resolvedElement.standard_id);
  }
  patch[SSTIX_E02_ATTRIBUTE] = canonicalJson(merged);
  Object.assign(patch, deriveE02Attributes(merged));
  const stixIds = [...new Set(aliasIds)].filter((id) => id !== mainId);
  if (stixIds.length > 0) {
    patch.x_opencti_stix_ids = stixIds;
  } else {
    delete patch.x_opencti_stix_ids;
  }
  return patch;
};
