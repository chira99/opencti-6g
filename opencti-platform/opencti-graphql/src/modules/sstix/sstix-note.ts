import { FunctionalError } from '../../config/errors';
import { INPUT_CREATED_BY, INPUT_OBJECTS } from '../../schema/general';
import { RELATION_CREATED_BY } from '../../schema/stixRefRelationship';
import type { AuthContext, AuthUser } from '../../types/user';
import { canonicalJson } from './sstix-canonical';
import { computeNoteId, deriveE01Attributes, e01KindOf, isFixedNoteId, sameRecordKey, type SstixE01Payload } from './sstix-e01';
import {
  hasValue,
  SSTIX_CREATED_BY_REF_ATTRIBUTE,
  SSTIX_E01_ATTRIBUTE,
  SSTIX_E01_DERIVED_ATTRIBUTES,
  SSTIX_E01_KIND_CONFLICT,
  SSTIX_FIELD_CONFLICT,
  SSTIX_ID_ATTRIBUTE,
  SSTIX_OBJECT_REFS_ATTRIBUTE,
  SSTIX_PLAIN_UPDATE_NOT_APPLIED,
  SSTIX_PRODUCER_MODIFIED_ATTRIBUTE,
  SSTIX_RECORD_KEY_CONFLICT,
  SSTIX_VERSION_NOT_APPLIED,
  toTime,
} from './sstix-names';
import { isSameSstixVersion } from './sstix-same-version';
import { assertSstixPayload } from './sstix-validation';
import { reportSstixWorkMessage, sstixRefusal } from './sstix-work';

// Write path of a note that carries E01 (a source record or an assessment).
//
// Identity. The ID is note--UUIDv5 over the model's recipe, computed from created_by_ref,
// content and object_refs as the producer sent them (x_sstix_created_by_ref and
// x_sstix_object_refs; the import resolves, drops and rewrites the native ones).
// - A note that arrives with a random ID gets the computed ID as its main ID.
// - A note that arrives with a name-based ID keeps it as its main ID, and the computed
//   ID becomes an alias: an export rewrites the references the recipe hashes, so the
//   hash of an exported note cannot be recomputed.
// OpenCTI's own note identity (content, created, abstract) is not used for these notes.
//
// One stored version. content, payload and the received object_refs change together or
// not at all.
//
// The same version. An incoming note is the stored version when content is equal and the
// payload and the received object_refs are equal after references are resolved
// (sstix-same-version.ts): an export of the stored note, in which each reference is
// written as the platform's ID of its target, is the stored version. Nothing of it is
// applied, not even a later "modified" of the producer. Objects it links that the stored
// note does not link are added as links, by the platform's rule.

const KIND_LABELS: Record<string, string> = { record: 'source record', assertion: 'assessment' };

// Everything that makes up one version of an SSTIX note
const VERSION_KEYS = [
  'content',
  INPUT_OBJECTS,
  SSTIX_E01_ATTRIBUTE,
  ...SSTIX_E01_DERIVED_ATTRIBUTES,
  SSTIX_OBJECT_REFS_ATTRIBUTE,
  SSTIX_PRODUCER_MODIFIED_ATTRIBUTE,
];

export const readE01Payload = (raw: unknown): SstixE01Payload => {
  if (typeof raw !== 'string') {
    return raw as SstixE01Payload;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw FunctionalError('SSTIX E01 payload is not valid JSON');
  }
};

const receivedOf = (input: Record<string, any>) => ({
  created_by_ref: input[SSTIX_CREATED_BY_REF_ATTRIBUTE],
  content: input.content,
  object_refs: input[SSTIX_OBJECT_REFS_ATTRIBUTE],
});

const isoTime = (time: number | undefined): string => (time === undefined ? 'unknown' : new Date(time).toISOString());

const sameList = (left: unknown, right: unknown): boolean => {
  return canonicalJson(Array.isArray(left) ? left : []) === canonicalJson(Array.isArray(right) ? right : []);
};

