import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../src/modules/index';
import { completeSstixLinks, rememberSstixOpenEntries, SSTIX_LINKS_DEFAULT_CAP, sstixLinksCap, sstixWaitingLinks } from '../../../../src/modules/sstix/sstix-links';
import { setSstixExportData } from '../../../../src/modules/sstix/sstix-references';
import { ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import { ENTITY_TYPE_MARKING_DEFINITION } from '../../../../src/schema/stixMetaObject';
import type { AuthContext, AuthUser } from '../../../../src/types/user';
import { SYSTEM_USER } from '../../../../src/utils/access';

// Stage 1b, the correcting step for "links second": a Note with an E01 payload is linked to
// every stored object that the list of its producer names, also when the object is stored
// after the Note. The store, Redis and the platform's function for a link are replaced by
// small stand-ins here; the two-instance runs measure the real ones.

const flag = vi.hoisted(() => ({ enabled: true }));
const settings = vi.hoisted(() => ({ cap: undefined as unknown }));
vi.mock('../../../../src/config/conf', async (importOriginal) => {
  const original = await importOriginal<any>();
  const get = original.default.get.bind(original.default);
  original.default.get = (key: string) => (key === 'sstix:links_cap' ? settings.cap : get(key));
  return {
    ...original,
    getStoppingState: () => false,
    isFeatureEnabled: (feature: string) => (feature === original.SSTIX_FEATURE_FLAG ? flag.enabled : original.isFeatureEnabled(feature)),
  };
});

// Everything that is stored, and what was asked of it
const world = vi.hoisted(() => ({
  objects: [] as Record<string, any>[],
  lookups: [] as string[][],
  searches: [] as string[][],
  scans: 0,
  links: [] as { from: string; to: string; type: string; user: string; locks: string[] }[],
  removals: [] as { from: string; to: string; type: string; scope: string; user: string }[],
  failing: new Set<string>(),
  sets: new Map<string, Set<string>>(),
  commands: [] as string[],
  redisDown: false,
  // Runs once, when a batch run reads that nothing is pending and before it gets that answer
  whenNothingPending: undefined as undefined | (() => Promise<void>),
}));

vi.mock('../../../../src/database/engine', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    elFindByIds: async (_context: unknown, _user: unknown, ids: string[]) => {
      world.lookups.push([...ids]);
      return world.objects.filter((object) => ids.includes(object.standard_id) || (object.x_opencti_stix_ids ?? []).some((id: string) => ids.includes(id)));
    },
  };
});

// The three filters of the search: a Note lists one of the IDs, is not linked to the object, and is not the object
const matching = (filters: { filters: { key: string[]; values: string[] }[] }) => {
  const [listedIds, linkedTo] = filters.filters.map((filter) => filter.values);
  return world.objects
    .filter((object) => object.entity_type === 'Note' && (object.x_sstix_object_refs ?? []).some((entry: string) => listedIds.includes(entry)))
    .filter((note) => !(note.object ?? []).includes(linkedTo[0]) && note.internal_id !== linkedTo[0])
    .sort((left, right) => left.created_at.localeCompare(right.created_at));
};
vi.mock('../../../../src/database/middleware-loader', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    topEntitiesList: async (_context: unknown, _user: unknown, _types: string[], args: any) => {
      world.searches.push(args.filters.filters[0].values);
      return matching(args.filters).slice(0, args.first);
    },
    countAllThings: async (_context: unknown, _user: unknown, args: any) => matching(args.filters).length,
    fullEntitiesList: async (_context: unknown, _user: unknown, _types: string[], args: any) => {
      world.scans += 1;
      await args.callback(world.objects.filter((object) => object.entity_type === 'Note' && (object.x_sstix_object_refs ?? []).length > 0));
      return [];
    },
  };
});

