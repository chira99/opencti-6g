import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../src/modules/index';
import { convertStoreToStix_2_1 } from '../../../../src/database/stix-2-1-converter';
import { buildCreateEvent, buildUpdateEvent } from '../../../../src/database/stream/stream-utils';
import { prepareSstixCreateInput } from '../../../../src/modules/sstix/sstix-carrier';
import { STIX_EXT_SSTIX_E01, STIX_EXT_SSTIX_E02, STIX_TYPE_SSTIX_OBSERVATION } from '../../../../src/modules/sstix/sstix-constants';
import { buildSstixCreateEvent, buildSstixUpdateEvent } from '../../../../src/modules/sstix/sstix-event';
import { attachSstixExportData, sstixReferencesOf } from '../../../../src/modules/sstix/sstix-loader';
import { ENTITY_TYPE_SSTIX_OBSERVATION } from '../../../../src/modules/sstix/sstix-names';
import { SSTIX_PLATFORM_REFS_KEY } from '../../../../src/modules/sstix/sstix-received';
import { collectSstixReferences, getSstixExportData } from '../../../../src/modules/sstix/sstix-references';
import { INPUT_OBJECTS } from '../../../../src/schema/general';
import { getParentTypes } from '../../../../src/schema/schemaUtils';
import { ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import { STIX_EXT_OCTI } from '../../../../src/types/stix-2-1-extensions';
import type { StoreObject } from '../../../../src/types/store';
import type { AuthContext, AuthUser } from '../../../../src/types/user';
import { e02PayloadOf, loadSstixFixture, noteInputOf, type StixLikeObject } from './sstix-test-utils';

// Stage 1b, step 2: one form on the wire. The SSTIX content of the object of a create or
// update event has the form of an export: references as the current ID of their target,
// and the links of a Note split into the producer's list and the links added on the
// platform. The object held in memory gets the loader's reference map, or the object is read
// back after the write. By default a create event uses the map and an update event is read
// back; the setting names one way for both ("attached", "loaded"). Most tests below use
// "loaded", the last two groups cover "attached" and the default.

// The flag and the setting are read from the configuration. The tests switch them here.
const flag = vi.hoisted(() => ({ enabled: true }));
const settings = vi.hoisted(() => ({ form: undefined as unknown }));
vi.mock('../../../../src/config/conf', async (importOriginal) => {
  const original = await importOriginal<any>();
  const get = original.default.get.bind(original.default);
  original.default.get = (key: string) => (key === 'sstix:live_event_form' ? settings.form : get(key));
  return {
    ...original,
    isFeatureEnabled: (feature: string) => (feature === original.SSTIX_FEATURE_FLAG ? flag.enabled : original.isFeatureEnabled(feature)),
  };
});

// The lookup by any known ID. The tests supply what is stored and visible.
const store = vi.hoisted(() => ({ objects: [] as Record<string, any>[], lookups: [] as string[][] }));
vi.mock('../../../../src/database/engine', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    elFindByIds: async (_context: unknown, _user: unknown, ids: string[]) => {
      store.lookups.push([...ids]);
      return store.objects.filter((object) => ids.includes(object.standard_id) || (object.x_opencti_stix_ids ?? []).some((id: string) => ids.includes(id)));
    },
  };
});

// The load of the platform: what is stored after the write, prepared by the real loader code
const database = vi.hoisted(() => ({ byId: {} as Record<string, Record<string, any>>, loads: [] as string[], fail: false }));
vi.mock('../../../../src/database/middleware', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    storeLoadByIdWithRefs: async (context: unknown, user: unknown, id: string) => {
      database.loads.push(id);
      if (database.fail) {
        throw new Error('search is down');
      }
      const found = database.byId[id];
      if (!found) {
        return null;
      }
      const { attachSstixExportData } = await import('../../../../src/modules/sstix/sstix-loader');
      const loaded = { ...found };
      await attachSstixExportData(context as AuthContext, user as AuthUser, [loaded]);
      return loaded;
    },
  };
});

