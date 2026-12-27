import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../src/modules/index';
import { convertStoreToStix_2_1 } from '../../../../src/database/stix-2-1-converter';
import createSchema from '../../../../src/graphql/schema';
import { sstixExchangeBundleByIds, SSTIX_EXCHANGE_BUNDLE_MAX_IDS } from '../../../../src/modules/sstix/sstix-bundle-domain';
import { prepareSstixCreateInput } from '../../../../src/modules/sstix/sstix-carrier';
import { STIX_EXT_SSTIX_E01, STIX_EXT_SSTIX_E02, STIX_EXT_SSTIX_E03, STIX_TYPE_SSTIX_OBSERVATION } from '../../../../src/modules/sstix/sstix-constants';
import { SSTIX_DEFINITION_OBJECTS } from '../../../../src/modules/sstix/sstix-definitions';
import { hasSstixContent, sstixExchangeBundle, sstixMarkingToStix, sstixNoteObjectRefs } from '../../../../src/modules/sstix/sstix-export';
import {
  attachSstixExportData,
  restoreSstixArtifactPayload,
  SSTIX_ARTIFACT_PAYLOAD_DEFAULT_MAX_BYTES,
  SSTIX_LOAD_ARTIFACT_PAYLOAD,
  sstixArtifactPayloadMaxBytes,
  sstixReferencesOf,
} from '../../../../src/modules/sstix/sstix-loader';
import { ENTITY_TYPE_SSTIX_OBSERVATION, ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING } from '../../../../src/modules/sstix/sstix-names';
import {
  applySstixReferences,
  collectSstixReferences,
  getSstixExportData,
  isSstixReference,
  setSstixExportData,
  SSTIX_IDENTITY_PROPERTIES,
} from '../../../../src/modules/sstix/sstix-references';
import { INPUT_OBJECTS } from '../../../../src/schema/general';
import {
  ENTITY_TYPE_CAPABILITY,
  ENTITY_TYPE_CONNECTOR,
  ENTITY_TYPE_GROUP,
  ENTITY_TYPE_ROLE,
  ENTITY_TYPE_SETTINGS,
  ENTITY_TYPE_USER,
  isInternalObject,
} from '../../../../src/schema/internalObject';
import { isInternalRelationship, RELATION_MEMBER_OF } from '../../../../src/schema/internalRelationship';
import { getParentTypes } from '../../../../src/schema/schemaUtils';
import { ENTITY_HASHED_OBSERVABLE_ARTIFACT } from '../../../../src/schema/stixCyberObservable';
import { ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import { ENTITY_TYPE_LABEL, ENTITY_TYPE_MARKING_DEFINITION } from '../../../../src/schema/stixMetaObject';
import { STIX_EXT_OCTI, STIX_EXT_OCTI_SCO } from '../../../../src/types/stix-2-1-extensions';
import type { AuthContext, AuthUser } from '../../../../src/types/user';
import { loadSstixFixture, noteInputOf, readJsonFile, SSTIX_FIXTURE_NAMES, SSTIX_FIXTURES_DIR, SSTIX_SCHEMAS_DIR, type StixLikeObject } from './sstix-test-utils';

// Step 6: what an SSTIX export adds. References inside payloads written with the current
// ID of their target, object_refs of an E01 Note from the producer's list, the bytes of an
// Artifact, the STIX form of a marking definition, and the exchange bundle.

// The flag is read from the configuration when the platform starts. The tests switch it here.
const flag = vi.hoisted(() => ({ enabled: true }));
const settings = vi.hoisted(() => ({ cap: undefined as unknown }));
vi.mock('../../../../src/config/conf', async (importOriginal) => {
  const original = await importOriginal<any>();
  const get = original.default.get.bind(original.default);
  original.default.get = (key: string) => (key === 'sstix:artifact_payload_max_bytes' ? settings.cap : get(key));
  return {
    ...original,
    isFeatureEnabled: (feature: string) => (feature === original.SSTIX_FEATURE_FLAG ? flag.enabled : original.isFeatureEnabled(feature)),
  };
});

// The lookup by any known ID. The tests supply what is stored and visible.
const store = vi.hoisted(() => ({ objects: [] as Record<string, any>[], lookups: [] as string[][], fail: false }));
vi.mock('../../../../src/database/engine', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    elFindByIds: async (_context: unknown, _user: unknown, ids: string[]) => {
      store.lookups.push([...ids]);
      if (store.fail) {
        throw new Error('search is down');
      }
      return store.objects.filter((object) => ids.includes(object.standard_id) || (object.x_opencti_stix_ids ?? []).some((id: string) => ids.includes(id)));
    },
  };
});

// The file store. The tests supply the files.
const files = vi.hoisted(() => ({ byId: {} as Record<string, Buffer>, sizeCalls: [] as string[], reads: [] as string[] }));
vi.mock('../../../../src/database/raw-file-storage', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    getFileSize: async (_user: unknown, id: string) => {
      files.sizeCalls.push(id);
      if (!files.byId[id]) {
        throw new Error('no such file');
      }
      return files.byId[id].length;
    },
    getFileContent: async (id: string, encoding: BufferEncoding) => {
      files.reads.push(id);
      return files.byId[id]?.toString(encoding);
    },
  };
});

// The loader of the platform, for the entry point
const loader = vi.hoisted(() => ({ calls: [] as { ids: string[]; opts: Record<string, unknown> }[], objects: [] as Record<string, any>[] }));
vi.mock('../../../../src/database/middleware', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    stixLoadByIds: async (_context: unknown, _user: unknown, ids: string[], opts: Record<string, unknown>) => {
      loader.calls.push({ ids: [...ids], opts });
      return ids.flatMap((id) => loader.objects.filter((object) => object.id === id || (object.aliases ?? []).includes(id)));
    },
  };
});

