import { FunctionalError } from '../../config/errors';
import type { AuthContext, AuthUser } from '../../types/user';
import { canonicalJson } from './sstix-canonical';
import { computeObservationId, deriveE03Attributes, observationBodyOf, observationObjectOf, type SstixObservationObject } from './sstix-e03';
import { hasValue, SSTIX_E03_ATTRIBUTE, SSTIX_E03_DERIVED_ATTRIBUTES, SSTIX_ID_ATTRIBUTE, SSTIX_OBSERVATION_CONFLICT, SSTIX_OBSERVATION_ID_MISMATCH } from './sstix-names';
import { isSameAfterResolution, resolveSstixVersionReferences } from './sstix-same-version';
import { assertSstixPayload } from './sstix-validation';
import { sstixRefusal } from './sstix-work';

// Write path of an sstix-observation (E03).
//
// Identity. The ID is sstix-observation--UUIDv5 over source_key, projection_key and
// interpretation_version. The platform computes it and accepts no other: an observation
// that arrives under another ID is rejected.
//
// One stored version, for good. An observation says what a source recorded, so it is
// never changed: the same observation arriving again changes nothing of its content, and
// an observation with the same ID and other content is rejected. Markings, labels and
// external references are the platform's own and follow the platform's rules.
// "The same observation" is judged after references are resolved (sstix-same-version.ts):
// an export of the stored observation, in which each reference is written as the
// platform's ID of its target, is the same observation.

const readObservation = (raw: unknown): SstixObservationObject => {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw FunctionalError('SSTIX observation is not valid JSON');
    }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw FunctionalError('SSTIX observation must be a JSON object');
  }
  return value as SstixObservationObject;
};

const idMismatch = (givenId: unknown, computedId: string) => {
  const message = `${SSTIX_OBSERVATION_ID_MISMATCH}: observation ${givenId} does not have the ID that its source_key, projection_key and `
    + `interpretation_version give (${computedId}). Nothing was stored.`;
  return sstixRefusal(SSTIX_OBSERVATION_ID_MISMATCH, typeof givenId === 'string' ? givenId : undefined, message, { http_status: 400, genre: 'BUSINESS', incoming_id: givenId, computed_id: computedId });
};

// Creation. x_sstix_e03 holds either the observation as received (a whole STIX object) or,
// when the platform itself supplies a stored object (restored or synchronised), its stored
// body together with its ID. Validates the object, computes its ID, stores the body in
// canonical form and derives the search attributes.
export const prepareObservationCreateInput = (input: Record<string, any>): Record<string, any> => {
  if (!hasValue(input[SSTIX_E03_ATTRIBUTE])) {
    throw FunctionalError(`An sstix-observation needs ${SSTIX_E03_ATTRIBUTE}: the observation as its producer sent it`);
  }
  const given = readObservation(input[SSTIX_E03_ATTRIBUTE]);
  const givenStixId = hasValue(input.stix_id) ? String(input.stix_id).toLowerCase() : undefined;
  // A stored body comes with the stored ID, which only the platform itself can supply
  const isStoredBody = hasValue(input[SSTIX_ID_ATTRIBUTE]) && !('type' in given);
  const received = isStoredBody ? observationObjectOf(input[SSTIX_ID_ATTRIBUTE], given) : given;
  assertSstixPayload('E03', received);
  const computedId = computeObservationId(received);
  if (received.id !== computedId) {
    throw idMismatch(received.id, computedId);
  }
  if (givenStixId !== undefined && givenStixId !== computedId) {
    throw idMismatch(givenStixId, computedId);
  }
  const body = observationBodyOf(received);
  const prepared: Record<string, any> = { ...input };
  SSTIX_E03_DERIVED_ATTRIBUTES.forEach((name) => {
    delete prepared[name];
  });
  return {
    ...prepared,
    ...deriveE03Attributes(body),
    [SSTIX_E03_ATTRIBUTE]: canonicalJson(body),
    [SSTIX_ID_ATTRIBUTE]: computedId,
    standard_id: computedId,
    stix_id: computedId,
  };
};

// An incoming observation that has the ID of a stored one must be that observation
export const assertObservationMatch = async (context: AuthContext, user: AuthUser, input: Record<string, any>, stored: Record<string, any>): Promise<void> => {
  if (input[SSTIX_E03_ATTRIBUTE] === stored[SSTIX_E03_ATTRIBUTE]) {
    return;
  }
  const incomingBody = hasValue(input[SSTIX_E03_ATTRIBUTE]) ? readObservation(input[SSTIX_E03_ATTRIBUTE]) : {};
  const storedBody = hasValue(stored[SSTIX_E03_ATTRIBUTE]) ? readObservation(stored[SSTIX_E03_ATTRIBUTE]) : {};
  const refs = await resolveSstixVersionReferences(context, user, [incomingBody, storedBody]);
  const differing = [...new Set([...Object.keys(incomingBody), ...Object.keys(storedBody)])]
    .filter((key) => !isSameAfterResolution(incomingBody[key], storedBody[key], refs))
    .sort();
  if (differing.length === 0) {
    return;
  }
  const message = `${SSTIX_OBSERVATION_CONFLICT}: incoming observation ${input.stix_id} has the ID of a stored observation and other content `
    + `(${differing.join(', ')}). A stored observation is never changed. Nothing was changed.`;
  throw sstixRefusal(SSTIX_OBSERVATION_CONFLICT, input.stix_id, message, {
    http_status: 400,
    genre: 'BUSINESS',
    incoming_id: input.stix_id,
    matching_ids: [stored.standard_id],
    matching_internal_ids: [stored.internal_id],
    differing_properties: differing,
  });
};

// Upsert into the stored observation: its content was checked to be the same, so nothing
// of it is written again. What is left in the patch is the platform's own (markings,
// labels, external references), applied by the platform's rules.
export const prepareObservationUpsertPatch = (updatePatch: Record<string, any>): Record<string, any> => {
  const patch: Record<string, any> = { ...updatePatch };
  [SSTIX_E03_ATTRIBUTE, SSTIX_ID_ATTRIBUTE, 'standard_id', ...SSTIX_E03_DERIVED_ATTRIBUTES].forEach((key) => {
    delete patch[key];
  });
  return patch;
};