const context = {} as AuthContext;
const user = { id: 'user', origin: {}, capabilities: [], allowed_marking: [] } as unknown as AuthUser;
const NOTE = ENTITY_TYPE_CONTAINER_NOTE;
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const TIME = '2026-12-08T10:00:00.000Z';
const LATER = '2026-12-08T11:00:00.000Z';
const rrc = loadSstixFixture('rrc-storm');
const noteObject = rrc.find((object) => object.extensions?.[STIX_EXT_SSTIX_E01] && (object.object_refs ?? []).length >= 3) as StixLikeObject;
const resourceObject = rrc.find((object) => object.type === 'infrastructure' && JSON.stringify(object.extensions?.[STIX_EXT_SSTIX_E02] ?? '').includes('note--')) as StixLikeObject;
const observationObject = rrc.find((object) => object.type === STIX_TYPE_SSTIX_OBSERVATION && JSON.stringify(object).includes('infrastructure--')) as StixLikeObject;
// The ID the platform gives an object is not the ID its producer sent
const platformIdOf = (reference: string) => `${reference.split('--')[0]}--${createHash('sha256').update(reference).digest('hex').slice(0, 8)}-0000-5000-8000-000000000000`;
const linkOf = (standardId: string, n: number) => ({ internal_id: uuid(n), standard_id: standardId, entity_type: ENTITY_TYPE_INFRASTRUCTURE });

const stored = (type: string, prepared: Record<string, any>, n: number, more: Record<string, any> = {}): Record<string, any> => ({
  ...prepared,
  entity_type: type,
  parent_types: getParentTypes(type),
  internal_id: uuid(n),
  id: uuid(n),
  created_at: TIME,
  updated_at: TIME,
  modified: TIME,
  ...more,
});
const received = noteObject.object_refs as string[];
const listed = received.map((reference) => platformIdOf(reference));
const ADDED = `infrastructure--${uuid(88)}`;
// A Note as the write holds it in memory: the links in the platform's own order
const noteInMemory = (native: string[], more: Record<string, any> = {}) => {
  return stored(NOTE, prepareSstixCreateInput(NOTE, noteInputOf(noteObject)), 1, { [INPUT_OBJECTS]: native.map((id, index) => linkOf(id, index + 30)), ...more });
};
const resourceInMemory = () => stored(ENTITY_TYPE_INFRASTRUCTURE, prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, {
  stix_id: resourceObject.id,
  name: resourceObject.name,
  created: resourceObject.created,
  modified: resourceObject.modified,
  x_sstix_e02: e02PayloadOf(resourceObject),
}), 2);
const observationInMemory = () => {
  return stored(ENTITY_TYPE_SSTIX_OBSERVATION, prepareSstixCreateInput(ENTITY_TYPE_SSTIX_OBSERVATION, { x_sstix_e03: structuredClone(observationObject) }), 3);
};
// Every object a payload or a list names is stored, under the ID the platform gave it
const storeTargetsOf = (...instances: Record<string, any>[]) => {
  const references = new Set<string>();
  instances.forEach((instance) => sstixReferencesOf(instance).forEach((reference) => references.add(reference)));
  store.objects = [...references].map((reference) => ({ standard_id: platformIdOf(reference), x_opencti_stix_ids: [reference] }));
};
const write = (instance: Record<string, any>) => {
  database.byId[instance.internal_id] = instance;
};
const exportOf = (instance: Record<string, any>) => convertStoreToStix_2_1(instance as any) as Record<string, any>;
// An event as the tests read it: the exported object without its static type
interface EventUnderTest { type: string; data: Record<string, any>; context?: { patch?: { path: string }[] } }
const createEventOf = async (instance: Record<string, any>): Promise<EventUnderTest> => {
  const event = await buildSstixCreateEvent(context, user, instance as StoreObject, (written) => buildCreateEvent(user, written, 'creates', undefined));
  return event as unknown as EventUnderTest;
};
const updateEventOf = async (previous: Record<string, any>, instance: Record<string, any>): Promise<EventUnderTest> => {
  const event = await buildSstixUpdateEvent(context, user, previous as StoreObject, instance as StoreObject, (before, after) => buildUpdateEvent(user, before, after, [], {}));
  return event as unknown as EventUnderTest;
};
const pathsOf = (event: EventUnderTest) => (event.context?.patch ?? []).map((operation) => operation.path);
const E01_PATH = `/extensions/${STIX_EXT_SSTIX_E01}`;