const context = {} as AuthContext;
const user = { id: 'user', capabilities: [], allowed_marking: [{ internal_id: 'marking-green' }] } as unknown as AuthUser;
const NOTE = ENTITY_TYPE_CONTAINER_NOTE;
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const rrc = loadSstixFixture('rrc-storm');
const everyFixtureObject = (): StixLikeObject[] => SSTIX_FIXTURE_NAMES.flatMap((name) => loadSstixFixture(name));
const payloadsOf = (object: StixLikeObject): unknown[] => {
  if (object.type === STIX_TYPE_SSTIX_OBSERVATION) {
    const { type: _type, id: _id, spec_version: _version, extensions: _extensions, object_marking_refs: _markings, ...body } = object;
    return [body];
  }
  return [object.extensions?.[STIX_EXT_SSTIX_E01], object.extensions?.[STIX_EXT_SSTIX_E02]].filter((payload) => payload !== undefined);
};
// A stored note as the loader hands it to the converter
const storedNoteOf = (object: StixLikeObject, more: Record<string, any> = {}): Record<string, any> => ({
  ...prepareSstixCreateInput(NOTE, noteInputOf(object)),
  entity_type: NOTE,
  parent_types: getParentTypes(NOTE),
  internal_id: uuid(1),
  id: uuid(1),
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
  x_opencti_stix_ids: [object.id],
  ...more,
});
const e01Notes = rrc.filter((object) => object.extensions?.[STIX_EXT_SSTIX_E01]);
const noteWithRefs = e01Notes.find((object) => (object.object_refs ?? []).length >= 3) as StixLikeObject;
const linked = (standardId: string, n: number) => ({ internal_id: uuid(n), standard_id: standardId, entity_type: ENTITY_TYPE_INFRASTRUCTURE });
const plain = { type: 'infrastructure', id: `infrastructure--${uuid(1)}`, name: 'plain', extensions: { [STIX_EXT_OCTI]: { extension_type: 'property-extension' } } };

beforeEach(() => {
  flag.enabled = true;
  settings.cap = undefined;
  store.objects = [];
  store.lookups = [];
  store.fail = false;
  files.byId = {};
  files.sizeCalls = [];
  files.reads = [];
  loader.calls = [];
  loader.objects = [];
});

describe('SSTIX export: references inside a payload', () => {
  it('should take a string for a reference only when it has the form of a STIX ID', () => {
    expect(isSstixReference('note--6e98340e-4a10-434c-91f8-8614cfca3be7')).toBe(true);
    expect(isSstixReference('sstix-observation--6e98340e-4a10-534c-91f8-8614cfca3be7')).toBe(true);
    ['note--6e98340e', 'urn:sstix:0.1.1:e01', 'Note--6e98340e-4a10-434c-91f8-8614cfca3be7', ' note--6e98340e-4a10-434c-91f8-8614cfca3be7', '', 'alarm-event'].forEach((text) => {
      expect(isSstixReference(text), text).toBe(false);
    });
    expect(isSstixReference(7)).toBe(false);
    expect(isSstixReference(null)).toBe(false);
  });

  it('should find every reference of the packaged payloads, all of them objects of their bundle', () => {
    let total = 0;
    SSTIX_FIXTURE_NAMES.forEach((name) => {
      const objects = loadSstixFixture(name);
      const ids = new Set(objects.map((object) => object.id));
      objects.forEach((object) => payloadsOf(object).forEach((payload) => {
        const found = new Set<string>();
        collectSstixReferences(payload, found);
        total += found.size;
        found.forEach((reference) => expect(ids.has(reference), `${name} ${object.id} ${reference}`).toBe(true));
      }));
    });
    expect(total).toBeGreaterThan(500);
  });

  it('should rewrite a resolved reference and leave everything else as it is', () => {
    const payload = {
      evidence_ref: 'note--6e98340e-4a10-434c-91f8-8614cfca3be7',
      subject_refs: ['infrastructure--0cac7f8f-f155-41bf-a963-049c8eeca4e6', 'identity--b0a7ecff-e4d6-4675-9b2a-28217d82db92'],
      nested: [{ resource_ref: 'infrastructure--0cac7f8f-f155-41bf-a963-049c8eeca4e6', text: 'see note--6e98340e-4a10-434c-91f8-8614cfca3be7', count: 3, flag: true, nothing: null }],
      'note--6e98340e-4a10-434c-91f8-8614cfca3be7': 'a property name is never rewritten',
    };
    const before = structuredClone(payload);
    const refs = {
      'note--6e98340e-4a10-434c-91f8-8614cfca3be7': 'note--11111111-1111-5111-8111-111111111111',
      'infrastructure--0cac7f8f-f155-41bf-a963-049c8eeca4e6': 'infrastructure--22222222-2222-5222-8222-222222222222',
    };
    expect(applySstixReferences(payload, refs)).toEqual({
      evidence_ref: 'note--11111111-1111-5111-8111-111111111111',
      subject_refs: ['infrastructure--22222222-2222-5222-8222-222222222222', 'identity--b0a7ecff-e4d6-4675-9b2a-28217d82db92'],
      nested: [{ resource_ref: 'infrastructure--22222222-2222-5222-8222-222222222222', text: 'see note--6e98340e-4a10-434c-91f8-8614cfca3be7', count: 3, flag: true, nothing: null }],
      'note--6e98340e-4a10-434c-91f8-8614cfca3be7': 'a property name is never rewritten',
    });
    // The stored payload is not touched
    expect(payload).toEqual(before);
  });

  it('should never rewrite inside a property that an ID is computed from', () => {
    expect([...SSTIX_IDENTITY_PROPERTIES].sort()).toEqual([
      'identifier_kind', 'identifier_value', 'interpretation_version', 'namespace', 'projection_key', 'record_key', 'scope_contexts', 'scope_type', 'source_key',
    ]);
    const id = 'note--6e98340e-4a10-434c-91f8-8614cfca3be7';
    const payload = {
      source_key: { source_namespace: 'urn:x', record_locator: id },
      projection_key: id,
      interpretation_version: id,
      record: { record_key: { record_locator: id }, origin_ref: id },
      scoped_identifiers: [{ identifier_kind: 'gnb-id', identifier_value: id, namespace: id, scope_type: 'network', scope_contexts: [{ kind: 'plmn', key: id }], evidence_ref: id }],
    };
    const found = new Set<string>();
    collectSstixReferences(payload, found);
    expect([...found]).toEqual([id]);
    const rewritten = applySstixReferences(payload, { [id]: 'note--11111111-1111-5111-8111-111111111111' });
    expect(rewritten).toEqual({
      ...payload,
      record: { record_key: { record_locator: id }, origin_ref: 'note--11111111-1111-5111-8111-111111111111' },
      scoped_identifiers: [{ ...payload.scoped_identifiers[0], evidence_ref: 'note--11111111-1111-5111-8111-111111111111' }],
    });
  });

  it('should have no packaged payload with a reference inside such a property', () => {
    const inside = (value: unknown, under: boolean, hits: string[]): void => {
      if (Array.isArray(value)) {
        value.forEach((item) => inside(item, under, hits));
      } else if (value !== null && typeof value === 'object') {
        Object.entries(value).forEach(([name, item]) => inside(item, under || SSTIX_IDENTITY_PROPERTIES.has(name), hits));
      } else if (under && isSstixReference(value)) {
        hits.push(value);
      }
    };
    const hits: string[] = [];
    everyFixtureObject().forEach((object) => payloadsOf(object).forEach((payload) => inside(payload, false, hits)));
    expect(hits).toEqual([]);
  });

  it('should give back an equal payload when every reference maps to itself', () => {
    everyFixtureObject().forEach((object) => payloadsOf(object).forEach((payload) => {
      const found = new Set<string>();
      collectSstixReferences(payload, found);
      const refs = Object.fromEntries([...found].map((reference) => [reference, reference]));
      expect(applySstixReferences(payload, refs), object.id).toEqual(payload);
    }));
  });
});