vi.mock('../../../../src/database/middleware', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    createRelation: async (_context: unknown, user: AuthUser, input: any, opts: any) => {
      if (world.failing.has(input.fromId)) {
        throw new Error('lock timeout');
      }
      world.links.push({ from: input.fromId, to: input.toId, type: input.relationship_type, user: user.id, locks: opts.locks });
      const note = world.objects.find((object) => object.internal_id === input.fromId) as Record<string, any>;
      note.object = [...(note.object ?? []), input.toId];
      return {};
    },
    deleteRelationsByFromAndTo: async (_context: unknown, user: AuthUser, fromId: string, toId: string, type: string, scope: string) => {
      if (world.failing.has(fromId)) {
        throw new Error('SSTIX_EDIT_NOT_ALLOWED');
      }
      world.removals.push({ from: fromId, to: toId, type, scope, user: user.id });
      const note = world.objects.find((object) => object.internal_id === fromId) as Record<string, any>;
      note.object = (note.object ?? []).filter((id: string) => id !== toId);
      return {};
    },
  };
});

vi.mock('../../../../src/database/redis', async (importOriginal) => {
  const original = await importOriginal<any>();
  const setOf = (key: string) => world.sets.get(key) ?? new Set<string>();
  const run = <T>(name: string, action: () => T): Promise<T> => {
    if (world.redisDown) {
      return Promise.reject(new Error('redis is down'));
    }
    world.commands.push(name);
    return Promise.resolve(action());
  };
  const client = {
    smismember: (key: string, ...values: string[]) => run('smismember', () => values.map((value) => (setOf(key).has(value) ? 1 : 0))),
    sismember: (key: string, value: string) => run('sismember', () => (setOf(key).has(value) ? 1 : 0)),
    scard: (key: string) => run('scard', () => setOf(key).size),
    sadd: (key: string, ...values: string[]) => run('sadd', () => {
      world.sets.set(key, new Set([...setOf(key), ...values]));
      return values.length;
    }),
    srem: (key: string, ...values: string[]) => run('srem', () => {
      const kept = setOf(key);
      values.forEach((value) => kept.delete(value));
      world.sets.set(key, kept);
      return values.length;
    }),
    srandmember: async (key: string, count: number) => {
      const values = await run('srandmember', () => [...setOf(key)].slice(0, count));
      if (world.whenNothingPending && values.length <= 1) {
        const then = world.whenNothingPending;
        world.whenNothingPending = undefined;
        await then();
      }
      return values;
    },
  };
  return { ...original, getClientBase: () => client };
});

vi.mock('../../../../src/lock/master-lock', async (importOriginal) => {
  const original = await importOriginal<any>();
  return { ...original, lockResources: async () => ({ unlock: async () => undefined }) };
});

const WAITING = '{sstix_links}:waiting';
const PENDING = '{sstix_links}:pending';
const MARKER = '-built-';
const context = {} as AuthContext;
const user = { id: 'importer', origin: {}, capabilities: [], allowed_marking: [] } as unknown as AuthUser;
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const PRODUCER_ID = `infrastructure--${uuid(900)}`;
const OTHER_ID = `infrastructure--${uuid(901)}`;

const noteOf = (n: number, entries: string[], linked: string[] = []): Record<string, any> => ({
  entity_type: ENTITY_TYPE_CONTAINER_NOTE,
  internal_id: uuid(n),
  standard_id: `note--${uuid(n)}`,
  created_at: `2026-12-09T10:00:${n.toString().padStart(2, '0')}.000Z`,
  x_sstix_e01: '{"kind":"record"}',
  x_sstix_object_refs: entries,
  object: linked,
});
// An object the platform stores under its own ID, with the ID of its producer as another ID
const resourceOf = (n: number, otherIds: string[] = [PRODUCER_ID]): Record<string, any> => ({
  entity_type: ENTITY_TYPE_INFRASTRUCTURE,
  internal_id: uuid(n),
  standard_id: `infrastructure--${uuid(n)}`,
  x_opencti_stix_ids: otherIds,
});
const built = (waiting: string[] = [], pending: string[] = []) => {
  world.sets.set(WAITING, new Set([MARKER, ...waiting]));
  world.sets.set(PENDING, new Set([MARKER, ...pending]));
};
const waitingIds = () => [...(world.sets.get(WAITING) ?? [])].filter((value) => value !== MARKER);
const pendingIds = () => [...(world.sets.get(PENDING) ?? [])].filter((value) => value !== MARKER);
// The batches and the build of the cache run beside the write: wait until they are done
const settled = async (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 20 });

