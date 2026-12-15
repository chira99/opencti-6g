import { v4 as uuidv4 } from 'uuid';
import { isFeatureEnabled, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { FunctionalError, UnsupportedError } from '../../config/errors';
import { generateStandardId, normalizeName } from '../../schema/identifier';
import { schemaAttributesDefinition } from '../../schema/schema-attributes';
import { schemaRelationsRefDefinition } from '../../schema/schema-relationsRef';
import {
  ENTITY_TYPE_CONTAINER_NOTE,
  ENTITY_TYPE_IDENTITY_INDIVIDUAL,
  ENTITY_TYPE_IDENTITY_SECTOR,
  ENTITY_TYPE_IDENTITY_SYSTEM,
  ENTITY_TYPE_INFRASTRUCTURE,
  resolveAliasesField,
} from '../../schema/stixDomainObject';
import type { AuthContext, AuthUser } from '../../types/user';
import { ENTITY_TYPE_IDENTITY_ORGANIZATION } from '../organization/organization-types';
import { describeSstixBinding, knowsSstixId, recordSstixBinding, SSTIX_BINDING_PLAIN_COPY } from './sstix-binding';
import { canonicalJson } from './sstix-canonical';
import { alignE02Payload, computeResourceIds, deriveE02Attributes, mergeE02Payloads, type SstixE02Conflict, type SstixE02Payload } from './sstix-e02';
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
  SSTIX_UNRESOLVED_BINDING,
  toTime,
} from './sstix-names';
import { assertNoteMatch, prepareNoteCreateInput, prepareNoteUpsertPatch } from './sstix-note';
import { assertObservationMatch, prepareObservationCreateInput, prepareObservationUpsertPatch } from './sstix-observation';
import { isSameAfterResolution, resolveSstixVersionReferences } from './sstix-same-version';
import { assertSstixPayload } from './sstix-validation';
import { reportSstixWorkMessage, sstixRefusal } from './sstix-work';

// Write path of SSTIX carriers: how an incoming payload becomes stored attributes and
// identifiers. E02 (infrastructure, identity) is handled here, E01 (note) in sstix-note.ts
// and E03 (the sstix-observation type) in sstix-observation.ts.
// Three entry points are called from the platform's own code:
//   prepareSstixCreateInput - on every creation, before the platform looks for an existing object
//   resolveSstixMatches     - when existing objects were found, before the platform merges anything
//   prepareSstixUpsertPatch - when the incoming object is applied to one existing object
// An input without SSTIX content, for objects without SSTIX content, goes through all three unchanged.
// What the platform's own edits, deletions of links and merges may not do to a stored
// SSTIX object is in sstix-guard.ts.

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

// What an incoming object without SSTIX content may change on the one stored SSTIX object
// that its ID names, when it also matched other stored objects (resolveSstixMatches):
// additive properties only. A property with a single value would replace the stored one,
// so it is left out. A name, an alias or an ID that belongs to one of the other matched
// objects is left out too: the stored objects must not come to share a key. "update" and
// the upsert operations of the input are dropped, since both ask for a replacement.
const SSTIX_PLAIN_COPY = Symbol('sstixPlainCopy');
type SstixPlainCopy = { others: Array<Record<string, any>> };

const additivePlainCopy = (type: string, patch: Record<string, any>, others: Array<Record<string, any>>): Record<string, any> => {
  const copy: Record<string, any> = {};
  Object.keys(patch).forEach((key) => {
    const definition = schemaAttributesDefinition.getAttribute(type, key) ?? schemaRelationsRefDefinition.getRelationRef(type, key);
    if (!definition || definition.multiple === true) {
      copy[key] = patch[key];
    }
  });
  delete copy.update;
  delete copy.upsertOperations;
  const otherIds = new Set<string>(others.flatMap((other) => [other.standard_id, ...(other.x_opencti_stix_ids ?? [])]));
  if (Array.isArray(copy.x_opencti_stix_ids)) {
    copy.x_opencti_stix_ids = copy.x_opencti_stix_ids.filter((id: string) => !otherIds.has(id));
  }
  const aliasField = resolveAliasesField(type).name;
  if (Array.isArray(copy[aliasField])) {
    const otherNames = new Set<string>(others.flatMap((other) => [other.name, ...(other[aliasField] ?? [])])
      .filter((name) => hasValue(name)).map((name) => normalizeName(name)));
    copy[aliasField] = copy[aliasField].filter((alias: string) => !otherNames.has(normalizeName(alias)));
  }
  return copy;
};

