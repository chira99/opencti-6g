import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../../../src/modules/index';
import { convertStoreToStix_2_1 } from '../../../../src/database/stix-2-1-converter';
import { prepareSstixCreateInput } from '../../../../src/modules/sstix/sstix-carrier';
import { STIX_EXT_SSTIX_E01, STIX_EXT_SSTIX_E02 } from '../../../../src/modules/sstix/sstix-constants';
import { sstixNoteObjectRefs, sstixNotePlatformRefs, sstixProducerModified } from '../../../../src/modules/sstix/sstix-export';
import { captureSstixReceived, SSTIX_PLATFORM_REFS_KEY, SSTIX_RECEIVED_KEY } from '../../../../src/modules/sstix/sstix-received';
import { setSstixExportData } from '../../../../src/modules/sstix/sstix-references';
import { INPUT_OBJECTS } from '../../../../src/schema/general';
import { getParentTypes } from '../../../../src/schema/schemaUtils';
import { ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import { STIX_EXT_OCTI } from '../../../../src/types/stix-2-1-extensions';
import { Stix2Splitter } from '../../../../src/utils/stix2-splitter';
import { e02PayloadOf, loadSstixFixture, noteInputOf, type StixLikeObject } from './sstix-test-utils';

// Step 7: two things an export says and an import reads.
// - "modified" of an E01 Note or E02 resource is the time its producer gave; the
//   platform's time of the last change is updated_at in OpenCTI's own extension entry.
// - A link added to an E01 Note on the platform is exported in object_refs and named in
//   OpenCTI's own extension entry, so that the receiving platform does not store it as
//   part of what the producer sent.

// The flag is read from the configuration when the platform starts. The tests switch it here.
const flag = vi.hoisted(() => ({ enabled: true }));
vi.mock('../../../../src/config/conf', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    isFeatureEnabled: (feature: string) => (feature === original.SSTIX_FEATURE_FLAG ? flag.enabled : original.isFeatureEnabled(feature)),
  };
});

afterEach(() => {
  flag.enabled = true;
});

const NOTE = ENTITY_TYPE_CONTAINER_NOTE;
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const PRODUCER_TIME = '2026-11-17T00:00:00.000Z';
const PLATFORM_TIME = '2026-12-01T10:32:50.337Z';
const rrc = loadSstixFixture('rrc-storm');
const noteObject = rrc.find((object) => object.extensions?.[STIX_EXT_SSTIX_E01] && (object.object_refs ?? []).length >= 3) as StixLikeObject;
const resourceObject = rrc.find((object) => object.type === 'infrastructure' && object.extensions?.[STIX_EXT_SSTIX_E02]) as StixLikeObject;
const platformIdOf = (reference: string) => `${reference.split('--')[0]}--${createHash('sha256').update(reference).digest('hex').slice(0, 8)}-0000-5000-8000-000000000000`;

// A stored object as the loader hands it to the converter: the platform set its own
// "modified" when it stored the object
const stored = (type: string, prepared: Record<string, any>, more: Record<string, any> = {}): Record<string, any> => ({
  ...prepared,
  entity_type: type,
  parent_types: getParentTypes(type),
  internal_id: uuid(1),
  id: uuid(1),
  created_at: PLATFORM_TIME,
  updated_at: PLATFORM_TIME,
  modified: PLATFORM_TIME,
  ...more,
});
const storedNote = (object: StixLikeObject = noteObject, more: Record<string, any> = {}) => stored(NOTE, prepareSstixCreateInput(NOTE, noteInputOf(object)), more);
const storedResource = (more: Record<string, any> = {}) => stored(ENTITY_TYPE_INFRASTRUCTURE, prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, {
  stix_id: resourceObject.id,
  name: resourceObject.name,
  created: resourceObject.created,
  modified: resourceObject.modified,
  x_sstix_e02: e02PayloadOf(resourceObject),
}), more);
const exportOf = (instance: Record<string, any>) => convertStoreToStix_2_1(instance as any) as Record<string, any>;