beforeEach(() => {
  flag.enabled = true;
  settings.form = 'loaded';
  store.objects = [];
  store.lookups = [];
  database.byId = {};
  database.loads = [];
  database.fail = false;
});

describe('SSTIX event: an event that needs nothing', () => {
  it('should hand the instance to the builder unchanged, with no query, when SSTIX is switched off', async () => {
    const note = noteInMemory(listed);
    flag.enabled = false;
    const seen: unknown[] = [];
    await buildSstixCreateEvent(context, user, note as StoreObject, (written) => seen.push(written));
    await buildSstixUpdateEvent(context, user, note as StoreObject, note as StoreObject, (before, after) => seen.push(before, after));
    expect(seen.every((instance) => instance === note)).toBe(true);
    expect(database.loads).toEqual([]);
    expect(store.lookups).toEqual([]);
  });

  it('should do the same for an object without SSTIX content', async () => {
    const plain = stored(NOTE, { content: 'plain', standard_id: `note--${uuid(7)}` }, 7);
    const seen: unknown[] = [];
    await buildSstixCreateEvent(context, user, plain as StoreObject, (written) => seen.push(written));
    await buildSstixUpdateEvent(context, user, plain as StoreObject, plain as StoreObject, (before, after) => seen.push(before, after));
    expect(seen.every((instance) => instance === plain)).toBe(true);
    expect(database.loads).toEqual([]);
    expect(store.lookups).toEqual([]);
  });

  it('should do the same inside a draft, from which no event leaves', async () => {
    const note = noteInMemory(listed);
    const seen: unknown[] = [];
    await buildSstixCreateEvent({ draft_context: 'draft' } as unknown as AuthContext, user, note as StoreObject, (written) => seen.push(written));
    expect(seen).toEqual([note]);
    expect(database.loads).toEqual([]);
  });
});

