import { LRUCache } from 'lru-cache';
import nconf, { isFeatureEnabled, logApp, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { MissingReferenceError } from '../../config/errors';
import { INPUT_CREATED_BY, INPUT_MARKINGS, INPUT_OBJECTS } from '../../schema/general';
import { schemaRelationsRefDefinition } from '../../schema/schema-relationsRef';
import { ENTITY_TYPE_CONTAINER_NOTE } from '../../schema/stixDomainObject';
import { RELATION_CREATED_BY, RELATION_OBJECT } from '../../schema/stixRefRelationship';
import {
  hasValue,
  SSTIX_E01_ATTRIBUTE,
  SSTIX_E02_ATTRIBUTE,
  SSTIX_E03_ATTRIBUTE,
  SSTIX_EDIT_NOT_ALLOWED,
  SSTIX_MERGE_NOT_ALLOWED,
  SSTIX_OBJECT_REFS_ATTRIBUTE,
} from './sstix-names';
import { logSstixRefusal, sstixRefusal } from './sstix-work';

// What the platform's own operations may not do to a stored SSTIX object.
// Three entry points are called from the platform's code, each before anything is written:
//   assertSstixEditAllowed         - an update of an object (updateAttributeMetaResolved)
//   assertSstixLinkDeletionAllowed - a link deleted by its own ID (internalDeleteElementById)
//   assertSstixMergeAllowed        - a merge of objects (mergeEntities)
//   assertSstixMarkingsResolved    - the references of an input, once they are looked up (inputResolveRefs)
// All four do nothing with the SSTIX flag off. A fifth, warnSstixMarkingsNotStored, refuses
// nothing: it is called after an object is stored (stream-handler.ts) and writes a warning.
//
// Why. A Note with an E01 payload is a record of what its producer said: its text, the
// objects it lists and its producer go into its SSTIX ID, and an export gives the
// producer's list back. An edit on the platform would make the platform's view and the
// export disagree, so it is refused:
// - "content" changes only together with the payload, which only an import carries;
// - a link to an object that the producer's list names cannot be removed;
// - the producer (created_by_ref) cannot be changed or removed.
// Adding a link is allowed: it is exported after the producer's list and marked as added
// on the platform. Every other property follows the platform's rules.
//
// A merge moves the IDs and the links of its source to its target and deletes the source.
// For a source with SSTIX content that takes the payload apart, so it is refused.
//
// Not covered: deleting the Note or a linked object, a restore from the trash, and a
// write that does not pass these three functions.

type StoredObject = Record<string, any>;
// A change as the platform hands it over, with the targets of a reference already loaded
type EditInput = { key: string; value?: unknown; operation?: string | null };

const OPERATION_REMOVE = 'remove';
const OPERATION_REPLACE = 'replace';

const isSstixNote = (element: StoredObject | undefined | null): element is StoredObject => {
  return isFeatureEnabled(SSTIX_FEATURE_FLAG)
    && element?.entity_type === ENTITY_TYPE_CONTAINER_NOTE
    && hasValue(element[SSTIX_E01_ATTRIBUTE]);
};

const idsOf = (target: StoredObject | undefined | null): string[] => {
  return [target?.internal_id, target?.standard_id, ...(target?.x_opencti_stix_ids ?? [])].filter((id) => hasValue(id));
};

// The producer's list names a target by one of the IDs the platform knows it by,
// which is how an export finds the target of an entry
const isProducerListed = (note: StoredObject, target: StoredObject | undefined | null): boolean => {
  const listed = new Set<string>(Array.isArray(note[SSTIX_OBJECT_REFS_ATTRIBUTE]) ? note[SSTIX_OBJECT_REFS_ATTRIBUTE] : []);
  return idsOf(target).some((id) => listed.has(id));
};

const refuse = (note: StoredObject, property: string, reason: string, data: Record<string, unknown> = {}): never => {
  const message = `${SSTIX_EDIT_NOT_ALLOWED}: note ${note.standard_id} carries an SSTIX payload; ${reason} Nothing was changed.`;
  throw sstixRefusal(SSTIX_EDIT_NOT_ALLOWED, note.standard_id, message, { http_status: 400, genre: 'BUSINESS', id: note.standard_id, property, ...data });
};

const refuseProducer = (note: StoredObject): never => {
  return refuse(note, 'created_by_ref', 'its SSTIX ID is computed from its producer (created_by_ref), which cannot be changed or removed on the platform.');
};

const refuseLinks = (note: StoredObject, targets: StoredObject[]): never => {
  const ids = targets.map((target) => target.standard_id);
  return refuse(note, 'object_refs', `its producer lists ${ids.join(', ')}, and a link the producer lists cannot be removed on the platform. `
    + 'Adding a link is allowed.', { targets: ids });
};

const valuesOf = (input: EditInput): any[] => {
  if (Array.isArray(input.value)) {
    return input.value;
  }
  return hasValue(input.value) ? [input.value] : [];
};

// An update of a stored object. "inputs" are the changes, the targets of references loaded.
// A change made by an import is not judged here: the write path decides what an incoming
// version may change (sstix-note.ts), and the platform marks it with the "upsert" option,
// which no other caller sets.
export const assertSstixEditAllowed = (initial: StoredObject | undefined | null, inputs: EditInput[], opts: object = {}): void => {
  if ((opts as { upsert?: boolean }).upsert !== undefined || !isSstixNote(initial)) {
    return;
  }
  const carriesPayload = inputs.some((input) => input.key === SSTIX_E01_ATTRIBUTE);
  const carriesList = inputs.some((input) => input.key === SSTIX_OBJECT_REFS_ATTRIBUTE);
  inputs.forEach((input) => {
    const key = schemaRelationsRefDefinition.convertStixNameToInputName(initial.entity_type, input.key) || input.key;
    const operation = input.operation ?? OPERATION_REPLACE;
    const values = valuesOf(input);
    if (key === 'content' && !carriesPayload) {
      if (operation !== OPERATION_REPLACE || (values[0] ?? null) !== (initial.content ?? null)) {
        refuse(initial, 'content', 'its content is the text of that record and changes only together with the payload, in a version from its producer.');
      }
    }
    if (key === INPUT_CREATED_BY) {
      const stored = initial[INPUT_CREATED_BY]?.internal_id ?? initial[RELATION_CREATED_BY];
      // The platform reads a removal of a single reference as "set it to this target";
      // a removal is refused as what it asks for
      if (operation === OPERATION_REMOVE || (values[0]?.internal_id ?? null) !== (stored ?? null)) {
        refuseProducer(initial);
      }
    }
    if (key === INPUT_OBJECTS && !carriesList) {
      if (operation === OPERATION_REMOVE) {
        const removed = values.filter((target) => isProducerListed(initial, target));
        if (removed.length > 0) {
          refuseLinks(initial, removed);
        }
      } else if (operation === OPERATION_REPLACE) {
        const kept = new Set<string>(values.map((target) => target?.internal_id));
        const lost = (initial[INPUT_OBJECTS] ?? []).filter((target: StoredObject) => isProducerListed(initial, target) && !kept.has(target.internal_id));
        if (lost.length > 0) {
          refuseLinks(initial, lost);
        }
      }
    }
  });
};

// A link (a reference relationship) that is deleted by its own ID, with both ends loaded
export const assertSstixLinkDeletionAllowed = (link: { entity_type: string; from?: StoredObject | null; to?: StoredObject | null }): void => {
  const note = link.from;
  if (!isSstixNote(note)) {
    return;
  }
  if (link.entity_type === RELATION_CREATED_BY) {
    refuseProducer(note);
  }
  if (link.entity_type === RELATION_OBJECT && isProducerListed(note, link.to)) {
    refuseLinks(note, [link.to as StoredObject]);
  }
};

const carriesSstixContent = (element: StoredObject): boolean => {
  return hasValue(element[SSTIX_E01_ATTRIBUTE]) || hasValue(element[SSTIX_E02_ATTRIBUTE]) || hasValue(element[SSTIX_E03_ATTRIBUTE]);
};

// A merge: "instances" are the target and the sources as the platform loaded them.
// A source with SSTIX content is refused. A target with SSTIX content takes a source
// without it: the target keeps its payload, its SSTIX ID and its producer's list.
export const assertSstixMergeAllowed = (targetId: string, instances: StoredObject[]): void => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    return;
  }
  const sources = instances.filter((instance) => !idsOf(instance).includes(targetId));
  const refused = sources.filter((source) => carriesSstixContent(source)).map((source) => source.standard_id);
  if (refused.length === 0) {
    return;
  }
  const message = `${SSTIX_MERGE_NOT_ALLOWED}: ${refused.join(', ')} ${refused.length === 1 ? 'carries' : 'carry'} SSTIX content and cannot be merged `
    + 'into another object: the payload, the SSTIX ID and the list of the producer would be taken apart. '
    + 'Merging an object without SSTIX content into the SSTIX object is allowed. Nothing was merged.';
  throw sstixRefusal(SSTIX_MERGE_NOT_ALLOWED, refused[0], message, { http_status: 400, genre: 'BUSINESS', target: targetId, sources: refused });
};

