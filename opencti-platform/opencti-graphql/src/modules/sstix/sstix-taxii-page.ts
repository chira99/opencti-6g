import nconf, { logApp } from '../../config/conf';
import { storeLoadByIdsWithRefs } from '../../database/middleware';
import { convertStoreToStix_2_1 } from '../../database/stix-2-1-converter';
import { ENTITY_HASHED_OBSERVABLE_ARTIFACT } from '../../schema/stixCyberObservable';
import { ENTITY_TYPE_MARKING_DEFINITION } from '../../schema/stixMetaObject';
import type { AuthContext, AuthUser } from '../../types/user';
import { isBypassUser, isInternalUser } from '../../utils/access';
import { SSTIX_DEFINITION_OBJECTS, type SstixDefinitionObject } from './sstix-definitions';
import { hasSstixContent } from './sstix-export';
import { restoreSstixArtifactPayload, sstixArtifactFileSize, sstixArtifactPayloadMaxBytes } from './sstix-loader';
import { hasValue } from './sstix-names';
import { collectSstixReferences, getSstixExportData, setSstixExportData } from './sstix-references';

// One page of a TAXII collection, complete on its own (stage 1b, step 3).
//
// The platform puts on a page the objects the collection selects and nothing else. A
// receiver then gets an Artifact without its bytes, an object whose marking definition it
// has never seen, and a relationship a page ahead of its two ends. This file composes the
// page so that it also carries what its objects need:
//
// 1. the bytes of an Artifact, as payload_bin, read from its stored file (sstix-loader.ts);
// 2. the marking definitions the objects name, in object_marking_refs and inside SSTIX
//    content, limited to those the requesting user may see;
// 3. the creator of an object and the two ends of a relationship or sighting, on a
//    collection that needs a login (a setting, on); on a public collection only when a
//    second setting says so (off);
// 4. the Identity and the three Extension Definitions of SSTIX, once per read: on the
//    first page of the read that holds SSTIX content.
//
// What is added is needed by something on the page, and 2 and 3 apply to an added object
// as well. A Note's listed objects are not added: a receiver links them when they arrive
// (sstix-links.ts).
//
// Every stored object that is added is loaded with the rights of the requesting user. A
// public collection is read with the rights of the user it is configured with. When it
// has none, the platform reads it as its system user, who may see everything: such a page
// is not composed at all and stays the platform's own (sstixTaxiiPagePlan).
//
// Two limits hold for every page.
// - The number of objects never passes the limit of the request (TAXII 2.1, section 3.4).
//   As many selected objects are served, in their order, as fit together with what they
//   need; the rest are served by the next request (section 3.5).
// - The file bytes on a page stay within a budget. The page is cut before the object that
//   would pass it.
// The first selected object is always served, so paging advances: when it does not fit
// together with what it needs, it is served with what fits, and a warning says what was
// left out.
//
// The selected objects come first on the page, in the order of the collection, and the
// added objects after them.
//
// A read is a chain of requests, each made with the "next" of the answer before it. That the
// definitions have been sent is carried in that value: a mark is put behind the platform's
// cursor and taken off again before the cursor is used (the three functions below). A
// request without "next" starts a new read. When the definitions do not fit on a page
// together with its first object, the limit of the request wins: they wait for a later page.

type Instance = Record<string, any>;
type StixObject = Record<string, any>;

// Budget of file bytes on one page (bytes of the files, not of their base64 text)
export const SSTIX_TAXII_PAGE_DEFAULT_FILE_BYTES = 16 * 1024 * 1024;
const SSTIX_TAXII_PAGE_FILE_BYTES_CONF = 'sstix:taxii_page_file_bytes';
// Whether a page carries creators and the ends of relationships
const SSTIX_TAXII_PAGE_REFERENCES_CONF = 'sstix:taxii_page_references';
// The same on a public collection, which is read without a login
const SSTIX_TAXII_PAGE_PUBLIC_REFERENCES_CONF = 'sstix:taxii_page_public_references';
// What an added object needs is added too, this many times at most
const SSTIX_TAXII_PAGE_MAX_ROUNDS = 4;
// Behind the cursor of a page: the definitions of SSTIX have been sent in this read
const SSTIX_TAXII_CURSOR_MARK = '~sstix-definitions';

export const sstixTaxiiPageFileBytes = (): number => {
  const raw = nconf.get(SSTIX_TAXII_PAGE_FILE_BYTES_CONF);
  const configured = Number(raw);
  return hasValue(raw) && Number.isFinite(configured) && configured >= 0 ? configured : SSTIX_TAXII_PAGE_DEFAULT_FILE_BYTES;
};