describe('SSTIX export: what the loader attaches', () => {
  const target = (incoming: string, n: number, more: Record<string, any> = {}) => ({
    internal_id: uuid(n), standard_id: `${incoming.split('--')[0]}--${uuid(n)}`, x_opencti_stix_ids: [incoming], ...more,
  });

  it('should look up the references of a payload and of the received object_refs once, and keep the answer on the instance', async () => {
    const note = storedNoteOf(noteWithRefs);
    const serialised = JSON.stringify(note);
    const references = [...sstixReferencesOf(note)];
    noteWithRefs.object_refs.forEach((reference: string) => expect(references).toContain(reference));
    store.objects = references.map((reference, index) => target(reference, index + 10));
    const plain = { internal_id: uuid(2), entity_type: ENTITY_TYPE_INFRASTRUCTURE, standard_id: `infrastructure--${uuid(2)}` };
    await attachSstixExportData(context, user, [note, plain]);
    expect(store.lookups.length).toEqual(1);
    expect([...store.lookups[0]].sort()).toEqual([...references].sort());
    const data = getSstixExportData(note);
    expect(Object.keys(data?.refs ?? {}).sort()).toEqual([...references].sort());
    references.forEach((reference, index) => expect(data?.refs[reference]).toEqual(`${reference.split('--')[0]}--${uuid(index + 10)}`));
    expect(getSstixExportData(plain)).toBeUndefined();
    // Nothing that is stored or serialised changes
    expect(JSON.stringify(note)).toEqual(serialised);
  });

  it('should not search when no instance has SSTIX content, and do nothing with SSTIX switched off', async () => {
    await attachSstixExportData(context, user, [{ internal_id: uuid(2), entity_type: ENTITY_TYPE_INFRASTRUCTURE }]);
    expect(store.lookups).toEqual([]);
    const note = storedNoteOf(noteWithRefs);
    flag.enabled = false;
    await attachSstixExportData(context, user, [note]);
    expect(store.lookups).toEqual([]);
    expect(getSstixExportData(note)).toBeUndefined();
  });

  it('should leave out a reference with no visible target, and one that two stored objects know', async () => {
    const note = storedNoteOf(noteWithRefs);
    const [first, second, third] = noteWithRefs.object_refs as string[];
    store.objects = [target(first, 10), target(second, 11), target(second, 12)];
    await attachSstixExportData(context, user, [note]);
    const refs = getSstixExportData(note)?.refs ?? {};
    expect(refs[first]).toEqual(`${first.split('--')[0]}--${uuid(10)}`);
    expect(second in refs).toBe(false);
    expect(third in refs).toBe(false);
  });

  it('should resolve a reference that already is the current ID to itself', async () => {
    const observation = rrc.find((object) => object.type === STIX_TYPE_SSTIX_OBSERVATION) as StixLikeObject;
    const note = storedNoteOf(e01Notes.find((object) => (object.object_refs ?? []).includes(observation.id)) as StixLikeObject);
    store.objects = [{ internal_id: uuid(20), standard_id: observation.id, x_opencti_stix_ids: [] }];
    await attachSstixExportData(context, user, [note]);
    expect(getSstixExportData(note)?.refs).toEqual({ [observation.id]: observation.id });
  });

  it('should not fail the load when the search fails', async () => {
    store.fail = true;
    const note = storedNoteOf(noteWithRefs);
    await expect(attachSstixExportData(context, user, [note])).resolves.toBeUndefined();
    expect(getSstixExportData(note)).toBeUndefined();
  });
});

