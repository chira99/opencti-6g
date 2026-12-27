import { v4 as uuidv4 } from 'uuid';
import { isFeatureEnabled, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { isInternalObject } from '../../schema/internalObject';
import { isInternalRelationship } from '../../schema/internalRelationship';
import { STIX_EXT_OCTI } from '../../types/stix-2-1-extensions';
import { STIX_EXT_SSTIX_E01, STIX_EXT_SSTIX_E02, STIX_EXT_SSTIX_E03 } from './sstix-constants';
import { SSTIX_DEFINITION_OBJECTS, type SstixDefinitionObject } from './sstix-definitions';
import { observationExtensionEntry } from './sstix-e03';
import { SSTIX_E01_ATTRIBUTE, SSTIX_E02_ATTRIBUTE, SSTIX_E03_ATTRIBUTE, SSTIX_OBJECT_REFS_ATTRIBUTE, SSTIX_PRODUCER_MODIFIED_ATTRIBUTE } from './sstix-names';
import { SSTIX_PLATFORM_REFS_KEY } from './sstix-received';
import { applySstixReferences, getSstixExportData } from './sstix-references';

// What the STIX 2.1 converter emits for SSTIX. Kept apart from the write path, and free of
// database access, so the converter imports as little as possible.
//
// The internal x_sstix_* attributes never appear on the wire: SSTIX content travels only
// inside its extension entry. A stored payload is emitted as it is, except that a
// reference inside it is written with the current ID of its target when the loader
// resolved it (sstix-loader.ts). A reference that was not resolved stays as it was stored.

const storedPayload = (instance: Record<string, any>, attribute: string): unknown => {
  const stored = instance[attribute];
  if (typeof stored !== 'string' || stored.length === 0) {
    return undefined;
  }
  const refs = getSstixExportData(instance)?.refs;
  const payload = JSON.parse(stored);
  return refs ? applySstixReferences(payload, refs) : payload;
};

// SSTIX entries to add to the "extensions" of an exported STIX 2.1 object
export const sstixStixExtensions = (instance: Record<string, any>): Record<string, unknown> => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    return {};
  }
  const extensions: Record<string, unknown> = {};
  const e02 = storedPayload(instance, SSTIX_E02_ATTRIBUTE);
  if (e02 !== undefined) {
    extensions[STIX_EXT_SSTIX_E02] = e02;
  }
  const e01 = storedPayload(instance, SSTIX_E01_ATTRIBUTE);
  if (e01 !== undefined) {
    extensions[STIX_EXT_SSTIX_E01] = e01;
  }
  return extensions;
};

// The exported STIX 2.1 object of a stored sstix-observation: the object the platform
// builds for any observable (ID, type, markings, the platform's own extensions), with the
// stored body laid over it and the entry that marks the type.
// With SSTIX switched off the platform's object alone is returned: it says that the
// object exists and what its ID is, and nothing of its content.
export const sstixObservationToStix = <T extends { extensions: Record<string, unknown> }>(base: T, instance: Record<string, any>): T => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    return base;
  }
  const body = storedPayload(instance, SSTIX_E03_ATTRIBUTE);
  if (body === undefined) {
    return base;
  }
  return {
    ...base,
    ...(body as Record<string, unknown>),
    extensions: { ...observationExtensionEntry(), ...base.extensions },
  };
};

// "modified" of an exported E01 Note or E02 resource: the time its producer gave, as stored.
// The platform's own time of the last change stays in OpenCTI's extension entry, as
// updated_at. Undefined for any other object and with SSTIX switched off: the platform's
// "modified" is then exported as before.
export const sstixProducerModified = (instance: Record<string, any>): Date | string | undefined => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    return undefined;
  }
  const stored = instance[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE];
  return stored === null || stored === '' ? undefined : stored;
};

// The links of an exported E01 Note, in two parts: the entries of the list its producer
// sent, each as the current ID of its target, and the objects linked to the Note on the
// platform that the producer's list does not have.
// Undefined without the loader's map (an event built at write time), with SSTIX switched
// off, and for any other Note.
const noteLinks = (instance: Record<string, any>, nativeRefs: string[]): { listed: string[]; added: string[] } | undefined => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    return undefined;
  }
  const data = getSstixExportData(instance);
  const refs = data?.refs;
  const hasPayload = typeof instance[SSTIX_E01_ATTRIBUTE] === 'string' && instance[SSTIX_E01_ATTRIBUTE].length > 0;
  if (!hasPayload || !refs) {
    return undefined;
  }
  const received: string[] = Array.isArray(instance[SSTIX_OBJECT_REFS_ATTRIBUTE]) ? instance[SSTIX_OBJECT_REFS_ATTRIBUTE] : [];
  const notListed = new Set<string>(data?.notListed ?? []);
  const listed = [...new Set(received.filter((entry) => Object.prototype.hasOwnProperty.call(refs, entry)).map((entry) => refs[entry]))]
    .filter((id) => !notListed.has(id));
  const added = [...new Set(nativeRefs)].filter((id) => !listed.includes(id));
  return { listed, added };
};