beforeEach(() => {
  flag.enabled = true;
  settings.cap = undefined;
  world.objects = [];
  world.lookups = [];
  world.searches = [];
  world.scans = 0;
  world.links = [];
  world.removals = [];
  world.failing = new Set();
  world.sets = new Map();
  world.commands = [];
  world.redisDown = false;
  world.whenNothingPending = undefined;
});

describe('SSTIX links: a write that nothing waits for', () => {
  it('should ask the cache with two commands and make no search and no lookup', async () => {
    built();
    const resource = resourceOf(1);
    world.objects = [resource];
    await completeSstixLinks(context, user, resource);
    expect(world.commands).toEqual(['smismember', 'scard']);
    expect(world.searches).toEqual([]);
    expect(world.lookups).toEqual([]);
    expect(world.links).toEqual([]);
  });

  it('should do nothing at all with SSTIX switched off, inside a draft, and for an object a Note cannot list', async () => {
    built([PRODUCER_ID]);
    const resource = resourceOf(1);
    world.objects = [noteOf(2, [PRODUCER_ID]), resource];
    flag.enabled = false;
    await completeSstixLinks(context, user, resource);
    flag.enabled = true;
    await completeSstixLinks({ draft_context: 'draft' } as unknown as AuthContext, user, resource);
    await completeSstixLinks(context, user, { ...resource, entity_type: ENTITY_TYPE_MARKING_DEFINITION });
    expect(world.commands).toEqual([]);
    expect(world.links).toEqual([]);
  });

  it('should ask only with the IDs a change added', async () => {
    built();
    const before = resourceOf(1, []);
    const after = resourceOf(1, [PRODUCER_ID]);
    world.objects = [after];
    await completeSstixLinks(context, user, after, after);
    expect(world.commands).toEqual([]);
    await completeSstixLinks(context, user, after, before);
    expect(world.commands).toEqual(['smismember', 'scard']);
  });
});

describe('SSTIX links: an object that arrives after the Notes that list it', () => {
  it('should link each waiting Note as the system user, by the platform function for a link', async () => {
    const resource = resourceOf(1);
    const linked = noteOf(4, [PRODUCER_ID], [resource.internal_id]);
    world.objects = [noteOf(2, [PRODUCER_ID]), noteOf(3, [OTHER_ID, PRODUCER_ID]), linked, noteOf(5, [OTHER_ID]), resource];
    built([PRODUCER_ID, OTHER_ID]);
    await completeSstixLinks(context, user, resource);
    expect(world.links).toEqual([
      { from: uuid(2), to: uuid(1), type: 'object', user: SYSTEM_USER.id, locks: [uuid(1)] },
      { from: uuid(3), to: uuid(1), type: 'object', user: SYSTEM_USER.id, locks: [uuid(1)] },
    ]);
    // What was completed leaves the cache; what another object must bring stays
    expect(waitingIds()).toEqual([OTHER_ID]);
    expect(pendingIds()).toEqual([]);
  });

  it('should match an object on its standard ID and on its other IDs, also when a change adds the ID', async () => {
    const byStandardId = resourceOf(1, []);
    world.objects = [noteOf(2, [byStandardId.standard_id]), byStandardId];
    built([byStandardId.standard_id]);
    await completeSstixLinks(context, user, byStandardId);
    expect(world.links.map((link) => [link.from, link.to])).toEqual([[uuid(2), uuid(1)]]);

    const before = resourceOf(6, []);
    const after = resourceOf(6, [PRODUCER_ID]);
    world.objects = [noteOf(7, [PRODUCER_ID]), after];
    built([PRODUCER_ID]);
    await completeSstixLinks(context, user, after, before);
    expect(world.links.map((link) => [link.from, link.to])).toEqual([[uuid(2), uuid(1)], [uuid(7), uuid(6)]]);
  });

  it('should make no link for an ID that two stored objects know, as an export leaves such an entry alone', async () => {
    const resource = resourceOf(1);
    world.objects = [noteOf(2, [PRODUCER_ID]), resource, resourceOf(8)];
    built([PRODUCER_ID]);
    await completeSstixLinks(context, user, resource);
    expect(world.links).toEqual([]);
    expect(waitingIds()).toEqual([]);
    expect(pendingIds()).toEqual([]);
  });

  it('should not link a Note to itself, and link it to the Notes that list it', async () => {
    const note = noteOf(2, [`note--${uuid(2)}`]);
    world.objects = [noteOf(3, [note.standard_id]), note];
    built([note.standard_id]);
    await completeSstixLinks(context, user, note);
    expect(world.links.map((link) => [link.from, link.to])).toEqual([[uuid(3), uuid(2)]]);
  });

  it('should not fail the write when a link fails, and keep the object pending', async () => {
    // Its own number: the batches remember, for this process, an object they could not complete
    const resource = resourceOf(50);
    world.objects = [noteOf(2, [PRODUCER_ID]), noteOf(3, [PRODUCER_ID]), resource];
    world.failing.add(uuid(2));
    built([PRODUCER_ID]);
    await expect(completeSstixLinks(context, user, resource)).resolves.toBeUndefined();
    expect(world.links.map((link) => link.from)).toEqual([uuid(3)]);
    expect(pendingIds()).toEqual([resource.standard_id]);
    expect(waitingIds()).toEqual([PRODUCER_ID]);
    // The batches try again and then leave the object alone; it stays readable as pending
    await settled(() => expect(world.searches.length).toBeGreaterThanOrEqual(4));
    const status = await sstixWaitingLinks(context);
    expect(status).toEqual({ built: true, waiting_ids: 1, pending_objects: 1, pending_links: 1 });
  });
});

