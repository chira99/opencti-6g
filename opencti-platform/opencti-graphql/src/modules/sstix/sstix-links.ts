import nconf, { getStoppingState, isFeatureEnabled, logApp, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { TYPE_LOCK_ERROR } from '../../config/errors';
import { elFindByIds } from '../../database/engine';
import { getClientBase } from '../../database/redis';
import { FilterMode, FilterOperator } from '../../generated/graphql';
import { lockResources } from '../../lock/master-lock';
import { ABSTRACT_STIX_REF_RELATIONSHIP, buildRefRelationKey, INPUT_OBJECTS } from '../../schema/general';
import { isStixCoreObject } from '../../schema/stixCoreObject';
import { isStixCoreRelationship } from '../../schema/stixCoreRelationship';
import { ENTITY_TYPE_CONTAINER_NOTE } from '../../schema/stixDomainObject';
import { RELATION_OBJECT } from '../../schema/stixRefRelationship';
import { isStixSightingRelationship } from '../../schema/stixSightingRelationship';
import type { AuthContext, AuthUser } from '../../types/user';
import { executionContext, SYSTEM_USER } from '../../utils/access';
import { getDraftContext } from '../../utils/draftContext';
import { hasValue, SSTIX_E01_ATTRIBUTE, SSTIX_OBJECT_REFS_ATTRIBUTE } from './sstix-names';
import { getSstixExportData, isSstixReference } from './sstix-references';

// The links of a Note whose objects arrive after it ("links second").
//
// A Note with an E01 payload keeps the object_refs its producer sent (the received list).
// The platform links the Note only to the objects that are stored when the Note is written.
// An object that is stored later was never linked: the export still gave the full list,
// because it resolves the received list, while the graph of the platform lacked the link,
// and a platform that followed the live stream kept the shorter list.
//
// The rule here: a stored Note with a received list is linked to every stored object that
// its list names, when exactly one stored object knows the entry. The link is written when
// the later of the two is stored, by the platform's own function for a link (createRelation),
// as the system user. That function sends the update event of the Note. The link is the
// producer's: the export lists it in the producer's part, never in platform_object_refs,
// and the producer's time of the Note is not touched.
//
// The stored Notes are the truth. Redis holds a cache of two sets:
//   waiting - the entries that a Note lists and no stored object had when the Note was
//             written. An object that is written asks this set with its own IDs: one
//             command, and no search when no ID is in it.
//   pending - the stored objects that still have Notes to link: beyond the cap of one
//             write, or after a link that failed. They are completed in batches.
// Each set holds a marker member. A set without its marker was emptied or never built: it
// is then not trusted. The object that is written searches the stored Notes itself, and the
// sets are built again from the stored Notes.
//
// Two writes at the same moment. A Note looks its entries up three times: when its links
// are resolved (the platform, before the Note is stored), when its event is built (the
// loader's map) and once more after it has put the entries without a target into the set.
// An object is first stored (searchable at once) and then asks the set. Whenever the object
// is stored, one of the two sees the other:
//   before the Note's first lookup          the platform links the Note as it writes it;
//   between the first and the second        the map names the object and the Note in memory
//                                           is not linked to it: the Note sees it;
//   between the second and the third        the third lookup finds it;
//   after the third                         the entry is in the set: the object sees it.
// The object links inside its own write. The Note does not: it hands the object to the
// batches, which hold no lock. Otherwise the writer of the Note, holding the Note, would
// ask for the object while the writer of the object, holding the object, asks for the Note.
// When both see each other, the platform's function finds the link that exists and writes
// nothing.
//
// An entry that a newer version drops. When a newer version of a Note is applied and the
// list of its producer no longer names an entry, the link to the object of that entry is
// removed, after the Note is stored with the new list, by the platform's own function for
// deleting a link and as the system user. The guard of this module judges that deletion
// like any other and lets it pass, because the stored list no longer names the object.
// Without this the link stayed, and an export showed it in platform_object_refs: a link
// that nobody added on the platform. What stays linked: an object the new list still names
// under any of its IDs, and every link added on the platform (its object is in neither
// list). The same version arriving again changes no list, so nothing is removed. The
// removal sends its own update event of the Note, after the event of the new version; the
// event of the new version still shows the entry in platform_object_refs.
//
// Rights. The search and the link are made as the system user, so the result does not
// depend on who imported the Note. What a user sees of a link follows the platform's rules.
// The update event of the Note is built with the rights of the system user.

type StoredObject = Record<string, any>;

const WAITING_KEY = '{sstix_links}:waiting';
const PENDING_KEY = '{sstix_links}:pending';
// Not an ID: no stored object can have it
const MARKER = '-built-';
const RUN_LOCK_KEY = 'sstix_links_run_lock';

// Notes linked inside the write of one object; the rest is completed in batches of this size
export const SSTIX_LINKS_DEFAULT_CAP = 100;
const SSTIX_LINKS_CAP_CONF = 'sstix:links_cap';
const CHUNK = 500;
const PAUSE_BETWEEN_BATCHES_MS = 50;
// A pending object whose batches link nothing is left alone by this process after this many tries
const MAX_TRIES_WITHOUT_PROGRESS = 3;
const STATUS_MAX_OBJECTS = 100;

export const sstixLinksCap = (): number => {
  const raw = nconf.get(SSTIX_LINKS_CAP_CONF);
  const configured = Number(raw);
  return hasValue(raw) && Number.isInteger(configured) && configured >= 1 ? configured : SSTIX_LINKS_DEFAULT_CAP;
};

// ---------------------------------------------------------------- small helpers

const idsOf = (object: StoredObject): string[] => {
  return [...new Set<string>([object.standard_id, ...(object.x_opencti_stix_ids ?? [])].filter((id) => hasValue(id)))];
};

// A Note can list an object or a relationship; nothing else is linked
const isLinkable = (object: StoredObject): boolean => {
  const type = object.entity_type;
  return typeof type === 'string' && (isStixCoreObject(type) || isStixCoreRelationship(type) || isStixSightingRelationship(type));
};

const chunksOf = <T>(values: T[], size = CHUNK): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

// The writes of this file carry their own context, so that their events are not read as
// the arrival of something new
const ownContexts = new WeakSet<object>();
const linkContext = (): AuthContext => {
  const context = executionContext('sstix_links', SYSTEM_USER);
  ownContexts.add(context);
  return context;
};

const warn = (message: string, data: Record<string, unknown>): void => logApp.warn(`[SSTIX] ${message}`, data);

// The platform's functions for a search and for a link. The write path imports this file,
// so they are loaded on first use, once.
const loadPlatform = async () => {
  const [middleware, loader] = await Promise.all([import('../../database/middleware'), import('../../database/middleware-loader')]);
  return {
    createRelation: middleware.createRelation,
    deleteRelationsByFromAndTo: middleware.deleteRelationsByFromAndTo,
    topEntitiesList: loader.topEntitiesList,
    fullEntitiesList: loader.fullEntitiesList,
    countAllThings: loader.countAllThings,
  };
};
let platformLoaded: ReturnType<typeof loadPlatform> | undefined;
const platform = (): ReturnType<typeof loadPlatform> => {
  platformLoaded = platformLoaded ?? loadPlatform();
  return platformLoaded;
};

// ---------------------------------------------------------------- the entries of a Note that are not linked

// Filled when the event of a Note is built (sstix-event.ts), with no query: the loader's map
// of that event says which entries have a target, and the Note in memory says which
// objects it is linked to.
//   missing  - no stored object knows the entry
//   unlinked - a stored object knows the entry and the Note is not linked to it: the object
//              was stored after the Note's links were resolved and before this event was built
interface OpenEntries {
  missing: string[];
  unlinked: string[];
}
const openEntries = new WeakMap<object, OpenEntries>();

// "written" is the instance the event was built from, with the loader's map
export const rememberSstixOpenEntries = (instance: object, written: StoredObject): void => {
  const received = written[SSTIX_OBJECT_REFS_ATTRIBUTE];
  const refs = getSstixExportData(written)?.refs;
  if (!hasValue(written[SSTIX_E01_ATTRIBUTE]) || !Array.isArray(received) || !refs) {
    return;
  }
  const targets: StoredObject[] = Array.isArray(written[INPUT_OBJECTS]) ? written[INPUT_OBJECTS] : [];
  const linked = new Set<string>(targets.map((target) => target?.standard_id));
  const entries = [...new Set<string>(received.filter((entry) => isSstixReference(entry)))];
  const known = (entry: string): boolean => Object.prototype.hasOwnProperty.call(refs, entry);
  const missing = entries.filter((entry) => !known(entry));
  const unlinked = entries.filter((entry) => known(entry) && refs[entry] !== written.standard_id && !linked.has(refs[entry]));
  if (missing.length > 0 || unlinked.length > 0) {
    openEntries.set(instance, { missing, unlinked });
  }
};

// ---------------------------------------------------------------- the store

// ID -> the stored objects that know it as their standard ID or as one of their other IDs
const ownersOf = async (context: AuthContext, ids: string[]): Promise<Map<string, StoredObject[]>> => {
  const owners = new Map<string, StoredObject[]>();
  const chunks = chunksOf([...new Set(ids)]);
  for (let index = 0; index < chunks.length; index += 1) {
    const wanted = new Set(chunks[index]);
    const found = await elFindByIds(context, SYSTEM_USER, chunks[index], {
      baseData: true,
      baseFields: ['x_opencti_stix_ids'],
    }) as unknown as StoredObject[];
    found.forEach((object) => {
      idsOf(object).filter((id) => wanted.has(id)).forEach((id) => {
        const known = owners.get(id) ?? [];
        if (!known.some((other) => other.internal_id === object.internal_id)) {
          owners.set(id, [...known, object]);
        }
      });
    });
  }
  return owners;
};

const notLinkedFilters = (target: StoredObject, ids: string[]) => ({
  mode: FilterMode.And,
  filters: [
    { key: [SSTIX_OBJECT_REFS_ATTRIBUTE], values: ids, operator: FilterOperator.Eq, mode: FilterMode.Or },
    { key: [buildRefRelationKey(RELATION_OBJECT)], values: [target.internal_id], operator: FilterOperator.NotEq, mode: FilterMode.Or },
    // A Note cannot be linked to itself
    { key: ['internal_id'], values: [target.internal_id], operator: FilterOperator.NotEq, mode: FilterMode.Or },
  ],
  filterGroups: [],
});

// The stored Notes that list one of the IDs and are not linked to the object, the oldest first
const notesToLink = async (context: AuthContext, target: StoredObject, ids: string[], first: number): Promise<StoredObject[]> => {
  const { topEntitiesList } = await platform();
  return await topEntitiesList(context, SYSTEM_USER, [ENTITY_TYPE_CONTAINER_NOTE], {
    first,
    filters: notLinkedFilters(target, ids),
    orderBy: 'created_at',
    orderMode: 'asc',
    baseData: true,
    noFiltersChecking: true,
  } as any) as unknown as StoredObject[];
};

const countNotesToLink = async (context: AuthContext, target: StoredObject, ids: string[]): Promise<number> => {
  const { countAllThings } = await platform();
  return countAllThings(context, SYSTEM_USER, {
    types: [ENTITY_TYPE_CONTAINER_NOTE],
    filters: notLinkedFilters(target, ids),
    noFiltersChecking: true,
  } as any);
};

// ---------------------------------------------------------------- the cache

const members = (values: string[]): string[] => values.filter((value) => value !== MARKER);

const forget = async (ids: string[], target: StoredObject): Promise<void> => {
  const client = getClientBase();
  if (ids.length > 0) {
    await client.srem(WAITING_KEY, ...ids);
  }
  await client.srem(PENDING_KEY, target.standard_id);
};

// ---------------------------------------------------------------- the link

// The Notes that wait for one stored object are linked to it, at most "cap" of them.
// "held" are the IDs the calling write has locked itself: the object, when its own write
// calls; nothing, when a batch calls.
const completeFor = async (target: StoredObject, givenIds: string[], held: string[]): Promise<{ linked: number; left: boolean }> => {
  const context = linkContext();
  const client = getClientBase();
  // As an export resolves an entry: only an ID that exactly one stored object knows
  const owners = await ownersOf(context, givenIds);
  const ids = givenIds.filter((id) => {
    const known = owners.get(id) ?? [];
    return known.length === 1 && known[0].internal_id === target.internal_id;
  });
  const shared = givenIds.filter((id) => (owners.get(id) ?? []).length > 1);
  if (shared.length > 0) {
    warn('An ID that Notes list is known by several stored objects; no link is made for it', { ids: shared, object: target.standard_id });
    await client.srem(WAITING_KEY, ...shared);
  }
  if (ids.length === 0) {
    await client.srem(PENDING_KEY, target.standard_id);
    return { linked: 0, left: false };
  }
  const cap = sstixLinksCap();
  const notes = await notesToLink(context, target, ids, cap + 1);
  const { createRelation } = await platform();
  let linked = 0;
  let failed = 0;
  for (let index = 0; index < Math.min(notes.length, cap); index += 1) {
    const note = notes[index];
    try {
      const input = { fromId: note.internal_id, toId: target.internal_id, relationship_type: RELATION_OBJECT };
      await createRelation(linkContext(), SYSTEM_USER, input, { locks: held });
      linked += 1;
    } catch (err) {
      failed += 1;
      warn('A Note could not be linked to an object its producer lists; it stays waiting', { note: note.standard_id, object: target.standard_id, cause: err });
    }
  }
  const left = notes.length > cap || failed > 0;
  if (left) {
    await client.sadd(PENDING_KEY, target.standard_id);
    if (notes.length > cap) {
      warn('More Notes list an object than one write links; the rest is completed in batches', { object: target.standard_id, linked, cap });
    }
  } else {
    await forget(givenIds, target);
  }
  return { linked, left };
};

// ---------------------------------------------------------------- the entries a newer version dropped

const listOf = (note: StoredObject | undefined): string[] => {
  const list = note?.[SSTIX_OBJECT_REFS_ATTRIBUTE];
  return Array.isArray(list) ? list.filter((entry) => hasValue(entry)) : [];
};

// "previous" and "note" are one Note before and after a write. Only the write of a newer
// version changes the list: a version that is the same, older or refused leaves it alone.
const removeDropped = async (note: StoredObject, previous: StoredObject): Promise<void> => {
  const named = new Set(listOf(note));
  const dropped = listOf(previous).filter((entry) => !named.has(entry));
  if (dropped.length === 0) {
    return;
  }
  const owners = await ownersOf(linkContext(), dropped);
  const linked = Array.isArray(note[RELATION_OBJECT]) ? new Set<string>(note[RELATION_OBJECT]) : undefined;
  const targets = new Map<string, StoredObject>();
  owners.forEach((known) => known
    .filter((object) => object.internal_id !== note.internal_id && (linked === undefined || linked.has(object.internal_id)))
    // The same object under another ID that the new list names: the producer still lists it
    .filter((object) => !idsOf(object).some((id) => named.has(id)))
    .forEach((object) => targets.set(object.internal_id, object)));
  if (targets.size === 0) {
    return;
  }
  const { deleteRelationsByFromAndTo } = await platform();
  const objects = [...targets.values()];
  for (let index = 0; index < objects.length; index += 1) {
    const object = objects[index];
    try {
      await deleteRelationsByFromAndTo(linkContext(), SYSTEM_USER, note.internal_id, object.internal_id, RELATION_OBJECT, ABSTRACT_STIX_REF_RELATIONSHIP);
    } catch (err) {
      warn('The link of an entry that a newer version of a Note no longer lists could not be removed; it stays as a link added on the platform', {
        note: note.standard_id,
        object: object.standard_id,
        cause: err,
      });
    }
  }
};

// ---------------------------------------------------------------- the background runs

// One run at a time in this process, and one in the cluster (a lock nobody waits for)
const running = { rebuild: false, batches: false };
const triesWithoutProgress = new Map<string, number>();

const pause = (ms: number): Promise<void> => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

const withRunLock = async (name: string, run: () => Promise<void>): Promise<void> => {
  let lock;
  try {
    lock = await lockResources([`${RUN_LOCK_KEY}_${name}`], { retryCount: 0 });
    await run();
  } catch (err: any) {
    if (err?.name !== TYPE_LOCK_ERROR) {
      warn(`The ${name} of the waiting links stopped on an error`, { cause: err });
    }
  } finally {
    if (lock) {
      await lock.unlock();
    }
  }
};

// The pending objects, a batch of Notes for each, until none is left
const runBatches = async (): Promise<void> => {
  const client = getClientBase();
  const context = linkContext();
  while (!getStoppingState()) {
    const standardIds = members(await client.srandmember(PENDING_KEY, 20) as string[])
      .filter((id) => (triesWithoutProgress.get(id) ?? 0) < MAX_TRIES_WITHOUT_PROGRESS);
    if (standardIds.length === 0) {
      return;
    }
    const owners = await ownersOf(context, standardIds);
    for (let index = 0; index < standardIds.length; index += 1) {
      const standardId = standardIds[index];
      const target = (owners.get(standardId) ?? []).find((object) => object.standard_id === standardId);
      if (!target || !isLinkable(target)) {
        // Deleted since, or under another ID now: nothing to complete under this one
        await client.srem(PENDING_KEY, standardId);
      } else {
        const { linked, left } = await completeFor(target, idsOf(target), []);
        if (left && linked === 0) {
          triesWithoutProgress.set(standardId, (triesWithoutProgress.get(standardId) ?? 0) + 1);
        } else {
          triesWithoutProgress.delete(standardId);
        }
      }
      await pause(PAUSE_BETWEEN_BATCHES_MS);
    }
  }
};

// A start that is asked for while a run is ending is not lost: the run starts once more
let batchesAskedAgain = false;
const startBatches = (): void => {
  if (running.batches) {
    batchesAskedAgain = true;
    return;
  }
  running.batches = true;
  batchesAskedAgain = false;
  void withRunLock('batches', runBatches).finally(() => {
    running.batches = false;
    if (batchesAskedAgain && !getStoppingState()) {
      startBatches();
    }
  });
};

// The two sets from the stored Notes. Entries are only added, so a write that happens
// meanwhile loses nothing; the markers are set last.
const runRebuild = async (): Promise<void> => {
  const client = getClientBase();
  const context = linkContext();
  const { fullEntitiesList } = await platform();
  const counts = { notes: 0, waiting: 0, pending: 0 };
  const callback = async (notes: StoredObject[]): Promise<boolean> => {
    const entries = new Set<string>();
    notes.forEach((note) => (note[SSTIX_OBJECT_REFS_ATTRIBUTE] ?? []).filter((entry: unknown) => isSstixReference(entry)).forEach((entry: string) => entries.add(entry)));
    const owners = await ownersOf(context, [...entries]);
    const waiting = new Set<string>();
    const pending = new Set<string>();
    notes.forEach((note) => {
      const linked = new Set<string>(note[RELATION_OBJECT] ?? []);
      (note[SSTIX_OBJECT_REFS_ATTRIBUTE] ?? []).filter((entry: unknown) => isSstixReference(entry)).forEach((entry: string) => {
        const known = owners.get(entry) ?? [];
        if (known.length === 0) {
          waiting.add(entry);
        } else if (known.length === 1 && known[0].internal_id !== note.internal_id && isLinkable(known[0]) && !linked.has(known[0].internal_id)) {
          pending.add(known[0].standard_id);
        }
      });
    });
    const waitingChunks = chunksOf([...waiting]);
    for (let index = 0; index < waitingChunks.length; index += 1) {
      await client.sadd(WAITING_KEY, ...waitingChunks[index]);
    }
    const pendingChunks = chunksOf([...pending]);
    for (let index = 0; index < pendingChunks.length; index += 1) {
      await client.sadd(PENDING_KEY, ...pendingChunks[index]);
    }
    counts.notes += notes.length;
    counts.waiting += waiting.size;
    counts.pending += pending.size;
    return !getStoppingState();
  };
  await fullEntitiesList(context, SYSTEM_USER, [ENTITY_TYPE_CONTAINER_NOTE], {
    filters: {
      mode: FilterMode.And,
      filters: [{ key: [SSTIX_OBJECT_REFS_ATTRIBUTE], values: [], operator: FilterOperator.NotNil, mode: FilterMode.Or }],
      filterGroups: [],
    },
    withoutRels: false,
    noFiltersChecking: true,
    callback,
  } as any);
  if (getStoppingState()) {
    return;
  }
  await client.sadd(WAITING_KEY, MARKER);
  await client.sadd(PENDING_KEY, MARKER);
  logApp.info('[SSTIX] The cache of waiting links was built from the stored Notes', counts);
  if (counts.pending > 0) {
    startBatches();
  }
};

const startRebuild = (): void => {
  if (running.rebuild) {
    return;
  }
  running.rebuild = true;
  void withRunLock('rebuild', runRebuild).finally(() => {
    running.rebuild = false;
  });
};

// ---------------------------------------------------------------- called by the write path

// An object or a relationship was stored, or gained an ID: the Notes that wait for it are linked
const arrived = async (target: StoredObject, ids: string[]): Promise<void> => {
  let built = false;
  let listed = true;
  try {
    const client = getClientBase();
    const [found, pendingSize] = await Promise.all([client.smismember(WAITING_KEY, MARKER, ...ids), client.scard(PENDING_KEY)]);
    built = found[0] === 1 && pendingSize > 0;
    listed = found.slice(1).some((value) => value === 1);
    if (pendingSize > 1) {
      startBatches();
    }
  } catch (err) {
    warn('The cache of waiting links could not be read; the stored Notes are searched', { cause: err });
  }
  if (!built) {
    startRebuild();
  }
  if (built && !listed) {
    return;
  }
  const { left } = await completeFor(target, ids, [target.internal_id]);
  if (left) {
    startBatches();
  }
};

// A Note was written with entries it is not linked to
const waits = async (note: StoredObject, { missing, unlinked }: OpenEntries): Promise<void> => {
  const client = getClientBase();
  if (missing.length > 0) {
    await client.sadd(WAITING_KEY, ...missing);
  }
  // An object stored since the Note's lookups has already asked the set: look once more
  const owners = await ownersOf(linkContext(), [...missing, ...unlinked]);
  const linked = new Set<string>(Array.isArray(note[RELATION_OBJECT]) ? note[RELATION_OBJECT] : []);
  const targets = new Set<string>();
  // An entry that several objects know goes the same way: the batch warns and links nothing for it
  owners.forEach((known) => known
    .filter((object) => object.internal_id !== note.internal_id && isLinkable(object) && !linked.has(object.internal_id))
    .forEach((object) => targets.add(object.standard_id)));
  if (targets.size > 0) {
    // Not linked here: this write holds the Note, and the write of the object may hold the
    // object and ask for the Note. The batches hold neither.
    await client.sadd(PENDING_KEY, ...targets);
    startBatches();
  }
};

// After the event of a created or changed object is sent. "previous" is given for a change.
// Never fails the write: what could not be done stays waiting and is logged.
export const completeSstixLinks = async (context: AuthContext, user: AuthUser, instance: StoredObject, previous?: StoredObject): Promise<void> => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG) || ownContexts.has(context) || getDraftContext(context, user)) {
    return;
  }
  try {
    if (isLinkable(instance) && hasValue(instance.internal_id)) {
      const before = previous ? new Set(idsOf(previous)) : new Set<string>();
      const ids = idsOf(instance).filter((id) => !before.has(id));
      if (ids.length > 0) {
        await arrived(instance, ids);
      }
    }
    const open = openEntries.get(instance);
    openEntries.delete(instance);
    if (open) {
      await waits(instance, open);
    }
    if (previous && instance.entity_type === ENTITY_TYPE_CONTAINER_NOTE) {
      await removeDropped(instance, previous);
    }
  } catch (err) {
    warn('The links of Notes could not be completed after a write; they stay waiting', { id: instance.internal_id, type: instance.entity_type, cause: err });
  }
};