export const sstixTaxiiPageReferences = (): boolean => {
  const raw = nconf.get(SSTIX_TAXII_PAGE_REFERENCES_CONF);
  return !(raw === false || raw === 'false');
};

export const sstixTaxiiPagePublicReferences = (): boolean => {
  const raw = nconf.get(SSTIX_TAXII_PAGE_PUBLIC_REFERENCES_CONF);
  return raw === true || raw === 'true';
};

// How the page of one request is made.
// - The requesting user is an internal user of the platform: a public collection without a
//   configured user, which the platform reads as its system user. Nothing limits what that
//   user may see, so nothing is added and no file is read: the page is the platform's own.
// - A public collection with a user: marking definitions and the definitions of SSTIX only,
//   unless the setting for public collections is on.
// - A collection that needs a login: creators and relationship ends too, unless switched off.
export interface SstixTaxiiPagePlan {
  compose: boolean;
  references: boolean;
}
export const sstixTaxiiPagePlan = (user: AuthUser, collection: { id?: string; taxii_public?: boolean | null }): SstixTaxiiPagePlan => {
  if (isInternalUser(user)) {
    logApp.warn('[SSTIX] A TAXII collection without a user is read as an internal user: its page is the platform\'s own, nothing is added', { collection: collection.id });
    return { compose: false, references: false };
  }
  if (collection.taxii_public === true) {
    return { compose: true, references: sstixTaxiiPageReferences() && sstixTaxiiPagePublicReferences() };
  }
  return { compose: true, references: sstixTaxiiPageReferences() };
};

// The "next" of a request: the platform's cursor, and whether the definitions were sent
export const sstixTaxiiCursorHasDefinitions = (next: unknown): boolean => {
  return typeof next === 'string' && next.endsWith(SSTIX_TAXII_CURSOR_MARK);
};
export const sstixTaxiiCursorAfter = <T>(next: T): T | string => {
  return typeof next === 'string' && next.endsWith(SSTIX_TAXII_CURSOR_MARK) ? next.slice(0, -SSTIX_TAXII_CURSOR_MARK.length) : next;
};
export const sstixTaxiiCursorWithDefinitions = (cursor: string, sent: boolean): string => {
  return sent && cursor.length > 0 ? `${cursor}${SSTIX_TAXII_CURSOR_MARK}` : cursor;
};

const MARKING_PREFIX = 'marking-definition--';
const REFERENCE_PROPERTIES = ['created_by_ref', 'source_ref', 'target_ref', 'sighting_of_ref', 'where_sighted_refs'];

// The IDs one object needs on its page. A marking definition counts wherever an object
// with SSTIX content names it: an observation can name one inside its content only.
export const sstixTaxiiPageNeeds = (stix: StixObject, withReferences: boolean): string[] => {
  const found = new Set<string>();
  const add = (value: unknown) => {
    (Array.isArray(value) ? value : [value]).filter((id): id is string => typeof id === 'string' && id.length > 0).forEach((id) => found.add(id));
  };
  add(stix.object_marking_refs);
  if (hasSstixContent(stix as { id: string })) {
    const inside = new Set<string>();
    collectSstixReferences(stix, inside);
    inside.forEach((reference) => {
      if (reference.startsWith(MARKING_PREFIX)) {
        found.add(reference);
      }
    });
  }
  if (withReferences) {
    REFERENCE_PROPERTIES.forEach((name) => add(stix[name]));
  }
  found.delete(stix.id);
  return [...found];
};

// The reads the composer makes. Tests replace them.
export interface SstixTaxiiPageIo {
  // Stored objects by any of their IDs, with the rights of the requesting user
  load: (ids: string[]) => Promise<Instance[]>;
  toStix: (instance: Instance) => StixObject;
  // Size of the file that would be read as the payload of an Artifact, when there is one
  fileSize: (instance: Instance) => Promise<number | undefined>;
  payload: (instance: Instance) => Promise<string | undefined>;
}

const storeIo = (context: AuthContext, user: AuthUser): SstixTaxiiPageIo => ({
  load: (ids) => storeLoadByIdsWithRefs(context, user, ids) as Promise<Instance[]>,
  toStix: (instance) => convertStoreToStix_2_1(instance as Parameters<typeof convertStoreToStix_2_1>[0]) as unknown as StixObject,
  fileSize: (instance) => sstixArtifactFileSize(user, instance),
  payload: (instance) => restoreSstixArtifactPayload(user, instance, sstixArtifactPayloadMaxBytes()),
});

export interface SstixTaxiiPageOptions {
  // The most objects the page may hold
  limit: number;
  // False for a request that names the objects or the types it wants: it gets those and
  // nothing else. An Artifact still gets its bytes.
  additions: boolean;
  // Whether creators and relationship ends are added (sstixTaxiiPagePlan)
  references: boolean;
  // Whether the definitions of SSTIX are still to be sent in this read
  definitions: boolean;
}