// ---------------------------------------------------------------- unresolved marking definitions

// What happens to an input that names a marking definition the platform cannot resolve for
// the writing user: it is not stored, or the user may not see it.
//   accept (not set)  the platform's own rule: the worker's first attempts are refused, a
//                     later one is accepted and the object is stored WITHOUT the marking;
//                     a write that is not the worker's is accepted at once. When the object
//                     is stored, one warning names it and the marking definitions it lost.
//   refuse            every attempt is refused with the platform's missing-reference error,
//                     which names the marking definitions. The worker gives up after its
//                     retries and writes the error into the importing work. The object is
//                     not stored, so it is never less restricted here than at its source.
const SSTIX_UNRESOLVED_MARKING_CONF = 'sstix:unresolved_marking';
export const SSTIX_UNRESOLVED_MARKING_REFUSE = 'refuse';

// The marking definitions an input named and the platform could not resolve, by the STIX ID
// of the input, from the look-up of its references until the object is stored. The look-up
// cannot tell whether this attempt will store the object (the platform's own rule refuses a
// worker's first attempts after it), so the warning is written where the object is stored.
// An entry that no stored object takes is dropped after a quarter of an hour.
const SSTIX_UNRESOLVED_MARKINGS_KEPT = 5000;
const SSTIX_UNRESOLVED_MARKINGS_TTL = 15 * 60 * 1000;
const unresolvedMarkingsOfInputs = new LRUCache<string, string[]>({ max: SSTIX_UNRESOLVED_MARKINGS_KEPT, ttl: SSTIX_UNRESOLVED_MARKINGS_TTL });