describe('SSTIX links: more Notes than one write links', () => {
  it('should link up to the cap inside the write and complete the rest in batches', async () => {
    settings.cap = 2;
    const resource = resourceOf(1);
    world.objects = [2, 3, 4, 5, 6].map((n) => noteOf(n, [PRODUCER_ID])).concat([resource]);
    built([PRODUCER_ID]);
    await completeSstixLinks(context, user, resource);
    // Inside the write: the two oldest Notes, with the lock of the object the write holds
    expect(world.links.slice(0, 2)).toEqual([
      { from: uuid(2), to: uuid(1), type: 'object', user: SYSTEM_USER.id, locks: [uuid(1)] },
      { from: uuid(3), to: uuid(1), type: 'object', user: SYSTEM_USER.id, locks: [uuid(1)] },
    ]);
    await settled(() => expect(pendingIds()).toEqual([]));
    expect(world.links.map((link) => link.from)).toEqual([2, 3, 4, 5, 6].map((n) => uuid(n)));
    // A batch runs outside the write and holds no lock of its own
    expect(world.links.slice(2).every((link) => link.locks.length === 0)).toBe(true);
    expect(waitingIds()).toEqual([]);
    expect(await sstixWaitingLinks(context)).toEqual({ built: true, waiting_ids: 0, pending_objects: 0, pending_links: 0 });
  });

  it('should read the cap from the setting and fall back to 100', () => {
    expect(sstixLinksCap()).toEqual(SSTIX_LINKS_DEFAULT_CAP);
    expect(SSTIX_LINKS_DEFAULT_CAP).toEqual(100);
    settings.cap = '25';
    expect(sstixLinksCap()).toEqual(25);
    ['', '0', '-3', 'many', '2.5'].forEach((value) => {
      settings.cap = value;
      expect(sstixLinksCap()).toEqual(100);
    });
  });
});