export interface SstixTaxiiPage {
  // The selected objects in the order asked for, then the added objects
  objects: StixObject[];
  // How many of the IDs asked for this page has dealt with, from the first one on
  served: number;
  // The first and the last selected object on the page
  first?: StixObject;
  last?: StixObject;
  // How many objects were added
  added: number;
  // Whether the definitions of SSTIX are on this page
  definitionsSent: boolean;
}

interface Entry {
  id: string;
  instance: Instance;
  stix: StixObject;
  needs: string[];
  marking: boolean;
  // 0 for a selected object; the round in which an added object was found
  round: number;
  // Bytes of the file that becomes payload_bin; 0 when there is none or it is above the cap
  fileBytes: number;
  // Bytes of a file that is above the cap and is therefore left out; 0 otherwise
  fileAboveCap: number;
}

const userMayNameMarking = (user: AuthUser, instance: Instance): boolean => {
  return isBypassUser(user) || (user.allowed_marking ?? []).some((marking) => marking.internal_id === instance.internal_id);
};

export const composeSstixTaxiiPage = async (
  context: AuthContext,
  user: AuthUser,
  ids: string[],
  options: SstixTaxiiPageOptions,
  io: SstixTaxiiPageIo = storeIo(context, user),
): Promise<SstixTaxiiPage> => {
  const limit = Math.max(1, options.limit);
  const withReferences = options.additions && options.references;
  const budget = sstixTaxiiPageFileBytes();
  const cap = sstixArtifactPayloadMaxBytes();
  const entries = new Map<string, Entry>();
  // Any ID the platform knows for a loaded object -> the ID it is exported with
  const known = new Map<string, string>();
  const absent = new Set<string>();
  const register = (instance: Instance, round: number): Entry => {
    const stix = io.toStix(instance);
    const existing = entries.get(stix.id);
    if (existing) {
      return existing;
    }
    const entry: Entry = {
      id: stix.id,
      instance,
      stix,
      needs: options.additions ? sstixTaxiiPageNeeds(stix, withReferences) : [],
      marking: instance.entity_type === ENTITY_TYPE_MARKING_DEFINITION,
      round,
      fileBytes: 0,
      fileAboveCap: 0,
    };
    entries.set(entry.id, entry);
    [stix.id, instance.standard_id, instance.internal_id, ...(instance.x_opencti_stix_ids ?? [])].filter((id) => hasValue(id)).forEach((id) => known.set(id, entry.id));
    return entry;
  };
  // 1. The selected objects. One the user may not see is not loaded; its place is empty.
  const loaded = await io.load(ids);
  const byInternalId = new Map(loaded.map((instance) => [instance.internal_id, instance]));
  const slots = ids.map((id) => (byInternalId.has(id) ? register(byInternalId.get(id) as Instance, 0) : undefined));
  // 2. What they need, and what the added objects need
  const missing = (): string[] => {
    const wanted = new Set<string>();
    entries.forEach((entry) => entry.needs.filter((id) => !known.has(id) && !absent.has(id)).forEach((id) => wanted.add(id)));
    return [...wanted];
  };
  let wanted = missing();
  for (let round = 1; round <= SSTIX_TAXII_PAGE_MAX_ROUNDS && wanted.length > 0; round += 1) {
    const found = await io.load(wanted);
    found
      .filter((instance) => instance.entity_type !== ENTITY_TYPE_MARKING_DEFINITION || userMayNameMarking(user, instance))
      .forEach((instance) => register(instance, round));
    wanted.filter((id) => !known.has(id)).forEach((id) => absent.add(id));
    wanted = missing();
  }
  // 3. The file each Artifact would bring, asked from the file store before any byte is read
  const artifacts = [...entries.values()].filter((entry) => entry.instance.entity_type === ENTITY_HASHED_OBSERVABLE_ARTIFACT);
  for (let index = 0; index < artifacts.length; index += 1) {
    const size = await io.fileSize(artifacts[index].instance);
    artifacts[index].fileBytes = size !== undefined && size > 0 && size <= cap ? size : 0;
    artifacts[index].fileAboveCap = size !== undefined && size > cap ? size : 0;
  }
  // 4. As many selected objects as fit together with what they need
  const withNeeds = (entry: Entry, onPage: Set<string>): Entry[] => {
    const added: Entry[] = [];
    const stack = [entry];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const current = stack.pop() as Entry;
      if (!seen.has(current.id) && !onPage.has(current.id)) {
        seen.add(current.id);
        added.push(current);
        // Pushed in reverse, so that what an object needs is taken in the order it names it
        [...current.needs].reverse().map((id) => known.get(id)).filter((id): id is string => id !== undefined).forEach((id) => stack.push(entries.get(id) as Entry));
      }
    }
    return added;
  };
  // The definitions go on this page when it holds SSTIX content and they are still to be
  // sent in this read. They are put off when the first object fits and they do not.
  let withDefinitions = options.additions && options.definitions;
  const definitionsFor = (onPage: Set<string>, sstix: boolean): SstixDefinitionObject[] => {
    return withDefinitions && sstix ? SSTIX_DEFINITION_OBJECTS.filter((definition) => !onPage.has(definition.id)) : [];
  };
  const onPage = new Set<string>();
  const selected: Entry[] = [];
  let bytes = 0;
  let sstix = false;
  let served = 0;
  let whole = true;
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index];
    if (slot) {
      const more = withNeeds(slot, onPage);
      const nextIds = new Set([...onPage, ...more.map((entry) => entry.id)]);
      const nextBytes = bytes + more.reduce((sum, entry) => sum + entry.fileBytes, 0);
      const nextSstix: boolean = sstix || more.some((entry) => hasSstixContent(entry.stix as { id: string }));
      const waiting = definitionsFor(nextIds, nextSstix).length;
      let fits = nextIds.size + waiting <= limit && nextBytes <= budget;
      if (!fits && selected.length === 0 && waiting > 0 && nextIds.size <= limit && nextBytes <= budget) {
        // The first object fits with what it needs, the definitions do not: the limit of the
        // request wins and they wait for a later page of the read
        withDefinitions = false;
        fits = true;
        logApp.warn('[SSTIX] A TAXII page cannot hold the SSTIX definitions; they wait for a later page of the read', { id: slot.id, limit, left_out: waiting });
      }
      if (!fits && selected.length > 0) {
        break;
      }
      more.forEach((entry) => onPage.add(entry.id));
      bytes = nextBytes;
      sstix = nextSstix;
      selected.push(slot);
      whole = fits;
    }
    served = index + 1;
    if (!whole) {
      break;
    }
  }
  // 5. The page: the selected objects, then the definitions, the marking definitions and the
  // other added objects with what they need ahead of them
  const selectedIds = new Set(selected.map((entry) => entry.id));
  const others = [...onPage].filter((id) => !selectedIds.has(id)).map((id) => entries.get(id) as Entry);
  let added: Entry[] = [
    ...others.filter((entry) => entry.marking),
    ...others.filter((entry) => !entry.marking).sort((left, right) => right.round - left.round),
  ];
  let definitions = definitionsFor(onPage, sstix);
  if (!whole) {
    // The first selected object does not fit with all it needs: marking definitions are
    // kept first, then the other added objects; the definitions of SSTIX only all together
    const room = Math.max(0, limit - selected.length);
    const needed = added.length + definitions.length;
    added = added.slice(0, room);
    definitions = definitions.length <= room - added.length ? definitions : [];
    logApp.warn('[SSTIX] A TAXII page cannot hold an object with all it needs', {
      id: selected[0]?.id,
      limit,
      left_out: needed - added.length - definitions.length,
      file_bytes: bytes,
      file_bytes_budget: budget,
    });
  }
  // 6. The bytes, selected objects first. The first Artifact always gets its bytes.
  let remaining = budget;
  let restored = 0;
  const carriers = [...selected, ...added].filter((entry) => entry.fileBytes > 0);
  for (let index = 0; index < carriers.length; index += 1) {
    const entry = carriers[index];
    if (restored === 0 || entry.fileBytes <= remaining) {
      const payloadBin = await io.payload(entry.instance);
      if (payloadBin !== undefined) {
        setSstixExportData(entry.instance, { ...(getSstixExportData(entry.instance) ?? { refs: {} }), payloadBin });
        entry.stix = io.toStix(entry.instance);
        remaining -= entry.fileBytes;
        restored += 1;
      }
    }
  }
  // 7. A file above the cap is left out: say so once for each such Artifact on the page.
  // The receiver stores the Artifact without a file and nothing tells it that one exists.
  [...selected, ...added].filter((entry) => entry.fileAboveCap > 0).forEach((entry) => {
    logApp.warn('[SSTIX] An Artifact is served on a TAXII page without its file, which is above the cap', {
      id: entry.id,
      file_bytes: entry.fileAboveCap,
      cap_bytes: cap,
    });
  });
  const objects: StixObject[] = [
    ...selected.map((entry) => entry.stix),
    ...definitions,
    ...added.map((entry) => entry.stix),
  ];
  return {
    objects,
    served,
    first: selected[0]?.stix,
    last: selected[selected.length - 1]?.stix,
    added: objects.length - selected.length,
    definitionsSent: definitions.length > 0,
  };
};