// Creation. Validates the payload, stores it in canonical form, derives the search
// attributes and computes the identifiers.
export const prepareNoteCreateInput = (input: Record<string, any>): Record<string, any> => {
  const payload = readE01Payload(input[SSTIX_E01_ATTRIBUTE]);
  assertSstixPayload('E01', payload);
  const kind = e01KindOf(payload);
  const objectRefs = input[SSTIX_OBJECT_REFS_ATTRIBUTE];
  if (kind === 'assertion' && !Array.isArray(objectRefs)) {
    // The assessment recipe hashes object_refs; without the received list the ID would be a guess
    throw FunctionalError(`SSTIX E01 assessment needs ${SSTIX_OBJECT_REFS_ATTRIBUTE}: the object_refs of the note as received`);
  }
  const computedId = computeNoteId(payload, receivedOf(input));
  const incomingId = hasValue(input.stix_id) ? String(input.stix_id).toLowerCase() : undefined;
  // An ID supplied by the platform itself (a restored or synchronised object) is kept
  const supplied = input[SSTIX_ID_ATTRIBUTE];
  let mainId = computedId;
  if (hasValue(supplied)) {
    mainId = supplied;
  } else if (isFixedNoteId(incomingId)) {
    mainId = incomingId as string;
  }
  const prepared: Record<string, any> = {
    ...input,
    ...deriveE01Attributes(payload),
    [SSTIX_E01_ATTRIBUTE]: canonicalJson(payload),
    [SSTIX_ID_ATTRIBUTE]: mainId,
    standard_id: mainId,
    x_opencti_stix_ids: [...new Set([...(input.x_opencti_stix_ids ?? []), computedId])].filter((id) => id !== mainId),
  };
  if (hasValue(input.modified)) {
    prepared[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE] = input.modified;
  } else {
    delete prepared[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE];
  }
  if (!hasValue(input[SSTIX_CREATED_BY_REF_ATTRIBUTE])) {
    delete prepared[SSTIX_CREATED_BY_REF_ATTRIBUTE];
  }
  if (!Array.isArray(objectRefs) || objectRefs.length === 0) {
    delete prepared[SSTIX_OBJECT_REFS_ATTRIBUTE];
  }
  return prepared;
};

// An incoming E01 note that matches one stored SSTIX note must be the same thing:
// the same kind and, for a source record, the same record key.
export const assertNoteMatch = (input: Record<string, any>, stored: Record<string, any>): void => {
  if (!hasValue(stored[SSTIX_E01_ATTRIBUTE])) {
    return; // a plain note gains SSTIX content
  }
  const incomingPayload = readE01Payload(input[SSTIX_E01_ATTRIBUTE]);
  const storedPayload = readE01Payload(stored[SSTIX_E01_ATTRIBUTE]);
  const incomingKind = e01KindOf(incomingPayload);
  const storedKind = e01KindOf(storedPayload);
  const incomingId = input.stix_id ?? input[SSTIX_ID_ATTRIBUTE];
  const data = {
    http_status: 400,
    genre: 'BUSINESS',
    incoming_id: incomingId,
    matching_ids: [stored.standard_id],
    matching_internal_ids: [stored.internal_id],
  };
  if (incomingKind !== storedKind) {
    const message = `${SSTIX_E01_KIND_CONFLICT}: incoming note ${incomingId} is of kind ${KIND_LABELS[incomingKind]}, `
      + `and its ID is known for the ${KIND_LABELS[storedKind]} ${stored.standard_id}. Nothing was changed.`;
    throw sstixRefusal(SSTIX_E01_KIND_CONFLICT, incomingId, message, { ...data, incoming_kind: incomingKind, stored_kind: storedKind });
  }
  if (incomingKind === 'record' && !sameRecordKey(incomingPayload, storedPayload)) {
    const message = `${SSTIX_RECORD_KEY_CONFLICT}: incoming source record ${incomingId} has another record key than `
      + `the stored source record ${stored.standard_id} that its ID belongs to. Nothing was changed.`;
    throw sstixRefusal(SSTIX_RECORD_KEY_CONFLICT, incomingId, message, {
      ...data,
      incoming_record_key: incomingPayload.record?.record_key,
      stored_record_key: storedPayload.record?.record_key,
    });
  }
};

const stripKeys = (patch: Record<string, any>, keys: string[]): void => {
  keys.forEach((key) => {
    delete patch[key];
  });
};