const computedStandardId = (type: string, input: Record<string, any>): string | undefined => {
  try {
    return input.standard_id ?? generateStandardId(type, input);
  } catch {
    return undefined;
  }
};

// The stored objects an incoming object is applied to, out of the ones it matched.
//
// One match. An incoming E01 note that matches a stored SSTIX note is checked against it,
// and so is an incoming observation that matches a stored one. The match is returned.
//
// Two or more matches would make the platform merge them. An SSTIX carrier is never merged
// on one description, so when the incoming object or one of the matches carries SSTIX
// content there are two outcomes, and each stores an unresolved binding record
// (sstix-binding.ts):
// - The incoming object has no SSTIX content, and the one stored object that knows the ID
//   it arrived with carries SSTIX content. That object alone is returned: the incoming
//   object is applied to it as a plain copy with additive properties only, the other
//   matched objects are not touched, and the import goes on. A work message names the record.
// - Every other case: the incoming object is rejected with a named error, and no stored
//   object is changed.
// Without SSTIX content on either side, and with the SSTIX flag off, the matches are
// returned as they are and the platform does what it always does.
//
// The first outcome marks "input": prepareSstixUpsertPatch, which the platform calls next
// for the returned object, reads the mark and reduces the patch.
export const resolveSstixMatches = async <T extends Record<string, any>>(
  context: AuthContext,
  user: AuthUser,
  input: Record<string, any>,
  matches: T[],
): Promise<T[]> => {
  const isNote = matches[0]?.entity_type === ENTITY_TYPE_CONTAINER_NOTE;
  const isObservation = matches[0]?.entity_type === ENTITY_TYPE_SSTIX_OBSERVATION;
  if (matches.length < 2) {
    if (isNote && matches.length === 1 && hasValue(input[SSTIX_E01_ATTRIBUTE])) {
      assertNoteMatch(input, matches[0]);
    }
    if (isObservation && matches.length === 1) {
      await assertObservationMatch(context, user, input, matches[0]);
    }
    return matches;
  }
  const isPlainInput = !hasSstixContent(input);
  if (isPlainInput) {
    const aMatchCarriesSstix = matches.some((match) => hasValue(match[SSTIX_ID_ATTRIBUTE]));
    if (!aMatchCarriesSstix || !isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
      return matches;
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
  const type: string = matches[0].entity_type;
  // For an input with SSTIX content the other IDs of the input are computed ones (prepareSstixCreateInput)
  const binding = isPlainInput
    ? describeSstixBinding(input, matches, [input.stix_id, ...(input.x_opencti_stix_ids ?? [])], [computedStandardId(type, input)])
    : describeSstixBinding(input, matches, [input.stix_id], [input.standard_id, input[SSTIX_ID_ATTRIBUTE], ...(input.x_opencti_stix_ids ?? [])]);
  if (isPlainInput) {
    const byIncomingId = matches.filter((match) => knowsSstixId(match, input.stix_id));
    if (byIncomingId.length === 1 && hasValue(byIncomingId[0][SSTIX_ID_ATTRIBUTE])) {
      const [target] = byIncomingId;
      const others = matches.filter((match) => match !== target);
      const recordId = await recordSstixBinding(context, user, { ...binding, outcome: SSTIX_BINDING_PLAIN_COPY });
      (input as Record<symbol, SstixPlainCopy>)[SSTIX_PLAIN_COPY] = { others };
      const message = `${SSTIX_UNRESOLVED_BINDING}: incoming ${kind} ${incomingId} has no SSTIX content and matches ${matches.length} stored objects `
        + `(${matchingIds.join(', ')}). It was applied to ${target.standard_id}, which its ID names and which carries SSTIX content, `
        + `as a plain copy with additive properties only; ${others.map((other) => other.standard_id).join(', ')} was not touched. `
        + `Nothing was merged. Unresolved binding record: ${recordId ?? 'not stored'}.`;
      await reportSstixWorkMessage(context, user, message, incomingId);
      return [target];
    }
  }
  const recordId = await recordSstixBinding(context, user, { ...binding, outcome: name });
  const message = `${name}: incoming ${kind} ${incomingId} matches ${matches.length} stored objects (${matchingIds.join(', ')}). `
    + `Nothing was merged and no stored object was changed. Unresolved binding record: ${recordId ?? 'not stored'}.`;
  throw sstixRefusal(name, incomingId, message, {
    http_status: 400,
    genre: 'BUSINESS',
    incoming_id: incomingId,
    matching_ids: matchingIds,
    matching_internal_ids: matches.map((match) => match.internal_id),
    unresolved_binding: recordId,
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
// - A property or an identifier that differs from the stored one only in how its
//   references are written is the stored one (sstix-same-version.ts). An incoming payload
//   that is the stored payload in this sense changes nothing, not even the producer's time.
export const prepareSstixUpsertPatch = async (
  context: AuthContext,
  user: AuthUser,
  resolvedElement: Record<string, any>,
  type: string,
  basePatch: Record<string, any>,
  confidenceForUpsert: { isConfidenceMatch: boolean },
): Promise<Record<string, any>> => {
  // An input that resolveSstixMatches marked is applied as a plain copy with additive properties only
  const plainCopy = (basePatch as Record<symbol, SstixPlainCopy | undefined>)[SSTIX_PLAIN_COPY];
  const updatePatch = plainCopy ? additivePlainCopy(type, basePatch, plainCopy.others) : basePatch;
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
  let incoming = readE02Payload(patch[SSTIX_E02_ATTRIBUTE]);
  const incomingTime = toTime(patch[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE]);
  const storedTime = toTime(resolvedElement[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE]);
  let merged = incoming;
  let isSameVersion = false;
  if (hasValue(resolvedElement[SSTIX_E02_ATTRIBUTE])) {
    const stored = readE02Payload(resolvedElement[SSTIX_E02_ATTRIBUTE]);
    if (canonicalJson(incoming) !== canonicalJson(stored)) {
      const refs = await resolveSstixVersionReferences(context, user, [incoming, stored]);
      incoming = alignE02Payload(stored, incoming, (left, right) => isSameAfterResolution(left, right, refs));
    }
    isSameVersion = canonicalJson(incoming) === canonicalJson(stored);
    const incomingIsNotOlder = incomingTime === undefined || storedTime === undefined || incomingTime >= storedTime;
    const result = mergeE02Payloads(stored, incoming, incomingIsNotOlder && confidenceForUpsert.isConfidenceMatch);
    merged = result.payload;
    if (result.changed) {
      assertSstixPayload('E02', merged);
    }
    for (let index = 0; index < result.conflicts.length; index += 1) {
      const message = describeConflict(resolvedElement.standard_id, updatePatch.stix_id, result.conflicts[index]);
      await reportSstixWorkMessage(context, user, message, updatePatch.stix_id ?? resolvedElement.standard_id);
    }
  }
  // The producer's time only moves forward, and not for the stored payload arriving again
  if (isSameVersion || incomingTime === undefined || (storedTime !== undefined && incomingTime <= storedTime)) {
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