describe('SSTIX links: the cache is missing', () => {
  it('should search the stored Notes itself, although the cache names nothing', async () => {
    const resource = resourceOf(1);
    world.objects = [noteOf(2, [PRODUCER_ID]), resource];
    await completeSstixLinks(context, user, resource);
    expect(world.links.map((link) => [link.from, link.to])).toEqual([[uuid(2), uuid(1)]]);
    // The build that this started runs beside the write
    await settled(() => expect(world.sets.get(PENDING)?.has(MARKER)).toBe(true));
  });

  it('should build the cache again from the stored Notes, and complete what they show as unlinked', async () => {
    const stored = resourceOf(1);
    const arriving = resourceOf(9, [OTHER_ID]);
    // Note 2 lists a stored object it is not linked to, and an object that is not stored
    world.objects = [noteOf(2, [PRODUCER_ID, `infrastructure--${uuid(777)}`]), noteOf(3, [PRODUCER_ID], [stored.internal_id]), stored, arriving];
    await completeSstixLinks(context, user, arriving);
    await settled(() => expect(world.sets.get(WAITING)?.has(MARKER)).toBe(true));
    await settled(() => expect(pendingIds()).toEqual([]));
    expect(world.scans).toEqual(1);
    expect(waitingIds()).toEqual([`infrastructure--${uuid(777)}`]);
    expect(world.links.map((link) => [link.from, link.to])).toEqual([[uuid(2), uuid(1)]]);
    expect((await sstixWaitingLinks(context)).built).toBe(true);
  });

  it('should search the stored Notes when Redis cannot be read, and not fail the write', async () => {
    const resource = resourceOf(1);
    world.objects = [resource];
    world.redisDown = true;
    await expect(completeSstixLinks(context, user, resource)).resolves.toBeUndefined();
    expect(world.lookups.length).toEqual(1);
    expect(world.searches.length).toEqual(1);
    await settled(() => expect(world.scans).toEqual(1));
  });

  it('should say that the cache is not built, and start the build, when the status is read', async () => {
    world.objects = [noteOf(2, [PRODUCER_ID])];
    expect((await sstixWaitingLinks(context)).built).toBe(false);
    await settled(() => expect(world.sets.get(PENDING)?.has(MARKER)).toBe(true));
    expect(await sstixWaitingLinks(context)).toEqual({ built: true, waiting_ids: 1, pending_objects: 0, pending_links: 0 });
  });
});