describe('SSTIX event: a created object', () => {
  it('should send an E01 note as an export gives it, not as the write held it', async () => {
    const note = noteInMemory([...listed].reverse());
    storeTargetsOf(note);
    write(note);
    // The form held in memory: references as the producer sent them, the platform's order
    const inMemory = exportOf(note);
    expect(inMemory.object_refs).toEqual([...listed].reverse());
    const inPayload = new Set<string>();
    collectSstixReferences(noteObject.extensions[STIX_EXT_SSTIX_E01], inPayload);
    expect(inPayload.size).toBeGreaterThan(0);
    inPayload.forEach((reference) => expect(JSON.stringify(inMemory.extensions[STIX_EXT_SSTIX_E01])).toContain(reference));

    const event = await createEventOf(note);
    expect(event.type).toEqual('create');
    expect(event.data.object_refs).toEqual(listed);
    inPayload.forEach((reference) => {
      expect(JSON.stringify(event.data.extensions[STIX_EXT_SSTIX_E01])).not.toContain(reference);
      expect(JSON.stringify(event.data.extensions[STIX_EXT_SSTIX_E01])).toContain(platformIdOf(reference));
    });
    expect(SSTIX_PLATFORM_REFS_KEY in event.data.extensions[STIX_EXT_OCTI]).toBe(false);
    expect(JSON.stringify(event.data)).not.toContain('x_sstix_');
    // One load, and the instance of the write is left as it was
    expect(database.loads).toEqual([note.internal_id]);
    expect(getSstixExportData(note)).toBeUndefined();
  });

  it('should send an E02 resource and an observation with their references as current IDs', async () => {
    const resource = resourceInMemory();
    const observation = observationInMemory();
    storeTargetsOf(resource, observation);
    write(resource);
    write(observation);
    const resourceReferences = [...sstixReferencesOf(resource)];
    const observationReferences = [...sstixReferencesOf(observation)];
    expect(resourceReferences.length).toBeGreaterThan(0);
    expect(observationReferences.length).toBeGreaterThan(0);

    const resourceEvent = await createEventOf(resource);
    const resourceText = JSON.stringify(resourceEvent.data.extensions[STIX_EXT_SSTIX_E02]);
    resourceReferences.forEach((reference) => {
      expect(resourceText).not.toContain(reference);
      expect(resourceText).toContain(platformIdOf(reference));
    });

    const observationEvent = await createEventOf(observation);
    const observationText = JSON.stringify(observationEvent.data);
    observationReferences.forEach((reference) => {
      expect(observationText).not.toContain(reference);
      expect(observationText).toContain(platformIdOf(reference));
    });
    // The ID of the observation is the one its producer computed
    expect(observationEvent.data.id).toEqual(observationObject.id);
  });

  it('should leave out a listed object that is not stored yet, and keep its reference inside the payload', async () => {
    const note = noteInMemory(listed.slice(1));
    storeTargetsOf(note);
    store.objects = store.objects.filter((object) => object.standard_id !== listed[0]);
    write(note);
    const event = await createEventOf(note);
    expect(event.data.object_refs).toEqual(listed.slice(1));
    const inPayload = JSON.stringify(noteObject.extensions[STIX_EXT_SSTIX_E01]).includes(received[0]);
    expect(JSON.stringify(event.data.extensions[STIX_EXT_SSTIX_E01]).includes(received[0])).toBe(inPayload);
  });

  it('should send the form held in memory when the load fails, and not fail the write', async () => {
    const note = noteInMemory(listed);
    storeTargetsOf(note);
    write(note);
    database.fail = true;
    const event = await createEventOf(note);
    expect(event.data).toEqual(exportOf(note));
  });
});

describe('SSTIX event: a changed object', () => {
  it('should carry only the change in the patch when a property of an E01 note is edited', async () => {
    const before = noteInMemory(listed);
    const after = noteInMemory(listed, { attribute_abstract: 'added on the platform', updated_at: LATER });
    storeTargetsOf(before);
    write(after);
    // Without the loaded form on both sides the patch would rewrite the SSTIX entry
    const event = await updateEventOf(before, after);
    expect(event.type).toEqual('update');
    expect(pathsOf(event).sort()).toEqual(['/abstract', `/extensions/${STIX_EXT_OCTI}/updated_at`].sort());
    expect(event.data.object_refs).toEqual(listed);
    // The form before the change got the reference map on a copy
    expect(getSstixExportData(before)).toBeUndefined();
    expect(database.loads).toEqual([after.internal_id]);
  });

  it('should name a link added on the platform as platform-added, and leave the SSTIX entry alone', async () => {
    const before = noteInMemory(listed);
    const after = noteInMemory([...listed, ADDED], { updated_at: LATER });
    storeTargetsOf(before);
    write(after);
    const event = await updateEventOf(before, after);
    expect(event.data.object_refs).toEqual([...listed, ADDED]);
    expect(event.data.extensions[STIX_EXT_OCTI][SSTIX_PLATFORM_REFS_KEY]).toEqual([ADDED]);
    expect(pathsOf(event).some((path) => path.startsWith(E01_PATH))).toBe(false);
    expect(pathsOf(event)).toContain(`/object_refs/${listed.length}`);
    expect(pathsOf(event)).toContain(`/extensions/${STIX_EXT_OCTI}/${SSTIX_PLATFORM_REFS_KEY}`);
  });

  it('should take a removed platform link out of both places', async () => {
    const before = noteInMemory([...listed, ADDED]);
    const after = noteInMemory(listed, { updated_at: LATER });
    storeTargetsOf(before);
    write(after);
    const event = await updateEventOf(before, after);
    expect(event.data.object_refs).toEqual(listed);
    expect(SSTIX_PLATFORM_REFS_KEY in event.data.extensions[STIX_EXT_OCTI]).toBe(false);
    expect(pathsOf(event).some((path) => path.startsWith(E01_PATH))).toBe(false);
    expect(pathsOf(event)).toContain(`/object_refs/${listed.length}`);
  });

  it('should send a link to an object the producer lists, added after the object arrived, as a link of the producer', async () => {
    // "Links second": the Note was stored before its last listed object and is linked to it now
    const before = noteInMemory(listed.slice(0, -1));
    const after = noteInMemory(listed);
    storeTargetsOf(before);
    write(after);
    const event = await updateEventOf(before, after);
    // The whole list of the producer, in its order, and nothing marked as added on the platform
    expect(event.data.object_refs).toEqual(listed);
    expect(event.data.extensions[STIX_EXT_OCTI][SSTIX_PLATFORM_REFS_KEY]).toBeUndefined();
    // The event says what changed: the Note lists the object now
    expect(pathsOf(event)).toContain(`/object_refs/${listed.length - 1}`);
    expect(database.fail).toBe(false);
    // The time of the producer is not the time of the link
    expect(event.data.modified).toEqual(exportOf(before).modified);
  });

  it('should send the form held in memory when the loaded form shows no difference', async () => {
    const before = noteInMemory(listed);
    const after = noteInMemory(listed, { attribute_abstract: 'added on the platform' });
    storeTargetsOf(before);
    // What is stored equals the form before the change: the builder refuses an empty patch
    write(before);
    const event = await updateEventOf(before, after);
    expect(event.data.abstract).toEqual('added on the platform');
    expect(pathsOf(event)).toContain('/abstract');
  });
});