describe('SSTIX export: the STIX 2.1 form of an E01 note', () => {
  const exportedIdOf = (reference: string) => `${reference.split('--')[0]}--${createHash('sha256').update(reference).digest('hex').slice(0, 8)}-0000-5000-8000-000000000000`;

  it('should write every resolved reference of the payload with the current ID of its target', () => {
    const note = storedNoteOf(noteWithRefs);
    const references = [...sstixReferencesOf(note)];
    const refs = Object.fromEntries(references.map((reference) => [reference, exportedIdOf(reference)]));
    setSstixExportData(note, { refs });
    const exported: Record<string, any> = convertStoreToStix_2_1(note as any);
    expect(exported.extensions[STIX_EXT_SSTIX_E01]).toEqual(applySstixReferences(noteWithRefs.extensions[STIX_EXT_SSTIX_E01], refs));
    const left = new Set<string>();
    collectSstixReferences(exported.extensions[STIX_EXT_SSTIX_E01], left);
    references.forEach((reference) => expect(left.has(reference), reference).toBe(false));
    // The stored payload still has the references as received
    expect(JSON.parse(note.x_sstix_e01)).toEqual(noteWithRefs.extensions[STIX_EXT_SSTIX_E01]);
    expect(Object.keys(exported).filter((key) => key.startsWith('x_sstix'))).toEqual([]);
  });

  it('should emit the payload as stored without the loader, and nothing of it with SSTIX switched off', () => {
    const note = storedNoteOf(noteWithRefs);
    expect((convertStoreToStix_2_1(note as any) as Record<string, any>).extensions[STIX_EXT_SSTIX_E01]).toEqual(noteWithRefs.extensions[STIX_EXT_SSTIX_E01]);
    setSstixExportData(note, { refs: { [noteWithRefs.object_refs[0]]: 'note--11111111-1111-5111-8111-111111111111' } });
    flag.enabled = false;
    expect(STIX_EXT_SSTIX_E01 in (convertStoreToStix_2_1(note as any) as Record<string, any>).extensions).toBe(false);
  });

  it('should export object_refs as the producer sent them: order kept, each entry as the current ID', () => {
    const received = noteWithRefs.object_refs as string[];
    const refs = Object.fromEntries(received.map((reference) => [reference, exportedIdOf(reference)]));
    // The platform holds the same links in another order
    const native = [...received].reverse().map((reference, index) => linked(exportedIdOf(reference), index + 30));
    const note = storedNoteOf(noteWithRefs, { [INPUT_OBJECTS]: native });
    setSstixExportData(note, { refs });
    expect((convertStoreToStix_2_1(note as any) as Record<string, any>).object_refs).toEqual(received.map((reference) => exportedIdOf(reference)));
  });

  it('should keep the ID of the note itself, which the platform cannot link', () => {
    const own = `note--${uuid(77)}`;
    const received = [noteWithRefs.object_refs[0], noteWithRefs.id, noteWithRefs.object_refs[1]];
    const note = storedNoteOf({ ...noteWithRefs, object_refs: received }, { standard_id: own });
    const refs = { [received[0]]: exportedIdOf(received[0]), [noteWithRefs.id]: own, [received[2]]: exportedIdOf(received[2]) };
    const native = [linked(exportedIdOf(received[2]), 31), linked(exportedIdOf(received[0]), 30)];
    expect(sstixNoteObjectRefs(note, native.map((object) => object.standard_id))).toEqual(native.map((object) => object.standard_id));
    setSstixExportData(note, { refs });
    expect(sstixNoteObjectRefs(note, native.map((object) => object.standard_id))).toEqual([exportedIdOf(received[0]), own, exportedIdOf(received[2])]);
  });

  it('should append what was linked on the platform after import', () => {
    const received = (noteWithRefs.object_refs as string[]).slice(0, 2);
    const note = storedNoteOf({ ...noteWithRefs, object_refs: received });
    setSstixExportData(note, { refs: Object.fromEntries(received.map((reference) => [reference, exportedIdOf(reference)])) });
    const added = `infrastructure--${uuid(88)}`;
    const native = [added, exportedIdOf(received[1]), exportedIdOf(received[0])];
    expect(sstixNoteObjectRefs(note, native)).toEqual([exportedIdOf(received[0]), exportedIdOf(received[1]), added]);
  });

  it('should leave out an entry whose target is absent or not visible to the user', () => {
    const received = (noteWithRefs.object_refs as string[]).slice(0, 3);
    const note = storedNoteOf({ ...noteWithRefs, object_refs: received });
    // The lookup, made with the rights of the user, did not return the second target
    setSstixExportData(note, { refs: { [received[0]]: exportedIdOf(received[0]), [received[2]]: exportedIdOf(received[2]) } });
    expect(sstixNoteObjectRefs(note, [exportedIdOf(received[0]), exportedIdOf(received[2])])).toEqual([exportedIdOf(received[0]), exportedIdOf(received[2])]);
    const links = [linked(exportedIdOf(received[0]), 30), linked(exportedIdOf(received[2]), 32)];
    const exported: Record<string, any> = convertStoreToStix_2_1({ ...note, [INPUT_OBJECTS]: links } as any);
    // The copy made above does not carry the loader's data: the native list is used
    expect(exported.object_refs).toEqual([exportedIdOf(received[0]), exportedIdOf(received[2])]);
  });

  it('should use the native list for a note without E01, without the loader, and with SSTIX switched off', () => {
    const native = [`infrastructure--${uuid(1)}`, `infrastructure--${uuid(2)}`];
    const plain = { entity_type: NOTE, content: 'plain', x_sstix_object_refs: ['infrastructure--0cac7f8f-f155-41bf-a963-049c8eeca4e6'] };
    setSstixExportData(plain, { refs: { 'infrastructure--0cac7f8f-f155-41bf-a963-049c8eeca4e6': `infrastructure--${uuid(9)}` } });
    expect(sstixNoteObjectRefs(plain, native)).toEqual(native);
    const note = storedNoteOf(noteWithRefs);
    expect(sstixNoteObjectRefs(note, native)).toEqual(native);
    setSstixExportData(note, { refs: Object.fromEntries((noteWithRefs.object_refs as string[]).map((reference) => [reference, exportedIdOf(reference)])) });
    flag.enabled = false;
    expect(sstixNoteObjectRefs(note, native)).toEqual(native);
  });
});

describe('SSTIX export: resources and observations', () => {
  it('should write the resolved references of an E02 entry and of an observation body', () => {
    const carrier = rrc.find((object) => object.extensions?.[STIX_EXT_SSTIX_E02]) as StixLikeObject;
    const stored: Record<string, any> = {
      ...prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, { name: carrier.name, x_sstix_e02: structuredClone(carrier.extensions[STIX_EXT_SSTIX_E02]) }),
      entity_type: ENTITY_TYPE_INFRASTRUCTURE,
      parent_types: getParentTypes(ENTITY_TYPE_INFRASTRUCTURE),
      internal_id: uuid(3),
      id: uuid(3),
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: '2026-12-01T10:00:00.000Z',
    };
    const evidence = carrier.extensions[STIX_EXT_SSTIX_E02].scoped_identifiers[0].evidence_ref as string;
    setSstixExportData(stored, { refs: { [evidence]: 'note--11111111-1111-5111-8111-111111111111' } });
    const exported: Record<string, any> = convertStoreToStix_2_1(stored as any);
    expect(exported.extensions[STIX_EXT_SSTIX_E02].scoped_identifiers[0].evidence_ref).toEqual('note--11111111-1111-5111-8111-111111111111');
    expect(exported.id).toEqual(stored.standard_id);

    const observation = rrc.find((object) => object.type === STIX_TYPE_SSTIX_OBSERVATION && JSON.stringify(object).includes('infrastructure--')) as StixLikeObject;
    const storedObservation: Record<string, any> = {
      ...prepareSstixCreateInput(ENTITY_TYPE_SSTIX_OBSERVATION, { x_sstix_e03: structuredClone(observation) }),
      entity_type: ENTITY_TYPE_SSTIX_OBSERVATION,
      parent_types: getParentTypes(ENTITY_TYPE_SSTIX_OBSERVATION),
      internal_id: uuid(4),
      id: uuid(4),
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: '2026-12-01T10:00:00.000Z',
    };
    const references = [...sstixReferencesOf(storedObservation)];
    expect(references.length).toBeGreaterThan(0);
    const refs = Object.fromEntries(references.map((reference) => [reference, `${reference.split('--')[0]}--${uuid(5)}`]));
    setSstixExportData(storedObservation, { refs });
    const { extensions, ...rest }: Record<string, any> = convertStoreToStix_2_1(storedObservation as any);
    const { extensions: _received, ...received } = observation;
    expect(rest).toEqual(applySstixReferences(received, refs));
    // The ID and the three properties it is computed from are as received
    expect(rest.id).toEqual(observation.id);
    expect(rest.source_key).toEqual(observation.source_key);
    expect(Object.keys(extensions).sort()).toEqual([STIX_EXT_OCTI, STIX_EXT_OCTI_SCO, STIX_EXT_SSTIX_E03].sort());
  });
});