describe('SSTIX export: the time of the producer and the time of the platform', () => {
  it('should have the packaged objects carry the producer time that the tests expect', () => {
    expect(noteObject.modified).toEqual(PRODUCER_TIME);
    expect(resourceObject.modified).toEqual(PRODUCER_TIME);
    expect(storedNote().x_sstix_producer_modified).toEqual(PRODUCER_TIME);
  });

  it('should export the producer time as modified of an E01 note, and the platform time as updated_at', () => {
    const exported = exportOf(storedNote());
    expect(exported.modified).toEqual(PRODUCER_TIME);
    expect(exported.extensions[STIX_EXT_OCTI].updated_at).toEqual(PLATFORM_TIME);
  });

  it('should do the same for an E02 resource', () => {
    const exported = exportOf(storedResource());
    expect(exported.modified).toEqual(PRODUCER_TIME);
    expect(exported.extensions[STIX_EXT_OCTI].updated_at).toEqual(PLATFORM_TIME);
  });

  it('should keep the producer time when the object was changed on the platform afterwards', () => {
    const later = '2026-12-05T08:00:00.000Z';
    const exported = exportOf(storedNote(noteObject, { modified: later, updated_at: later, attribute_abstract: 'added on the platform' }));
    expect(exported.modified).toEqual(PRODUCER_TIME);
    expect(exported.extensions[STIX_EXT_OCTI].updated_at).toEqual(later);
    expect(exported.abstract).toEqual('added on the platform');
  });

  it('should export the time of the platform for an object without a stored producer time', () => {
    expect(sstixProducerModified({ entity_type: NOTE, modified: PLATFORM_TIME })).toBeUndefined();
    expect(sstixProducerModified({ x_sstix_producer_modified: null })).toBeUndefined();
    const plain = stored(NOTE, { content: 'plain', standard_id: `note--${uuid(7)}` });
    expect(exportOf(plain).modified).toEqual(PLATFORM_TIME);
    const withoutTime = storedNote(noteObject, { x_sstix_producer_modified: undefined });
    expect(exportOf(withoutTime).modified).toEqual(PLATFORM_TIME);
  });

  it('should export the time of the platform with SSTIX switched off', () => {
    const note = storedNote();
    flag.enabled = false;
    expect(sstixProducerModified(note)).toBeUndefined();
    expect(exportOf(note).modified).toEqual(PLATFORM_TIME);
  });
});

describe('SSTIX export: the links that were added on the platform', () => {
  const received = (noteObject.object_refs as string[]).slice(0, 3);
  const refs = Object.fromEntries(received.map((reference) => [reference, platformIdOf(reference)]));
  const ADDED = `infrastructure--${uuid(88)}`;
  const linkOf = (standardId: string, n: number) => ({ internal_id: uuid(n), standard_id: standardId, entity_type: ENTITY_TYPE_INFRASTRUCTURE });
  const noteWith = (native: string[]) => {
    const note = storedNote({ ...noteObject, object_refs: received }, { [INPUT_OBJECTS]: native.map((id, index) => linkOf(id, index + 30)) });
    setSstixExportData(note, { refs });
    return note;
  };
  const listed = received.map((reference) => platformIdOf(reference));

  it('should name the added link in the entry of OpenCTI, and nowhere inside the SSTIX entry', () => {
    const exported = exportOf(noteWith([ADDED, ...listed]));
    expect(exported.object_refs).toEqual([...listed, ADDED]);
    expect(exported.extensions[STIX_EXT_OCTI][SSTIX_PLATFORM_REFS_KEY]).toEqual([ADDED]);
    expect(SSTIX_PLATFORM_REFS_KEY).toEqual('platform_object_refs');
    expect(JSON.stringify(exported.extensions[STIX_EXT_SSTIX_E01])).not.toContain(ADDED);
    expect(JSON.stringify(exported)).not.toContain('x_sstix_');
  });

  it('should say nothing when no link was added', () => {
    const exported = exportOf(noteWith(listed));
    expect(exported.object_refs).toEqual(listed);
    expect(SSTIX_PLATFORM_REFS_KEY in exported.extensions[STIX_EXT_OCTI]).toBe(false);
    expect(sstixNotePlatformRefs(noteWith(listed), listed)).toEqual({});
  });

  it('should split the links the same way as object_refs lists them', () => {
    const second = `infrastructure--${uuid(89)}`;
    const note = noteWith([second, listed[2], ADDED, listed[0], listed[1]]);
    const native = [second, listed[2], ADDED, listed[0], listed[1]];
    expect(sstixNoteObjectRefs(note, native)).toEqual([...listed, second, ADDED]);
    expect(sstixNotePlatformRefs(note, native)).toEqual({ [SSTIX_PLATFORM_REFS_KEY]: [second, ADDED] });
  });

  it('should count every link as added when the producer listed none', () => {
    const note = storedNote({ ...noteObject, object_refs: [] }, { [INPUT_OBJECTS]: [linkOf(ADDED, 30)] });
    setSstixExportData(note, { refs: {} });
    const exported = exportOf(note);
    expect(exported.object_refs).toEqual([ADDED]);
    expect(exported.extensions[STIX_EXT_OCTI][SSTIX_PLATFORM_REFS_KEY]).toEqual([ADDED]);
  });

  it('should say nothing without the loader, for a note without E01, and with SSTIX switched off', () => {
    const withoutLoader = storedNote({ ...noteObject, object_refs: received });
    expect(sstixNotePlatformRefs(withoutLoader, [ADDED, ...listed])).toEqual({});
    const plain = { entity_type: NOTE, content: 'plain' };
    setSstixExportData(plain, { refs });
    expect(sstixNotePlatformRefs(plain, [ADDED])).toEqual({});
    const note = noteWith([ADDED, ...listed]);
    flag.enabled = false;
    expect(sstixNotePlatformRefs(note, [ADDED, ...listed])).toEqual({});
    expect(SSTIX_PLATFORM_REFS_KEY in exportOf(note).extensions[STIX_EXT_OCTI]).toBe(false);
  });
});