describe('SSTIX event: the reference map without the load (the setting "attached", and the default for a create event)', () => {
  it('should give the same references and the same split with one lookup and no load', async () => {
    const note = noteInMemory([ADDED, ...[...listed].reverse()]);
    storeTargetsOf(note);
    write(note);
    const loaded = await createEventOf(note);
    store.lookups = [];
    database.loads = [];
    settings.form = undefined;
    const attached = await createEventOf(note);
    expect(database.loads).toEqual([]);
    expect(store.lookups).toHaveLength(1);
    expect(attached.data.object_refs).toEqual([...listed, ADDED]);
    expect(attached.data.extensions[STIX_EXT_OCTI][SSTIX_PLATFORM_REFS_KEY]).toEqual([ADDED]);
    expect(attached.data.extensions[STIX_EXT_SSTIX_E01]).toEqual(loaded.data.extensions[STIX_EXT_SSTIX_E01]);
    expect(attached.data.object_refs).toEqual(loaded.data.object_refs);
    expect(getSstixExportData(note)).toBeUndefined();
  });

  it('should build the event of a link to a listed object from the map, although both forms resolve the same list', async () => {
    settings.form = 'attached';
    const before = noteInMemory(listed.slice(0, -1));
    const after = noteInMemory(listed);
    storeTargetsOf(before);
    const event = await updateEventOf(before, after);
    expect(database.loads).toEqual([]);
    expect(event.data.object_refs).toEqual(listed);
    expect(event.data.extensions[STIX_EXT_OCTI][SSTIX_PLATFORM_REFS_KEY]).toBeUndefined();
    expect(pathsOf(event)).toEqual([`/object_refs/${listed.length - 1}`]);
    // The export of the Note is the same with the link and without it, apart from platform times
    const exported = async (note: Record<string, any>) => {
      const copy = { ...note };
      await attachSstixExportData(context, user, [copy]);
      return exportOf(copy);
    };
    expect(await exported(after)).toEqual(await exported(before));
  });

  it('should not read a created object back with "attached", with no value and with an unknown value', async () => {
    const note = noteInMemory(listed);
    storeTargetsOf(note);
    write(note);
    settings.form = 'attached';
    await createEventOf(note);
    settings.form = undefined;
    await createEventOf(note);
    settings.form = 'something else';
    await createEventOf(note);
    expect(database.loads).toEqual([]);
  });

  it('should carry the time held in memory when a link is added with "attached", and not name it in the patch', async () => {
    // The write path holds the object of a label or link change with the updated_at it had
    // before; the stored time is set by the search engine. Stock events do the same.
    const before = noteInMemory(listed);
    const after = noteInMemory([...listed, ADDED]);
    const stored = noteInMemory([...listed, ADDED], { updated_at: LATER });
    storeTargetsOf(before);
    write(stored);
    settings.form = 'attached';
    const event = await updateEventOf(before, after);
    expect(database.loads).toEqual([]);
    expect(event.data.object_refs).toEqual([...listed, ADDED]);
    expect(event.data.extensions[STIX_EXT_OCTI][SSTIX_PLATFORM_REFS_KEY]).toEqual([ADDED]);
    expect(event.data.extensions[STIX_EXT_OCTI].updated_at).toEqual(exportOf(before).extensions[STIX_EXT_OCTI].updated_at);
    expect(pathsOf(event)).not.toContain(`/extensions/${STIX_EXT_OCTI}/updated_at`);
    settings.form = 'loaded';
    const loaded = await updateEventOf(before, after);
    expect(pathsOf(loaded)).toContain(`/extensions/${STIX_EXT_OCTI}/updated_at`);
  });
});