// ---------------------------------------------------------------- the status

export interface SstixWaitingLinks {
  built: boolean;
  waiting_ids: number;
  pending_objects: number;
  pending_links: number;
}

// What still waits, read from the cache and, for the links, counted in the stored Notes
// (for the first 100 pending objects). A read also starts what is due: the build of the
// cache when it is missing, and the batches when objects are pending.
export const sstixWaitingLinks = async (context: AuthContext): Promise<SstixWaitingLinks> => {
  const client = getClientBase();
  const [marker, waitingSize, pendingSize] = await Promise.all([client.sismember(WAITING_KEY, MARKER), client.scard(WAITING_KEY), client.scard(PENDING_KEY)]);
  const built = marker === 1 && pendingSize > 0;
  if (!built) {
    startRebuild();
  } else if (pendingSize > 1) {
    // Batches that a restart interrupted go on from here
    startBatches();
  }
  const standardIds = members(await client.srandmember(PENDING_KEY, STATUS_MAX_OBJECTS + 1) as string[]).slice(0, STATUS_MAX_OBJECTS);
  const owners = standardIds.length > 0 ? await ownersOf(context, standardIds) : new Map<string, StoredObject[]>();
  let pendingLinks = 0;
  for (let index = 0; index < standardIds.length; index += 1) {
    const target = (owners.get(standardIds[index]) ?? []).find((object) => object.standard_id === standardIds[index]);
    if (target) {
      pendingLinks += await countNotesToLink(context, target, idsOf(target));
    }
  }
  return {
    built,
    waiting_ids: Math.max(0, waitingSize - (marker === 1 ? 1 : 0)),
    pending_objects: Math.max(0, pendingSize - (built ? 1 : 0)),
    pending_links: pendingLinks,
  };
};