describe('SSTIX links: a Note with entries it is not linked to', () => {
  // The event of a Note is built from an instance with the loader's map (sstix-event.ts).
  // "linked" are the objects the Note in memory is linked to.
  const writtenWith = (note: Record<string, any>, refs: Record<string, string>, linked: Record<string, any>[] = []) => {
    const written = { ...note, objects: linked, object: linked.map((target) => target.internal_id) };
    setSstixExportData(written, { refs });
    return written;
  };

  it('should put the entries without a target into the cache and look them up once', async () => {
    built();
    const note = noteOf(2, [PRODUCER_ID, OTHER_ID]);
    const other = resourceOf(5, [OTHER_ID]);
    world.objects = [note];
    rememberSstixOpenEntries(note, writtenWith(note, { [OTHER_ID]: other.standard_id }, [other]));
    await completeSstixLinks(context, user, note);
    expect(waitingIds()).toEqual([PRODUCER_ID]);
    // One lookup, of the entries without a target: an object stored meanwhile would be found
    expect(world.lookups).toEqual([[PRODUCER_ID]]);
    expect(world.links).toEqual([]);
    expect(pendingIds()).toEqual([]);
  });

  it('should remember nothing for a Note that is linked to every entry, and for an object without a list', async () => {
    built();
    const note = noteOf(2, [PRODUCER_ID, `note--${uuid(2)}`]);
    const resource = resourceOf(1);
    world.objects = [note, resource];
    // An entry that names the Note itself has a target and is never a link
    rememberSstixOpenEntries(note, writtenWith(note, { [PRODUCER_ID]: resource.standard_id, [`note--${uuid(2)}`]: `note--${uuid(2)}` }, [resource]));
    const plain = { ...noteOf(3, []), x_sstix_e01: undefined, x_sstix_object_refs: [PRODUCER_ID] };
    rememberSstixOpenEntries(plain, writtenWith(plain, {}));
    await completeSstixLinks(context, user, note);
    await completeSstixLinks(context, user, plain);
    expect(world.commands.filter((command) => command === 'sadd')).toEqual([]);
    expect(world.lookups).toEqual([]);
  });

  it('should hand the object to the batches when it was stored between the lookup of the Note and its entry in the cache', async () => {
    built();
    const note = noteOf(2, [PRODUCER_ID]);
    const resource = resourceOf(1);
    // The object is stored: it asked the cache before the Note was in it, and found nothing
    world.objects = [note, resource];
    rememberSstixOpenEntries(note, writtenWith(note, {}));
    await completeSstixLinks(context, user, note);
    // The write of the Note holds the Note; the link is made beside it, with no lock held
    await settled(() => expect(pendingIds()).toEqual([]));
    expect(world.links).toEqual([{ from: uuid(2), to: uuid(1), type: 'object', user: SYSTEM_USER.id, locks: [] }]);
    expect(waitingIds()).toEqual([]);
  });

  it('should see an object that was stored after the links of the Note were resolved and before its event was built', async () => {
    built();
    const note = noteOf(2, [PRODUCER_ID, OTHER_ID]);
    const resource = resourceOf(1);
    const other = resourceOf(5, [OTHER_ID]);
    world.objects = [note, resource, other];
    // The map of the event names both objects; the Note in memory is linked to one of them.
    // The other asked the cache when the Note had not put anything into it, and found nothing.
    rememberSstixOpenEntries(note, writtenWith(note, { [PRODUCER_ID]: resource.standard_id, [OTHER_ID]: other.standard_id }, [other]));
    await completeSstixLinks(context, user, note);
    // Nothing waits for an object that is stored: the entry does not go into the set of waiting IDs
    expect(waitingIds()).toEqual([]);
    expect(world.lookups[0]).toEqual([PRODUCER_ID]);
    await settled(() => expect(pendingIds()).toEqual([]));
    expect(world.links).toEqual([{ from: uuid(2), to: uuid(1), type: 'object', user: SYSTEM_USER.id, locks: [] }]);
    expect(waitingIds()).toEqual([]);
  });

  it('should not ask again for an object the Note is linked to under its stored links only', async () => {
    built();
    const resource = resourceOf(1);
    // The map names the object and the list of objects in memory is short, the stored links are not
    const note = noteOf(2, [PRODUCER_ID], [resource.internal_id]);
    world.objects = [note, resource];
    const written = { ...note, objects: [] };
    setSstixExportData(written, { refs: { [PRODUCER_ID]: resource.standard_id } });
    rememberSstixOpenEntries(note, written);
    await completeSstixLinks(context, user, note);
    expect(world.lookups).toEqual([[PRODUCER_ID]]);
    expect(world.commands.filter((command) => command === 'sadd')).toEqual([]);
    expect(world.links).toEqual([]);
  });

  it('should not lose an object that is handed over while a run of the batches is ending', async () => {
    built();
    const first = noteOf(2, [PRODUCER_ID]);
    const second = noteOf(3, [OTHER_ID]);
    const resource = resourceOf(1);
    const other = resourceOf(5, [OTHER_ID]);
    world.objects = [first, second, resource, other];
    // The run that the first Note started reads that nothing is pending; before it ends, the second Note is written
    world.whenNothingPending = async () => {
      rememberSstixOpenEntries(second, writtenWith(second, {}));
      await completeSstixLinks(context, user, second);
    };
    rememberSstixOpenEntries(first, writtenWith(first, {}));
    await completeSstixLinks(context, user, first);
    await settled(() => expect(world.links.map((link) => [link.from, link.to])).toEqual([[uuid(2), uuid(1)], [uuid(3), uuid(5)]]));
    await settled(() => expect(pendingIds()).toEqual([]));
  });
});