describe('SSTIX export: marking definition', () => {
  const markingOf = (definitionType: string, definition: string): any => ({
    internal_id: uuid(6),
    id: uuid(6),
    standard_id: `marking-definition--${uuid(6)}`,
    entity_type: ENTITY_TYPE_MARKING_DEFINITION,
    parent_types: getParentTypes(ENTITY_TYPE_MARKING_DEFINITION),
    definition_type: definitionType,
    definition,
    created: '2026-11-17T00:00:00.000Z',
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    x_opencti_order: 0,
    x_opencti_color: '#ffffff',
  });

  it('should export a statement without modified and with its definition', () => {
    const exported: Record<string, any> = convertStoreToStix_2_1(markingOf('statement', 'Constructed fixture data for offline research validation.'));
    expect('modified' in exported).toBe(false);
    expect(exported.definition_type).toEqual('statement');
    expect(exported.definition).toEqual({ statement: 'Constructed fixture data for offline research validation.' });
    expect(exported.name).toEqual('Constructed fixture data for offline research validation.');
    expect(exported.created).toEqual('2026-11-17T00:00:00.000Z');
  });

  it('should take only modified away from another marking type', () => {
    const exported: Record<string, any> = convertStoreToStix_2_1(markingOf('TLP', 'TLP:GREEN'));
    expect('modified' in exported).toBe(false);
    expect('definition' in exported).toBe(false);
    expect(exported.name).toEqual('TLP:GREEN');
  });

  it('should be the object of the platform with SSTIX switched off', () => {
    const withFlag: Record<string, any> = convertStoreToStix_2_1(markingOf('statement', 'A statement.'));
    flag.enabled = false;
    const exported: Record<string, any> = convertStoreToStix_2_1(markingOf('statement', 'A statement.'));
    expect(exported.modified).toEqual('2026-12-01T10:00:00.000Z');
    expect('definition' in exported).toBe(false);
    const { definition: _definition, ...rest } = withFlag;
    const { modified: _modified, ...stock } = exported;
    expect(rest).toEqual(stock);
    const marking = { name: 'A statement.', definition_type: 'statement', modified: 'x' };
    expect(sstixMarkingToStix(marking)).toBe(marking);
  });
});

describe('SSTIX export: the bytes of an Artifact', () => {
  const BYTES = Buffer.from('{"records": [1, 2, 3]}', 'utf-8');
  const SHA = createHash('sha256').update(BYTES).digest('hex');
  const CAP = 1024;
  const artifactOf = (more: Record<string, any> = {}): Record<string, any> => ({
    internal_id: uuid(7),
    id: uuid(7),
    standard_id: `artifact--${uuid(7)}`,
    entity_type: ENTITY_HASHED_OBSERVABLE_ARTIFACT,
    parent_types: getParentTypes(ENTITY_HASHED_OBSERVABLE_ARTIFACT),
    mime_type: 'application/json',
    hashes: { 'SHA-256': SHA },
    x_opencti_files: [{ id: 'import/Artifact/a/artifact.bin', name: 'artifact.bin' }],
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    ...more,
  });
  beforeEach(() => {
    files.byId = { 'import/Artifact/a/artifact.bin': BYTES, 'import/Artifact/a/other.bin': Buffer.from('other', 'utf-8') };
  });

  it('should read the file back when its hash is the one of the Artifact', async () => {
    expect(await restoreSstixArtifactPayload(user, artifactOf(), CAP)).toEqual(BYTES.toString('base64'));
    expect(files.sizeCalls).toEqual(['import/Artifact/a/artifact.bin']);
    expect(files.reads).toEqual(['import/Artifact/a/artifact.bin']);
  });

  it('should not touch the file store for an Artifact with a url or a stored payload_bin, or for another type', async () => {
    expect(await restoreSstixArtifactPayload(user, artifactOf({ url: 'https://example.org/a' }), CAP)).toBeUndefined();
    expect(await restoreSstixArtifactPayload(user, artifactOf({ payload_bin: 'AAAA' }), CAP)).toBeUndefined();
    expect(await restoreSstixArtifactPayload(user, artifactOf({ entity_type: 'StixFile' }), CAP)).toBeUndefined();
    expect(await restoreSstixArtifactPayload(user, artifactOf({ x_opencti_files: [] }), CAP)).toBeUndefined();
    expect(files.sizeCalls).toEqual([]);
    expect(files.reads).toEqual([]);
  });

  it('should not read a file that is larger than the cap', async () => {
    expect(await restoreSstixArtifactPayload(user, artifactOf(), BYTES.length - 1)).toBeUndefined();
    expect(files.sizeCalls).toEqual(['import/Artifact/a/artifact.bin']);
    expect(files.reads).toEqual([]);
    expect(await restoreSstixArtifactPayload(user, artifactOf(), BYTES.length)).toEqual(BYTES.toString('base64'));
  });

  it('should not take a file whose hash differs, and take the one that matches among several', async () => {
    expect(await restoreSstixArtifactPayload(user, artifactOf({ hashes: { 'SHA-256': 'f'.repeat(64) } }), CAP)).toBeUndefined();
    const two = artifactOf({ x_opencti_files: [{ id: 'import/Artifact/a/other.bin' }, { id: 'import/Artifact/a/artifact.bin' }] });
    expect(await restoreSstixArtifactPayload(user, two, CAP)).toEqual(BYTES.toString('base64'));
    expect(await restoreSstixArtifactPayload(user, artifactOf({ hashes: { 'SHA-256': SHA.toUpperCase() } }), CAP)).toEqual(BYTES.toString('base64'));
  });

  it('should take the one file of an Artifact without a SHA-256, and none when it has two', async () => {
    expect(await restoreSstixArtifactPayload(user, artifactOf({ hashes: { MD5: 'x' } }), CAP)).toEqual(BYTES.toString('base64'));
    const two = artifactOf({ hashes: {}, x_opencti_files: [{ id: 'import/Artifact/a/other.bin' }, { id: 'import/Artifact/a/artifact.bin' }] });
    expect(await restoreSstixArtifactPayload(user, two, CAP)).toBeUndefined();
  });

  it('should not read a file whose markings the user does not hold, or a file that is gone', async () => {
    const marked = (markings: string[]) => artifactOf({ x_opencti_files: [{ id: 'import/Artifact/a/artifact.bin', file_markings: markings }] });
    expect(await restoreSstixArtifactPayload(user, marked(['marking-red']), CAP)).toBeUndefined();
    expect(files.sizeCalls).toEqual([]);
    expect(await restoreSstixArtifactPayload(user, marked(['marking-green']), CAP)).toEqual(BYTES.toString('base64'));
    expect(await restoreSstixArtifactPayload(user, artifactOf({ x_opencti_files: [{ id: 'import/Artifact/a/gone.bin' }] }), CAP)).toBeUndefined();
  });

  it('should read the cap from the configuration, 5 MiB when it is not set', () => {
    expect(SSTIX_ARTIFACT_PAYLOAD_DEFAULT_MAX_BYTES).toEqual(5242880);
    expect(sstixArtifactPayloadMaxBytes()).toEqual(5242880);
    settings.cap = 1000;
    expect(sstixArtifactPayloadMaxBytes()).toEqual(1000);
    settings.cap = '';
    expect(sstixArtifactPayloadMaxBytes()).toEqual(5242880);
    settings.cap = 'many';
    expect(sstixArtifactPayloadMaxBytes()).toEqual(5242880);
  });

  it('should restore the bytes only for a load that asks for them, and export them as payload_bin', async () => {
    const quiet = artifactOf();
    await attachSstixExportData(context, user, [quiet]);
    expect(files.sizeCalls).toEqual([]);
    expect(getSstixExportData(quiet)).toBeUndefined();
    expect('payload_bin' in JSON.parse(JSON.stringify(convertStoreToStix_2_1(quiet as any)))).toBe(false);

    const asked = artifactOf();
    await attachSstixExportData(context, user, [asked], { [SSTIX_LOAD_ARTIFACT_PAYLOAD]: true });
    const exported: Record<string, any> = convertStoreToStix_2_1(asked as any);
    expect(exported.payload_bin).toEqual(BYTES.toString('base64'));
    expect(createHash('sha256').update(Buffer.from(exported.payload_bin, 'base64')).digest('hex')).toEqual(exported.hashes['SHA-256']);
    // The bytes are not a stored attribute of the instance
    expect(asked.payload_bin).toBeUndefined();
    expect(JSON.stringify(asked)).not.toContain(BYTES.toString('base64'));

    settings.cap = BYTES.length - 1;
    const capped = artifactOf();
    await attachSstixExportData(context, user, [capped], { [SSTIX_LOAD_ARTIFACT_PAYLOAD]: true });
    expect((convertStoreToStix_2_1(capped as any) as Record<string, any>).payload_bin).toBeUndefined();

    settings.cap = undefined;
    flag.enabled = false;
    const off = artifactOf();
    await attachSstixExportData(context, user, [off], { [SSTIX_LOAD_ARTIFACT_PAYLOAD]: true });
    expect((convertStoreToStix_2_1(off as any) as Record<string, any>).payload_bin).toBeUndefined();
  });
});