// object_refs of an exported Note.
// For a Note with an E01 entry the list its producer sent is the record: it is emitted in
// the producer's order, each entry as the current ID of its target. The platform cannot
// link a Note to itself and may order links differently, so the native list alone loses
// both. An entry whose target is absent, or not visible to the requesting user, is left
// out, as the platform leaves out any such link. Objects linked to the Note on the
// platform after import, which the producer's list does not have, follow at the end.
// Without the loader's map (an event built at write time), with SSTIX switched off, and
// for any other Note, the native list is returned as it is.
export const sstixNoteObjectRefs = <T extends string>(instance: Record<string, any>, nativeRefs: T[]): T[] => {
  const links = noteLinks(instance, nativeRefs);
  return links ? [...links.listed, ...links.added] as T[] : nativeRefs;
};

// What an exported E01 Note says in OpenCTI's own extension entry about its object_refs:
// the entries that were added on the platform, by their exported IDs. object_refs alone
// cannot say who asserted a link, and a platform that receives the Note must not store
// such an entry as the producer's (sstix-received.ts reads this on import).
// Nothing when no link was added, and whenever sstixNoteObjectRefs returns the native list.
export const sstixNotePlatformRefs = (instance: Record<string, any>, nativeRefs: string[]): Record<string, string[]> => {
  const added = noteLinks(instance, nativeRefs)?.added ?? [];
  return added.length > 0 ? { [SSTIX_PLATFORM_REFS_KEY]: added } : {};
};

// A marking definition in the STIX 2.1 form: STIX defines no "modified" for this type,
// and a statement carries its text in "definition". The platform stores the text of a
// statement and exports it as "name"; "name" stays.
// With SSTIX switched off the platform's object is returned as it is.
export const sstixMarkingToStix = <T extends { name?: string; definition_type?: string; modified?: unknown }>(marking: T): T => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    return marking;
  }
  const { modified: _modified, ...rest } = marking;
  if (rest.definition_type === 'statement' && typeof rest.name === 'string' && rest.name.length > 0) {
    return { ...rest, definition: { statement: rest.name } } as unknown as T;
  }
  return rest as unknown as T;
};

// payload_bin of an exported Artifact, when the loader restored it from the stored file
// (sstix-loader.ts). Undefined otherwise, and always with SSTIX switched off.
export const sstixArtifactPayloadBin = (instance: Record<string, any>): string | undefined => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    return undefined;
  }
  return getSstixExportData(instance)?.payloadBin;
};

// ---------------------------------------------------------------- exchange bundle

const SSTIX_EXTENSION_KEYS = [STIX_EXT_SSTIX_E01, STIX_EXT_SSTIX_E02, STIX_EXT_SSTIX_E03];

type ExchangeObject = { id: string; extensions?: Record<string, unknown> };

export const hasSstixContent = (object: ExchangeObject): boolean => {
  const extensions = object.extensions ?? {};
  return SSTIX_EXTENSION_KEYS.some((key) => Object.prototype.hasOwnProperty.call(extensions, key));
};

export interface SstixExchangeBundle {
  type: 'bundle';
  id: string;
  objects: (ExchangeObject | SstixDefinitionObject)[];
}

// An internal object of the platform (a user, a group, the settings, a connector, the
// unresolved binding record of this module) and an internal relationship (a membership, a
// role of a group) are not for exchange. The platform converts an internal object to an
// object with its ID, type and name and nothing else; that is not a STIX object. The type
// is read from OpenCTI's own extension entry, where the converter puts the stored type.
const isInternal = (object: ExchangeObject): boolean => {
  const entry = object.extensions?.[STIX_EXT_OCTI] as { type?: unknown } | undefined;
  const type = entry?.type;
  return typeof type === 'string' && (isInternalObject(type) || isInternalRelationship(type));
};

// A STIX 2.1 bundle for exchange. When at least one object carries SSTIX content, the
// Identity of the definitions' producer and the three Extension Definitions are appended,
// as the package ships them; an object already present under the same ID is not added
// again. Every internal object and internal relationship is left out. Nothing else is
// added, removed or changed. A STIX 2.1 bundle has no spec_version.
export const sstixExchangeBundle = (given: ExchangeObject[]): SstixExchangeBundle => {
  const objects = given.filter((object) => !isInternal(object));
  const result: (ExchangeObject | SstixDefinitionObject)[] = [...objects];
  if (objects.some((object) => hasSstixContent(object))) {
    const present = new Set(objects.map((object) => object.id));
    SSTIX_DEFINITION_OBJECTS.filter((definition) => !present.has(definition.id)).forEach((definition) => result.push(definition));
  }
  return { type: 'bundle', id: `bundle--${uuidv4()}`, objects: result };
};