// Stage 1b, step 4: the default reads an update event back, so that it carries the stored time
describe('SSTIX event: the default, the map for a create event and the stored object for an update event', () => {
  it('should read the object of an update event back once, and carry the stored time in the event and its patch', async () => {
    const before = noteInMemory(listed);
    const after = noteInMemory([...listed, ADDED]);
    const stored = noteInMemory([...listed, ADDED], { updated_at: LATER });
    storeTargetsOf(before);
    write(stored);
    settings.form = undefined;
    const event = await updateEventOf(before, after);
    expect(database.loads).toEqual([after.internal_id]);
    expect(event.data.object_refs).toEqual([...listed, ADDED]);
    expect(event.data.extensions[STIX_EXT_OCTI][SSTIX_PLATFORM_REFS_KEY]).toEqual([ADDED]);
    expect(event.data.extensions[STIX_EXT_OCTI].updated_at).toEqual(exportOf(stored).extensions[STIX_EXT_OCTI].updated_at);
    expect(event.data.extensions[STIX_EXT_OCTI].updated_at).not.toEqual(exportOf(before).extensions[STIX_EXT_OCTI].updated_at);
    expect(pathsOf(event)).toContain(`/extensions/${STIX_EXT_OCTI}/updated_at`);
  });

  it('should give a create event and an update event the same form of the SSTIX content', async () => {
    const note = noteInMemory([ADDED, ...[...listed].reverse()]);
    storeTargetsOf(note);
    write(note);
    settings.form = undefined;
    const created = await createEventOf(note);
    expect(database.loads).toEqual([]);
    const updated = await updateEventOf(noteInMemory(listed), note);
    expect(database.loads).toEqual([note.internal_id]);
    expect(updated.data.object_refs).toEqual(created.data.object_refs);
    expect(updated.data.extensions[STIX_EXT_SSTIX_E01]).toEqual(created.data.extensions[STIX_EXT_SSTIX_E01]);
    expect(updated.data.extensions[STIX_EXT_OCTI][SSTIX_PLATFORM_REFS_KEY]).toEqual(created.data.extensions[STIX_EXT_OCTI][SSTIX_PLATFORM_REFS_KEY]);
  });

  it('should treat an unknown value as the default', async () => {
    const before = noteInMemory(listed);
    const after = noteInMemory([...listed, ADDED]);
    storeTargetsOf(before);
    write(after);
    settings.form = 'something else';
    await updateEventOf(before, after);
    expect(database.loads).toEqual([after.internal_id]);
  });

  it('should send the update event in the form held in memory when the load fails, and not fail the write', async () => {
    const before = noteInMemory(listed);
    const after = noteInMemory([...listed, ADDED]);
    storeTargetsOf(before);
    write(after);
    database.fail = true;
    settings.form = undefined;
    const event = await updateEventOf(before, after);
    expect(event.data.object_refs).toContain(ADDED);
  });
});