describe('SSTIX import: the links that another platform added', () => {
  const ADDED = `infrastructure--${uuid(88)}`;
  const producerRefs = (noteObject.object_refs as string[]).slice(0, 3);
  const incoming = (marker: unknown): Record<string, any> => ({
    ...structuredClone(noteObject),
    object_refs: [...producerRefs, ADDED],
    extensions: {
      [STIX_EXT_SSTIX_E01]: structuredClone(noteObject.extensions[STIX_EXT_SSTIX_E01]),
      [STIX_EXT_OCTI]: { extension_type: 'property-extension', ...(marker === undefined ? {} : { [SSTIX_PLATFORM_REFS_KEY]: marker }) },
    },
  });

  it('should leave the named entries out of what the producer sent', () => {
    const note = incoming([ADDED]);
    captureSstixReceived(note);
    expect(note[SSTIX_RECEIVED_KEY].object_refs).toEqual(producerRefs);
    // The note itself still links all of them
    expect(note.object_refs).toEqual([...producerRefs, ADDED]);
  });

  it('should handle a note without the property as before', () => {
    const note = incoming(undefined);
    captureSstixReceived(note);
    expect(note[SSTIX_RECEIVED_KEY].object_refs).toEqual([...producerRefs, ADDED]);
    const withoutOpenctiEntry: Record<string, any> = { ...structuredClone(noteObject), object_refs: [...producerRefs, ADDED] };
    captureSstixReceived(withoutOpenctiEntry);
    expect(withoutOpenctiEntry[SSTIX_RECEIVED_KEY].object_refs).toEqual([...producerRefs, ADDED]);
  });

  it('should ignore a value that is not a list, and an entry that object_refs does not have', () => {
    const wrongType = incoming('not a list');
    captureSstixReceived(wrongType);
    expect(wrongType[SSTIX_RECEIVED_KEY].object_refs).toEqual([...producerRefs, ADDED]);
    const unknownEntry = incoming([`infrastructure--${uuid(99)}`]);
    captureSstixReceived(unknownEntry);
    expect(unknownEntry[SSTIX_RECEIVED_KEY].object_refs).toEqual([...producerRefs, ADDED]);
  });

  it('should not read the property on a note without E01', () => {
    const plain: Record<string, any> = { type: 'note', id: `note--${uuid(5)}`, object_refs: [ADDED], extensions: { [STIX_EXT_OCTI]: { [SSTIX_PLATFORM_REFS_KEY]: [ADDED] } } };
    captureSstixReceived(plain);
    expect(SSTIX_RECEIVED_KEY in plain).toBe(false);
  });

  it('should keep the split through the bundle splitter of the platform', () => {
    const target = { type: 'infrastructure', spec_version: '2.1', id: ADDED, name: 'added on the other platform' };
    const others = rrc.filter((object) => producerRefs.includes(object.id) || object.id === noteObject.created_by_ref);
    const note = incoming([ADDED]);
    const bundle = { type: 'bundle', id: `bundle--${uuid(1)}`, objects: [...structuredClone(others), target, note] };
    const { bundles } = new Stix2Splitter().splitBundleWithExpectations(JSON.stringify(bundle));
    const split = (bundles as string[]).map((raw) => JSON.parse(raw).objects[0]).find((object) => object.id === noteObject.id) as Record<string, any>;
    expect(split[SSTIX_RECEIVED_KEY].object_refs).toEqual(producerRefs);
    expect(split.object_refs).toContain(ADDED);
  });

  it('should give the same split again after export on the receiving platform', () => {
    // What the receiving platform stores: the list of the producer, and all four links
    const note = incoming([ADDED]);
    captureSstixReceived(note);
    const refs = Object.fromEntries(producerRefs.map((reference) => [reference, platformIdOf(reference)]));
    const second = storedNote(
      { ...noteObject, object_refs: note[SSTIX_RECEIVED_KEY].object_refs },
      { [INPUT_OBJECTS]: [...producerRefs.map((reference) => platformIdOf(reference)), ADDED].map((id, index) => ({ internal_id: uuid(index + 30), standard_id: id })) },
    );
    expect(second.x_sstix_object_refs).toEqual(producerRefs);
    setSstixExportData(second, { refs });
    const exported = exportOf(second);
    expect(exported.object_refs).toEqual([...producerRefs.map((reference) => platformIdOf(reference)), ADDED]);
    expect(exported.extensions[STIX_EXT_OCTI][SSTIX_PLATFORM_REFS_KEY]).toEqual([ADDED]);
  });
});
