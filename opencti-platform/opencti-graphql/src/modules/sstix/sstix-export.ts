import { v4 as uuidv4 } from 'uuid';
import { isFeatureEnabled, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { STIX_EXT_SSTIX_E01, STIX_EXT_SSTIX_E02, STIX_EXT_SSTIX_E03 } from './sstix-constants';
import { SSTIX_DEFINITION_OBJECTS, type SstixDefinitionObject } from './sstix-definitions';
import { observationExtensionEntry } from './sstix-e03';
import { SSTIX_E01_ATTRIBUTE, SSTIX_E02_ATTRIBUTE, SSTIX_E03_ATTRIBUTE, SSTIX_OBJECT_REFS_ATTRIBUTE } from './sstix-names';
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
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    return nativeRefs;
  }
  const received = instance[SSTIX_OBJECT_REFS_ATTRIBUTE];
  const refs = getSstixExportData(instance)?.refs;
  const hasPayload = typeof instance[SSTIX_E01_ATTRIBUTE] === 'string' && instance[SSTIX_E01_ATTRIBUTE].length > 0;
  if (!hasPayload || !refs || !Array.isArray(received) || received.length === 0) {
    return nativeRefs;
  }
  const result: T[] = [];
  const seen = new Set<string>();
  const add = (id: string | undefined) => {
    if (id !== undefined && !seen.has(id)) {
      seen.add(id);
      result.push(id as T);
    }
  };
  received.forEach((entry: string) => add(Object.prototype.hasOwnProperty.call(refs, entry) ? refs[entry] : undefined));
  nativeRefs.forEach((id) => add(id));
  return result;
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

// A STIX 2.1 bundle for exchange. When at least one object carries SSTIX content, the
// Identity of the definitions' producer and the three Extension Definitions are appended,
// as the package ships them; an object already present under the same ID is not added
// again. Nothing else is added, removed or changed. A STIX 2.1 bundle has no spec_version.
export const sstixExchangeBundle = (objects: ExchangeObject[]): SstixExchangeBundle => {
  const result: (ExchangeObject | SstixDefinitionObject)[] = [...objects];
  if (objects.some((object) => hasSstixContent(object))) {
    const present = new Set(objects.map((object) => object.id));
    SSTIX_DEFINITION_OBJECTS.filter((definition) => !present.has(definition.id)).forEach((definition) => result.push(definition));
  }
  return { type: 'bundle', id: `bundle--${uuidv4()}`, objects: result };
};