describe('SSTIX export: the exchange bundle', () => {
  const packaged = readJsonFile(`${SSTIX_SCHEMAS_DIR}extension-definitions.bundle.json`).objects as StixLikeObject[];

  it('should append the producer Identity and the three definitions, as the package ships them, when an object has SSTIX content', () => {
    const note = e01Notes[0];
    const bundle = sstixExchangeBundle([plain, note]);
    expect(Object.keys(bundle)).toEqual(['type', 'id', 'objects']);
    expect(bundle.type).toEqual('bundle');
    expect(bundle.id).toMatch(/^bundle--[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(bundle.objects.slice(0, 2)).toEqual([plain, note]);
    const added = bundle.objects.slice(2) as StixLikeObject[];
    expect(added.map((object) => object.type)).toEqual(['identity', 'extension-definition', 'extension-definition', 'extension-definition']);
    expect(added).toEqual([packaged.find((object) => object.type === 'identity'), ...packaged.filter((object) => object.type === 'extension-definition')]);
    expect(added).toEqual(SSTIX_DEFINITION_OBJECTS);
    expect(added.slice(1).map((object) => object.id).sort()).toEqual([STIX_EXT_SSTIX_E01, STIX_EXT_SSTIX_E02, STIX_EXT_SSTIX_E03].sort());
    added.slice(1).forEach((definition) => expect(definition.created_by_ref).toEqual(added[0].id));
  });

  it('should add nothing to a bundle without SSTIX content, and nothing twice', () => {
    expect(sstixExchangeBundle([plain]).objects).toEqual([plain]);
    expect(sstixExchangeBundle([]).objects).toEqual([]);
    const withAll = sstixExchangeBundle([e01Notes[0], ...packaged]);
    expect(withAll.objects.length).toEqual(1 + packaged.length);
    const withIdentity = sstixExchangeBundle([e01Notes[0], packaged.find((object) => object.type === 'identity') as StixLikeObject]);
    expect(withIdentity.objects.map((object) => object.id).filter((id) => id.startsWith('identity--')).length).toEqual(1);
    expect(withIdentity.objects.length).toEqual(5);
  });

  it('should see SSTIX content in each of the three entries', () => {
    expect(hasSstixContent(plain)).toBe(false);
    expect(hasSstixContent({ id: 'x', extensions: { [STIX_EXT_SSTIX_E01]: {} } })).toBe(true);
    expect(hasSstixContent({ id: 'x', extensions: { [STIX_EXT_SSTIX_E02]: {} } })).toBe(true);
    expect(hasSstixContent({ id: 'x', extensions: { [STIX_EXT_SSTIX_E03]: { extension_type: 'new-sco' } } })).toBe(true);
    expect(hasSstixContent({ id: 'x' })).toBe(false);
  });

  it('should give every packaged bundle back with its own definitions when its objects are assembled again', () => {
    SSTIX_FIXTURE_NAMES.forEach((name) => {
      const objects = loadSstixFixture(name);
      const data = objects.filter((object) => object.type !== 'extension-definition' && object.id !== SSTIX_DEFINITION_OBJECTS[0]?.id);
      const bundle = sstixExchangeBundle(data);
      const byId = (list: { id: string }[]) => [...list].sort((a, b) => a.id.localeCompare(b.id));
      expect(byId(bundle.objects), name).toEqual(byId(objects));
    });
  });
});

// Cases the package does not hold (tests/data/sstix/test-only/export-cases.json, written by
// opencti-integration/tools/build_step6_cases.py). They are built on objects of rrc-storm.
describe('SSTIX export: the unresolved binding record is not for exchange', () => {
  // What the platform's converter gives for the record, as for any internal object: its ID and type
  const record = {
    id: `sstixunresolvedbinding--${uuid(7)}`,
    spec_version: '2.1',
    type: 'sstixunresolvedbinding',
    extensions: { [STIX_EXT_OCTI]: { extension_type: 'property-extension', id: uuid(8), type: ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING } },
  };

  it('should leave the record out of an exchange bundle and keep every other object', () => {
    expect(sstixExchangeBundle([record]).objects).toEqual([]);
    expect(sstixExchangeBundle([plain, record]).objects).toEqual([plain]);
    const note = e01Notes[0];
    const bundle = sstixExchangeBundle([record, note, plain]);
    expect(bundle.objects.slice(0, 2)).toEqual([note, plain]);
    expect(bundle.objects.map((object) => object.id)).not.toContain(record.id);
    expect(bundle.objects).toHaveLength(2 + SSTIX_DEFINITION_OBJECTS.length);
  });

  it('should keep an object of another type whose own entry names a type', () => {
    const other = { ...plain, extensions: { [STIX_EXT_OCTI]: { extension_type: 'property-extension', type: 'Infrastructure' } } };
    expect(sstixExchangeBundle([other]).objects).toEqual([other]);
  });
});

describe('SSTIX export: no internal object is for exchange', () => {
  // What the platform's converter gives for an internal object: its ID, type and name
  const internal = (type: string, n: number, more: Record<string, unknown> = {}) => ({
    id: `${type.toLowerCase()}--${uuid(n)}`,
    spec_version: '2.1',
    type: type.toLowerCase(),
    name: `an internal ${type}`,
    extensions: { [STIX_EXT_OCTI]: { extension_type: 'property-extension', id: uuid(n + 100), type } },
    ...more,
  });
  const internalObjects = [ENTITY_TYPE_USER, ENTITY_TYPE_GROUP, ENTITY_TYPE_ROLE, ENTITY_TYPE_SETTINGS, ENTITY_TYPE_CONNECTOR, ENTITY_TYPE_CAPABILITY]
    .map((type, index) => internal(type, 70 + index));
  // An internal relationship, as the converter gives it: a membership of a user in a group
  const membership = {
    ...internal(RELATION_MEMBER_OF, 80),
    id: `relationship--${uuid(80)}`,
    type: 'internal-relationship',
    relationship_type: RELATION_MEMBER_OF,
    source_ref: internalObjects[0].id,
    target_ref: internalObjects[1].id,
  };

  it('should know the types of the cases as internal, and the types that are exchanged as not internal', () => {
    internalObjects.forEach((object) => expect(isInternalObject(object.extensions[STIX_EXT_OCTI].type)).toBe(true));
    expect(isInternalObject(ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING)).toBe(true);
    expect(isInternalRelationship(RELATION_MEMBER_OF)).toBe(true);
    [ENTITY_TYPE_INFRASTRUCTURE, ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_SSTIX_OBSERVATION, ENTITY_HASHED_OBSERVABLE_ARTIFACT, ENTITY_TYPE_MARKING_DEFINITION, ENTITY_TYPE_LABEL]
      .forEach((type) => expect(isInternalObject(type) || isInternalRelationship(type)).toBe(false));
  });

  it('should leave out every internal object and internal relationship, and keep every other object in its order', () => {
    expect(sstixExchangeBundle(internalObjects).objects).toEqual([]);
    expect(sstixExchangeBundle([membership]).objects).toEqual([]);
    const note = e01Notes[0];
    const bundle = sstixExchangeBundle([internalObjects[0], note, membership, plain, ...internalObjects.slice(1)]);
    expect(bundle.objects.slice(0, 2)).toEqual([note, plain]);
    expect(bundle.objects).toHaveLength(2 + SSTIX_DEFINITION_OBJECTS.length);
    const ids = bundle.objects.map((object) => object.id);
    [...internalObjects, membership].forEach((object) => expect(ids).not.toContain(object.id));
  });

  it('should not append the definitions when only internal objects are asked for, also when one carries an SSTIX entry by mistake', () => {
    const odd = internal(ENTITY_TYPE_USER, 90, {});
    (odd.extensions as Record<string, unknown>)[STIX_EXT_SSTIX_E02] = { extension_type: 'property-extension' };
    expect(sstixExchangeBundle([odd, ...internalObjects]).objects).toEqual([]);
  });

  it('should keep a relationship of a STIX type and a marking definition', () => {
    const relationship = {
      id: `relationship--${uuid(91)}`,
      type: 'relationship',
      relationship_type: 'related-to',
      extensions: { [STIX_EXT_OCTI]: { extension_type: 'property-extension', id: uuid(191), type: 'related-to' } },
    };
    const marking = {
      id: `marking-definition--${uuid(92)}`,
      type: 'marking-definition',
      extensions: { [STIX_EXT_OCTI]: { extension_type: 'property-extension', id: uuid(192), type: ENTITY_TYPE_MARKING_DEFINITION } },
    };
    expect(sstixExchangeBundle([relationship, marking]).objects).toEqual([relationship, marking]);
  });

  it('should keep an object without an own entry, or whose entry names no type', () => {
    const bare = { id: `infrastructure--${uuid(93)}`, type: 'infrastructure' };
    const untyped = { id: `infrastructure--${uuid(94)}`, type: 'infrastructure', extensions: { [STIX_EXT_OCTI]: { extension_type: 'property-extension' } } };
    expect(sstixExchangeBundle([bare, untyped]).objects).toEqual([bare, untyped]);
  });
});

describe('SSTIX export: the test-only cases', () => {
  const file = readJsonFile(`${SSTIX_FIXTURES_DIR}test-only/export-cases.json`);
  const { cases } = file;
  const currentIdOf = (reference: string) => `${reference.split('--')[0]}--${createHash('sha256').update(reference).digest('hex').slice(0, 8)}-0000-5000-8000-000000000000`;

  it('should be built on rrc-storm, with one E01 entry ID and a cap between the two Artifacts', () => {
    expect(file.supporting_bundle).toEqual('rrc-storm');
    expect(file.extension_id_e01).toEqual(STIX_EXT_SSTIX_E01);
    expect(cases['large-artifact'].under_the_cap.bytes).toBeLessThan(file.cap_bytes);
    expect(cases['large-artifact'].bytes).toBeGreaterThan(file.cap_bytes);
  });

  it('added-reference: the list of the producer in its order, then the object linked on the platform after import', () => {
    const { note: noteId, received_object_refs: received, added } = cases['added-reference'];
    const source = rrc.find((object) => object.id === noteId) as StixLikeObject;
    expect(source.object_refs).toEqual(received);
    expect(received).not.toContain(added.id);
    expect(rrc.some((object) => object.id === added.id)).toBe(false);
    // The platform holds the added link first, and the links of the producer in another order
    const native = [linked(added.id, 40), ...[...received].reverse().map((reference: string, index: number) => linked(currentIdOf(reference), index + 41))];
    const note = storedNoteOf(source, { [INPUT_OBJECTS]: native });
    setSstixExportData(note, { refs: Object.fromEntries(received.map((reference: string) => [reference, currentIdOf(reference)])) });
    const exported = convertStoreToStix_2_1(note as any) as Record<string, any>;
    expect(exported.object_refs).toEqual([...received.map((reference: string) => currentIdOf(reference)), added.id]);
    // The stored list of the producer is not what changed
    expect(note.x_sstix_object_refs).toEqual(received);
  });

  it('absent-target: the reference stays as it was sent inside the payload, and object_refs leaves it out', async () => {
    const { objects, absent } = cases['absent-target'];
    const source = objects[0] as StixLikeObject;
    const references = new Set<string>();
    collectSstixReferences(source.extensions[STIX_EXT_SSTIX_E01], references);
    expect(references.has(absent)).toBe(true);
    expect(source.object_refs).toContain(absent);
    // Every other target is stored under another ID; the absent one is not stored
    const others = [...new Set([...references, ...source.object_refs])].filter((reference) => reference !== absent && reference !== source.id);
    store.objects = others.map((reference, index) => ({ internal_id: uuid(index + 50), standard_id: currentIdOf(reference), x_opencti_stix_ids: [reference] }));
    const links = others.filter((reference) => source.object_refs.includes(reference)).map((reference, index) => linked(currentIdOf(reference), index + 50));
    const note = storedNoteOf(source, { [INPUT_OBJECTS]: links });
    await attachSstixExportData(context, user, [note] as any);
    const exported = convertStoreToStix_2_1(note as any) as Record<string, any>;
    const exportedReferences = new Set<string>();
    collectSstixReferences(exported.extensions[STIX_EXT_SSTIX_E01], exportedReferences);
    expect(exportedReferences.has(absent)).toBe(true);
    others.filter((reference) => references.has(reference)).forEach((reference) => {
      expect(exportedReferences.has(currentIdOf(reference))).toBe(true);
      expect(exportedReferences.has(reference)).toBe(false);
    });
    expect(exported.object_refs).toEqual(source.object_refs.filter((reference: string) => reference !== absent && reference !== source.id).map(currentIdOf));
    expect(exported.object_refs).not.toContain(absent);
  });

  it('large-artifact: no bytes above the cap of the case file, the packaged Artifact below it keeps its bytes', async () => {
    const { objects, under_the_cap: under } = cases['large-artifact'];
    const large = objects[0] as StixLikeObject;
    const small = rrc.find((object) => object.id === under.id) as StixLikeObject;
    const stored = (object: StixLikeObject, fileId: string) => ({
      internal_id: uuid(60),
      standard_id: object.id,
      entity_type: ENTITY_HASHED_OBSERVABLE_ARTIFACT,
      parent_types: getParentTypes(ENTITY_HASHED_OBSERVABLE_ARTIFACT),
      hashes: object.hashes,
      x_opencti_files: [{ id: fileId }],
    });
    files.byId = { large: Buffer.from(large.payload_bin, 'base64'), small: Buffer.from(small.payload_bin, 'base64') };
    expect(files.byId.large.length).toEqual(cases['large-artifact'].bytes);
    expect(await restoreSstixArtifactPayload(user, stored(large, 'large'), file.cap_bytes)).toBeUndefined();
    expect(files.reads).toEqual([]);
    expect(await restoreSstixArtifactPayload(user, stored(small, 'small'), file.cap_bytes)).toEqual(small.payload_bin);
  });

  it('plain: an object without SSTIX content gets no definition', () => {
    const object = rrc.find((candidate) => candidate.id === cases.plain.object) as StixLikeObject;
    expect(hasSstixContent(object)).toBe(false);
    expect(sstixExchangeBundle([object]).objects).toEqual([object]);
  });
});

describe('SSTIX export: the entry point', () => {
  const schema = createSchema();

  it('should be a query of the module, behind the knowledge capability and the flag', () => {
    const query = schema.getQueryType()?.getFields() ?? {};
    expect(query.sstixExchangeBundle.type.toString()).toEqual('String');
    expect(query.sstixExchangeBundle.args.map((arg) => `${arg.name}: ${arg.type}`)).toEqual(['ids: [String!]!']);
    expect(typeof query.sstixExchangeBundle.resolve).toEqual('function');
    const directives = (query.sstixExchangeBundle.astNode?.directives ?? []).map((directive) => directive.name.value).sort();
    expect(directives).toEqual(['auth', 'ff']);
  });

  it('should load the objects once each, ask for the bytes of Artifacts, and return the bundle as JSON text', async () => {
    const note = { ...e01Notes[0], aliases: ['note--aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'] };
    loader.objects = [plain, note];
    const text = await sstixExchangeBundleByIds(context, user, [plain.id, note.id, plain.id, 'note--aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', `infrastructure--${uuid(99)}`]);
    expect(loader.calls.length).toEqual(1);
    expect(loader.calls[0].ids).toEqual([plain.id, note.id, 'note--aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', `infrastructure--${uuid(99)}`]);
    expect(loader.calls[0].opts).toEqual({ [SSTIX_LOAD_ARTIFACT_PAYLOAD]: true });
    const bundle = JSON.parse(text);
    expect(bundle.objects.map((object: StixLikeObject) => object.id)).toEqual([plain.id, note.id, ...SSTIX_DEFINITION_OBJECTS.map((object) => object.id)]);
    expect('spec_version' in bundle).toBe(false);
  });

  it('should refuse more IDs than its limit', async () => {
    const ids = Array.from({ length: SSTIX_EXCHANGE_BUNDLE_MAX_IDS + 1 }, (_, index) => `infrastructure--${uuid(index)}`);
    await expect(sstixExchangeBundleByIds(context, user, ids)).rejects.toThrow(/at most 5000 IDs/);
    expect(loader.calls).toEqual([]);
  });
});