// Stage 1b, step 4: a newer version of a Note whose producer's list lost an entry
describe('SSTIX links: an entry that a newer version of a Note drops', () => {
  // The Note lists two objects of its producer; an analyst linked it to a third one
  const listed = () => resourceOf(1, [PRODUCER_ID]);
  const stillListed = () => resourceOf(3, [OTHER_ID]);
  const addedHere = () => resourceOf(7, []);
  const before = () => noteOf(2, [PRODUCER_ID, OTHER_ID], [uuid(1), uuid(3), uuid(7)]);

  it('should remove the link of the dropped entry as the system user, by the platform function, and keep the others', async () => {
    built();
    const after = noteOf(2, [OTHER_ID], [uuid(1), uuid(3), uuid(7)]);
    world.objects = [after, listed(), stillListed(), addedHere()];
    await completeSstixLinks(context, user, after, before());
    expect(world.removals).toEqual([{ from: uuid(2), to: uuid(1), type: 'object', scope: 'stix-ref-relationship', user: SYSTEM_USER.id }]);
    // Only the dropped entry is looked up; the link added on the platform is never asked about
    expect(world.lookups).toEqual([[PRODUCER_ID]]);
    expect(after.object).toEqual([uuid(3), uuid(7)]);
  });

  it('should change nothing, and ask nothing, when the list is the same: the same version, an older one, a refused one', async () => {
    built();
    const after = before();
    world.objects = [after, listed(), stillListed(), addedHere()];
    await completeSstixLinks(context, user, after, before());
    expect(world.removals).toEqual([]);
    expect(world.lookups).toEqual([]);
    // The same entries in another order
    const reordered = noteOf(2, [OTHER_ID, PRODUCER_ID], [uuid(1), uuid(3), uuid(7)]);
    await completeSstixLinks(context, user, reordered, before());
    expect(world.removals).toEqual([]);
  });

  it('should remove nothing when the new list is longer', async () => {
    built();
    const after = noteOf(2, [PRODUCER_ID, OTHER_ID, `infrastructure--${uuid(902)}`], [uuid(1), uuid(3), uuid(7)]);
    world.objects = [after, listed(), stillListed(), addedHere()];
    await completeSstixLinks(context, user, after, before());
    expect(world.removals).toEqual([]);
  });

  it('should keep the link of an object that the new list still names under another of its IDs', async () => {
    built();
    const underTwoIds = resourceOf(1, [PRODUCER_ID, OTHER_ID]);
    const after = noteOf(2, [OTHER_ID], [uuid(1), uuid(7)]);
    world.objects = [after, underTwoIds, addedHere()];
    await completeSstixLinks(context, user, after, noteOf(2, [PRODUCER_ID, OTHER_ID], [uuid(1), uuid(7)]));
    expect(world.removals).toEqual([]);
  });

  it('should remove the link when the applied version has no list at all', async () => {
    built();
    const after = { ...noteOf(2, [], [uuid(1), uuid(7)]) };
    world.objects = [after, listed(), addedHere()];
    await completeSstixLinks(context, user, after, noteOf(2, [PRODUCER_ID], [uuid(1), uuid(7)]));
    expect(world.removals.map((removal) => removal.to)).toEqual([uuid(1)]);
    expect(after.object).toEqual([uuid(7)]);
  });

  it('should ask for no removal when the Note is not linked to the object of the dropped entry, or no stored object knows it', async () => {
    built();
    const after = noteOf(2, [OTHER_ID], [uuid(3)]);
    world.objects = [after, listed(), stillListed()];
    await completeSstixLinks(context, user, after, noteOf(2, [PRODUCER_ID, OTHER_ID, `infrastructure--${uuid(903)}`], [uuid(3)]));
    expect(world.removals).toEqual([]);
  });

  it('should not fail the write when a removal fails, and leave the link where it is', async () => {
    built();
    const after = noteOf(2, [], [uuid(1), uuid(3)]);
    world.objects = [after, listed(), stillListed()];
    world.failing.add(uuid(2));
    await expect(completeSstixLinks(context, user, after, noteOf(2, [PRODUCER_ID, OTHER_ID], [uuid(1), uuid(3)]))).resolves.toBeUndefined();
    expect(world.removals).toEqual([]);
    expect(after.object).toEqual([uuid(1), uuid(3)]);
  });

  it('should do nothing with SSTIX switched off, inside a draft, without the state before, and for an object that is not a Note', async () => {
    built();
    const after = noteOf(2, [OTHER_ID], [uuid(1), uuid(3)]);
    world.objects = [after, listed(), stillListed()];
    flag.enabled = false;
    await completeSstixLinks(context, user, after, before());
    flag.enabled = true;
    await completeSstixLinks({ draft_context: 'draft' } as unknown as AuthContext, user, after, before());
    await completeSstixLinks(context, user, after);
    await completeSstixLinks(context, user, { ...after, entity_type: ENTITY_TYPE_INFRASTRUCTURE }, { ...before(), entity_type: ENTITY_TYPE_INFRASTRUCTURE });
    expect(world.removals).toEqual([]);
  });
});