const rememberUnresolvedMarkings = (unresolvedMarkingIds: string[], input: Record<string, unknown>): void => {
  // A new object is looked up a second time, after its default values, in its resolved form:
  // that form has an index and no longer names what the first look-up could not resolve.
  // An input without a STIX ID (a write that is not an import) cannot be followed.
  if (input._index !== undefined || typeof input.stix_id !== 'string') {
    return;
  }
  if (unresolvedMarkingIds.length > 0) {
    unresolvedMarkingsOfInputs.set(input.stix_id, [...unresolvedMarkingIds]);
  } else {
    unresolvedMarkingsOfInputs.delete(input.stix_id);
  }
};

export const assertSstixMarkingsResolved = (unresolvedMarkingIds: string[], input: Record<string, unknown>): void => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    return;
  }
  if (nconf.get(SSTIX_UNRESOLVED_MARKING_CONF) !== SSTIX_UNRESOLVED_MARKING_REFUSE) {
    rememberUnresolvedMarkings(unresolvedMarkingIds, input);
    return;
  }
  if (unresolvedMarkingIds.length === 0) {
    return;
  }
  const reason = 'A marking definition of the object cannot be resolved; the object is not stored without it';
  logSstixRefusal(typeof input.stix_id === 'string' ? input.stix_id : undefined, `${reason}: ${unresolvedMarkingIds.join(', ')}`, { code: 'MISSING_REFERENCE_ERROR' });
  throw MissingReferenceError({
    reason,
    unresolvedIds: unresolvedMarkingIds,
    doc_code: 'ELEMENT_NOT_FOUND',
    standard_id: input.standard_id,
    stix_id: input.stix_id,
  });
};

// Called when an object or relationship has been stored (the create events of
// stream-handler.ts). If its input named marking definitions that could not be resolved, and
// the stored object does not have them, one warning names the object and those marking
// definitions. Without it the loss is silent: the object is simply less restricted here than
// at its source. Not covered: a write without a STIX ID, and an incoming version of an
// object that is already stored (an upsert sends no create event).
export const warnSstixMarkingsNotStored = (instance: Record<string, any>): void => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG) || unresolvedMarkingsOfInputs.size === 0) {
    return;
  }
  const keys: string[] = [instance.stix_id, instance.standard_id, ...(instance.x_opencti_stix_ids ?? [])].filter((id) => typeof id === 'string');
  const key = keys.find((id) => unresolvedMarkingsOfInputs.has(id));
  if (key === undefined) {
    return;
  }
  const named = unresolvedMarkingsOfInputs.get(key) ?? [];
  unresolvedMarkingsOfInputs.delete(key);
  const markings: Record<string, any>[] = Array.isArray(instance[INPUT_MARKINGS]) ? instance[INPUT_MARKINGS] : [];
  const stored = new Set<string>(markings.flatMap((marking) => [marking.internal_id, marking.standard_id, ...(marking.x_opencti_stix_ids ?? [])]));
  const missing = named.filter((id) => !stored.has(id));
  if (missing.length > 0) {
    logApp.warn('[SSTIX] An object is stored without a marking definition it named', {
      id: instance.standard_id,
      stix_id: key,
      entity_type: instance.entity_type,
      marking_definitions: missing,
    });
  }
};