// A note without SSTIX content arrives for a stored SSTIX note. The stored content,
// object_refs, producer and payload stay as they are; the rest follows the platform's rules.
const preparePlainUpdateOfSstixNote = async (
  context: AuthContext,
  user: AuthUser,
  resolvedElement: Record<string, any>,
  updatePatch: Record<string, any>,
): Promise<Record<string, any>> => {
  const patch: Record<string, any> = { ...updatePatch };
  stripKeys(patch, ['content', INPUT_OBJECTS, INPUT_CREATED_BY]);
  const kind = KIND_LABELS[e01KindOf(readE01Payload(resolvedElement[SSTIX_E01_ATTRIBUTE]))];
  const message = `${SSTIX_PLAIN_UPDATE_NOT_APPLIED}: note ${resolvedElement.standard_id} is an SSTIX ${kind}; `
    + `incoming note ${updatePatch.stix_id ?? '(no ID)'} has no SSTIX content, so its content, object_refs and created_by_ref were not applied. `
    + 'Labels, markings and external references follow the rules of the platform.';
  await reportSstixWorkMessage(context, user, message, updatePatch.stix_id ?? resolvedElement.standard_id);
  return patch;
};

// Upsert into one existing note.
export const prepareNoteUpsertPatch = async (
  context: AuthContext,
  user: AuthUser,
  resolvedElement: Record<string, any>,
  updatePatch: Record<string, any>,
  confidenceForUpsert: { isConfidenceMatch: boolean },
): Promise<Record<string, any>> => {
  const storedIsSstix = hasValue(resolvedElement[SSTIX_E01_ATTRIBUTE]);
  if (!hasValue(updatePatch[SSTIX_E01_ATTRIBUTE])) {
    return storedIsSstix ? preparePlainUpdateOfSstixNote(context, user, resolvedElement, updatePatch) : updatePatch;
  }
  const patch: Record<string, any> = { ...updatePatch };
  // The platform must not move the standard ID to the one computed for the incoming object alone
  delete patch.standard_id;
  const incoming = readE01Payload(patch[SSTIX_E01_ATTRIBUTE]);
  const versionId = computeNoteId(incoming, receivedOf(patch));
  const incomingMainId = patch[SSTIX_ID_ATTRIBUTE];
  const incomingId = patch.stix_id ?? incomingMainId;
  const { isConfidenceMatch } = confidenceForUpsert;

  if (!storedIsSstix) {
    // A plain note gains SSTIX content, as a whole or not at all
    if (!isConfidenceMatch) {
      stripKeys(patch, [...VERSION_KEYS, SSTIX_ID_ATTRIBUTE, SSTIX_CREATED_BY_REF_ATTRIBUTE]);
      const kept = (patch.x_opencti_stix_ids ?? []).filter((id: string) => id !== versionId && id !== incomingMainId);
      if (kept.length > 0) {
        patch.x_opencti_stix_ids = kept;
      } else {
        delete patch.x_opencti_stix_ids;
      }
      const message = `${SSTIX_VERSION_NOT_APPLIED}: note ${resolvedElement.standard_id} stays a note without SSTIX content; `
        + `incoming object ${incomingId} was not applied: its confidence is lower than the stored one.`;
      await reportSstixWorkMessage(context, user, message, incomingId);
      return patch;
    }
    // x_sstix_id goes from empty to the main ID; the previous standard ID becomes an alias
    const aliasIds = [...(patch.x_opencti_stix_ids ?? []), versionId, patch.stix_id, resolvedElement.standard_id];
    patch.x_opencti_stix_ids = [...new Set(aliasIds)].filter((id) => hasValue(id) && id !== incomingMainId);
    return patch;
  }

  // Stored SSTIX note: its main ID and its producer never change
  const storedMainId = resolvedElement[SSTIX_ID_ATTRIBUTE] ?? resolvedElement.standard_id;
  const storedCreator = resolvedElement[INPUT_CREATED_BY]?.internal_id ?? resolvedElement[RELATION_CREATED_BY];
  const incomingCreator = patch[INPUT_CREATED_BY]?.internal_id;
  if (hasValue(storedCreator) && hasValue(incomingCreator) && storedCreator !== incomingCreator) {
    const message = `${SSTIX_FIELD_CONFLICT}: note ${resolvedElement.standard_id} keeps its stored created_by_ref `
      + `${JSON.stringify(resolvedElement[SSTIX_CREATED_BY_REF_ATTRIBUTE] ?? null)}; incoming object ${incomingId} has `
      + `${JSON.stringify(patch[SSTIX_CREATED_BY_REF_ATTRIBUTE] ?? null)}, which was not applied.`;
    await reportSstixWorkMessage(context, user, message, incomingId);
  }
  // The same producer under another ID: an export names the producer by the platform's ID
  const isCreatorRewritten = hasValue(storedCreator) && storedCreator === incomingCreator
    && (patch[SSTIX_CREATED_BY_REF_ATTRIBUTE] ?? null) !== (resolvedElement[SSTIX_CREATED_BY_REF_ATTRIBUTE] ?? null);
  stripKeys(patch, [SSTIX_ID_ATTRIBUTE, SSTIX_CREATED_BY_REF_ATTRIBUTE, INPUT_CREATED_BY]);

  const incomingTime = toTime(patch[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE]);
  const storedTime = toTime(resolvedElement[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE]);
  const isNotOlder = incomingTime === undefined || storedTime === undefined || incomingTime >= storedTime;
  const isSameText = patch[SSTIX_E01_ATTRIBUTE] === resolvedElement[SSTIX_E01_ATTRIBUTE]
    && patch.content === resolvedElement.content
    && sameList(patch[SSTIX_OBJECT_REFS_ATTRIBUTE], resolvedElement[SSTIX_OBJECT_REFS_ATTRIBUTE]);
  const isSameVersion = isSameText || (patch.content === resolvedElement.content && await isSameSstixVersion(context, user, [
    [incoming, readE01Payload(resolvedElement[SSTIX_E01_ATTRIBUTE])],
    [patch[SSTIX_OBJECT_REFS_ATTRIBUTE] ?? [], resolvedElement[SSTIX_OBJECT_REFS_ATTRIBUTE] ?? []],
  ]));
  if (isSameVersion) {
    // Nothing of the version is applied. The links stay in the patch: the platform adds the missing ones.
    stripKeys(patch, VERSION_KEYS.filter((key) => key !== INPUT_OBJECTS));
  } else if (!(isNotOlder && isConfidenceMatch)) {
    stripKeys(patch, VERSION_KEYS);
    const reason = isNotOlder
      ? 'its confidence is lower than the stored one'
      : `its modified time ${isoTime(incomingTime)} is older than the stored ${isoTime(storedTime)}`;
    const message = `${SSTIX_VERSION_NOT_APPLIED}: note ${resolvedElement.standard_id} keeps its stored version; `
      + `incoming object ${incomingId} was not applied: ${reason}.`;
    await reportSstixWorkMessage(context, user, message, incomingId);
  } else {
    const storedRefs = resolvedElement[SSTIX_OBJECT_REFS_ATTRIBUTE];
    if (!Array.isArray(patch[SSTIX_OBJECT_REFS_ATTRIBUTE]) && Array.isArray(storedRefs) && storedRefs.length > 0) {
      // The applied version has no object_refs: an empty list replaces the stored one
      patch[SSTIX_OBJECT_REFS_ATTRIBUTE] = [];
    }
    // The producer's time only moves forward
    if (incomingTime === undefined || (storedTime !== undefined && incomingTime <= storedTime)) {
      delete patch[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE];
    }
  }
  // Every version that arrives is known by its hash, applied or not. The hash of the stored
  // version with its references written another way names nothing new and is not kept. The
  // hash covers created_by_ref as well, so the producer written another way counts too.
  const isRewrittenCopy = isSameVersion && (!isSameText || isCreatorRewritten);
  const aliasIds = [...(patch.x_opencti_stix_ids ?? []), versionId, incomingMainId, patch.stix_id]
    .filter((id) => !isRewrittenCopy || id !== versionId);
  const stixIds = [...new Set(aliasIds)].filter((id) => hasValue(id) && id !== storedMainId);
  if (stixIds.length > 0) {
    patch.x_opencti_stix_ids = stixIds;
  } else {
    delete patch.x_opencti_stix_ids;
  }
  return patch;
};
