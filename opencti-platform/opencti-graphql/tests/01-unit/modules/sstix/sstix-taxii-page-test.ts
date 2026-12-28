import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logApp } from '../../../../src/config/conf';
import '../../../../src/modules/index';
import { STIX_EXT_SSTIX_E01, STIX_EXT_SSTIX_E03 } from '../../../../src/modules/sstix/sstix-constants';
import { SSTIX_DEFINITION_OBJECTS } from '../../../../src/modules/sstix/sstix-definitions';
import { getSstixExportData } from '../../../../src/modules/sstix/sstix-references';
import {
  composeSstixTaxiiPage,
  SSTIX_TAXII_PAGE_DEFAULT_FILE_BYTES,
  sstixTaxiiCursorAfter,
  sstixTaxiiCursorHasDefinitions,
  sstixTaxiiCursorWithDefinitions,
  sstixTaxiiPageFileBytes,
  sstixTaxiiPageNeeds,
  sstixTaxiiPagePlan,
  sstixTaxiiPagePublicReferences,
  sstixTaxiiPageReferences,
  type SstixTaxiiPageIo,
  type SstixTaxiiPageOptions,
} from '../../../../src/modules/sstix/sstix-taxii-page';
import type { AuthContext, AuthUser } from '../../../../src/types/user';
import { SYSTEM_USER } from '../../../../src/utils/access';

// Stage 1b, step 3: one page of a TAXII collection carries what its objects need. The store
// and the file store are replaced by small stand-ins here; the two-instance runs measure the
// real ones.

const settings = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
vi.mock('../../../../src/config/conf', async (importOriginal) => {
  const original = await importOriginal<any>();
  const get = original.default.get.bind(original.default);
  original.default.get = (key: string) => (Object.prototype.hasOwnProperty.call(settings.values, key) ? settings.values[key] : get(key));
  return original;
});

const context = {} as AuthContext;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const idOf = (type: string, n: number) => `${type}--${uuid(n)}`;

type Stored = Record<string, any>;
const stored = (entityType: string, type: string, n: number, stix: Record<string, unknown> = {}, more: Record<string, unknown> = {}): Stored => ({
  internal_id: `internal-${type}-${n}`,
  standard_id: idOf(type, n),
  entity_type: entityType,
  ...more,
  stix: { id: idOf(type, n), type, ...stix },
});
const marking = (n: number) => stored('Marking-Definition', 'marking-definition', n);
const identity = (n: number, stix: Record<string, unknown> = {}) => stored('Organization', 'identity', n, stix);
const tool = (n: number, stix: Record<string, unknown> = {}) => stored('Tool', 'tool', n, stix);
const note = (n: number, stix: Record<string, unknown> = {}) => stored('Note', 'note', n, { extensions: { [STIX_EXT_SSTIX_E01]: { extension_type: 'property-extension' } }, ...stix });
const relationship = (n: number, from: Stored, to: Stored, stix: Record<string, unknown> = {}) => {
  return stored('uses', 'relationship', n, { source_ref: from.stix.id, target_ref: to.stix.id, ...stix });
};
const artifact = (n: number, fileSize: number | undefined) => stored('Artifact', 'artifact', n, {}, { file_size: fileSize });

const world = { objects: [] as Stored[], loads: [] as string[][], sizes: [] as string[], reads: [] as string[] };
const io: SstixTaxiiPageIo = {
  load: async (ids) => {
    world.loads.push([...ids]);
    return world.objects.filter((object) => [object.internal_id, object.standard_id, ...(object.x_opencti_stix_ids ?? [])].some((id) => ids.includes(id)));
  },
  toStix: (instance) => {
    const payloadBin = getSstixExportData(instance)?.payloadBin;
    return payloadBin === undefined ? instance.stix : { ...instance.stix, payload_bin: payloadBin };
  },
  fileSize: async (instance) => {
    world.sizes.push(instance.internal_id);
    return instance.file_size;
  },
  payload: async (instance) => {
    world.reads.push(instance.internal_id);
    return instance.file_size === undefined ? undefined : `bytes-of-${instance.internal_id}`;
  },
};
const reader = (allowed: Stored[]): AuthUser => ({ ...SYSTEM_USER, id: 'reader', capabilities: [], allowed_marking: allowed.map((m) => ({ internal_id: m.internal_id })) }) as unknown as AuthUser;
const page = (selected: Stored[], limit = 500, additions = true, user: AuthUser = SYSTEM_USER, more: Partial<SstixTaxiiPageOptions> = {}) => {
  return composeSstixTaxiiPage(context, user, selected.map((object) => object.internal_id), { limit, additions, references: true, definitions: true, ...more }, io);
};
const ids = (objects: Record<string, any>[]) => objects.map((object) => object.id);
const DEFINITION_IDS = SSTIX_DEFINITION_OBJECTS.map((definition) => definition.id);

beforeEach(() => {
  settings.values = {};
  world.objects = [];
  world.loads = [];
  world.sizes = [];
  world.reads = [];
});

describe('SSTIX TAXII page: the settings', () => {
  it('the budget of file bytes is 16 MiB unless it is set', () => {
    expect(SSTIX_TAXII_PAGE_DEFAULT_FILE_BYTES).toBe(16 * 1024 * 1024);
    expect(sstixTaxiiPageFileBytes()).toBe(SSTIX_TAXII_PAGE_DEFAULT_FILE_BYTES);
    settings.values['sstix:taxii_page_file_bytes'] = '1000';
    expect(sstixTaxiiPageFileBytes()).toBe(1000);
    settings.values['sstix:taxii_page_file_bytes'] = 0;
    expect(sstixTaxiiPageFileBytes()).toBe(0);
    settings.values['sstix:taxii_page_file_bytes'] = 'many';
    expect(sstixTaxiiPageFileBytes()).toBe(SSTIX_TAXII_PAGE_DEFAULT_FILE_BYTES);
    settings.values['sstix:taxii_page_file_bytes'] = -5;
    expect(sstixTaxiiPageFileBytes()).toBe(SSTIX_TAXII_PAGE_DEFAULT_FILE_BYTES);
  });
  it('creators and relationship ends are added unless that is switched off', () => {
    expect(sstixTaxiiPageReferences()).toBe(true);
    settings.values['sstix:taxii_page_references'] = 'false';
    expect(sstixTaxiiPageReferences()).toBe(false);
    settings.values['sstix:taxii_page_references'] = false;
    expect(sstixTaxiiPageReferences()).toBe(false);
    settings.values['sstix:taxii_page_references'] = true;
    expect(sstixTaxiiPageReferences()).toBe(true);
  });
  it('on a public collection they are added only when that is switched on', () => {
    expect(sstixTaxiiPagePublicReferences()).toBe(false);
    settings.values['sstix:taxii_page_public_references'] = 'true';
    expect(sstixTaxiiPagePublicReferences()).toBe(true);
    settings.values['sstix:taxii_page_public_references'] = true;
    expect(sstixTaxiiPagePublicReferences()).toBe(true);
    settings.values['sstix:taxii_page_public_references'] = 'yes';
    expect(sstixTaxiiPagePublicReferences()).toBe(false);
  });
});

describe('SSTIX TAXII page: who asks, and for which collection', () => {
  const someone = reader([]);
  it('a collection read as the system user keeps the platform\'s own page', () => {
    expect(sstixTaxiiPagePlan(SYSTEM_USER, { id: 'c', taxii_public: true })).toEqual({ compose: false, references: false });
    expect(sstixTaxiiPagePlan(SYSTEM_USER, { id: 'c', taxii_public: false })).toEqual({ compose: false, references: false });
    settings.values['sstix:taxii_page_public_references'] = true;
    expect(sstixTaxiiPagePlan(SYSTEM_USER, { id: 'c', taxii_public: true })).toEqual({ compose: false, references: false });
  });
  it('a collection that needs a login gets creators and relationship ends, unless switched off', () => {
    expect(sstixTaxiiPagePlan(someone, { taxii_public: false })).toEqual({ compose: true, references: true });
    expect(sstixTaxiiPagePlan(someone, {})).toEqual({ compose: true, references: true });
    settings.values['sstix:taxii_page_references'] = false;
    expect(sstixTaxiiPagePlan(someone, { taxii_public: false })).toEqual({ compose: true, references: false });
  });
  it('a public collection with a user gets them only when the setting for public collections is on', () => {
    expect(sstixTaxiiPagePlan(someone, { taxii_public: true })).toEqual({ compose: true, references: false });
    settings.values['sstix:taxii_page_public_references'] = true;
    expect(sstixTaxiiPagePlan(someone, { taxii_public: true })).toEqual({ compose: true, references: true });
    settings.values['sstix:taxii_page_references'] = false;
    expect(sstixTaxiiPagePlan(someone, { taxii_public: true })).toEqual({ compose: true, references: false });
  });
});

describe('SSTIX TAXII page: the mark behind the cursor', () => {
  it('is put behind a cursor when the definitions were sent, and taken off again', () => {
    const marked = sstixTaxiiCursorWithDefinitions('WzE3MDBd', true);
    expect(marked).not.toBe('WzE3MDBd');
    expect(marked.startsWith('WzE3MDBd')).toBe(true);
    expect(sstixTaxiiCursorHasDefinitions(marked)).toBe(true);
    expect(sstixTaxiiCursorAfter(marked)).toBe('WzE3MDBd');
  });
  it('leaves a cursor without it as it is', () => {
    expect(sstixTaxiiCursorWithDefinitions('WzE3MDBd', false)).toBe('WzE3MDBd');
    expect(sstixTaxiiCursorWithDefinitions('', true)).toBe('');
    expect(sstixTaxiiCursorHasDefinitions('WzE3MDBd')).toBe(false);
    expect(sstixTaxiiCursorHasDefinitions(undefined)).toBe(false);
    expect(sstixTaxiiCursorHasDefinitions(['a'])).toBe(false);
    expect(sstixTaxiiCursorAfter('WzE3MDBd')).toBe('WzE3MDBd');
    expect(sstixTaxiiCursorAfter(undefined)).toBeUndefined();
  });
});

describe('SSTIX TAXII page: what one object needs', () => {
  const tlp = idOf('marking-definition', 1);
  const statement = idOf('marking-definition', 2);
  it('the marking definitions it names', () => {
    expect(sstixTaxiiPageNeeds({ id: idOf('tool', 1), type: 'tool', object_marking_refs: [tlp] }, false)).toEqual([tlp]);
  });
  it('a marking definition named only inside the content of an observation', () => {
    const observation = {
      id: idOf('sstix-observation', 1),
      type: 'sstix-observation',
      handling: { statement_ref: statement },
      object_marking_refs: [tlp],
      extensions: { [STIX_EXT_SSTIX_E03]: { extension_type: 'new-sco' } },
    };
    expect(sstixTaxiiPageNeeds(observation, false).sort()).toEqual([tlp, statement].sort());
  });
  it('a marking definition named only inside the SSTIX content of a Note', () => {
    const carrier = { id: idOf('note', 1), type: 'note', extensions: { [STIX_EXT_SSTIX_E01]: { extension_type: 'property-extension', record: { marking_refs: [statement] } } } };
    expect(sstixTaxiiPageNeeds(carrier, false)).toEqual([statement]);
  });
  it('an ID of that form in an object without SSTIX content is not followed', () => {
    expect(sstixTaxiiPageNeeds({ id: idOf('tool', 1), type: 'tool', description: statement, x_other: { ref: statement } }, true)).toEqual([]);
  });
  it('the creator and the two ends, when asked for', () => {
    const link = { id: idOf('relationship', 1), type: 'relationship', created_by_ref: idOf('identity', 1), source_ref: idOf('tool', 1), target_ref: idOf('tool', 2) };
    expect(sstixTaxiiPageNeeds(link, true)).toEqual([idOf('identity', 1), idOf('tool', 1), idOf('tool', 2)]);
    expect(sstixTaxiiPageNeeds(link, false)).toEqual([]);
    const sighting = { id: idOf('sighting', 1), type: 'sighting', sighting_of_ref: idOf('tool', 1), where_sighted_refs: [idOf('identity', 1), idOf('identity', 2)] };
    expect(sstixTaxiiPageNeeds(sighting, true)).toEqual([idOf('tool', 1), idOf('identity', 1), idOf('identity', 2)]);
  });
  it('not the objects a Note lists', () => {
    const carrier = { id: idOf('note', 1), type: 'note', object_refs: [idOf('tool', 1)], extensions: { [STIX_EXT_SSTIX_E01]: { extension_type: 'property-extension' } } };
    expect(sstixTaxiiPageNeeds(carrier, true)).toEqual([]);
  });
});

describe('SSTIX TAXII page: the definitions', () => {
  it('a page with SSTIX content carries the Identity and the three Extension Definitions once, after the objects', async () => {
    const selected = [note(1), note(2), tool(1)];
    world.objects = selected;
    const result = await page(selected);
    expect(ids(result.objects)).toEqual([...selected.map((object) => object.stix.id), ...DEFINITION_IDS]);
    expect(result.objects.filter((object) => object.type === 'extension-definition')).toHaveLength(3);
    expect(result.added).toBe(4);
    expect(result.served).toBe(3);
    expect(result.definitionsSent).toBe(true);
  });
  it('a page without SSTIX content carries none', async () => {
    const selected = [tool(1), tool(2)];
    world.objects = selected;
    const result = await page(selected);
    expect(ids(result.objects)).toEqual(selected.map((object) => object.stix.id));
    expect(result.added).toBe(0);
    expect(result.definitionsSent).toBe(false);
  });
  it('a later page of the same read carries none: they were sent', async () => {
    const tlp = marking(1);
    const selected = [note(1, { object_marking_refs: [tlp.stix.id] }), note(2)];
    world.objects = [tlp, ...selected];
    const result = await page(selected, 500, true, SYSTEM_USER, { definitions: false });
    expect(ids(result.objects)).toEqual([idOf('note', 1), idOf('note', 2), tlp.stix.id]);
    expect(result.definitionsSent).toBe(false);
  });
  it('a definition object that is selected is not added again', async () => {
    const [producer] = SSTIX_DEFINITION_OBJECTS;
    const own = { internal_id: 'internal-producer', standard_id: producer.id, entity_type: 'Organization', stix: { id: producer.id, type: 'identity' } };
    const selected = [own, note(1)];
    world.objects = selected;
    const result = await page(selected);
    expect(ids(result.objects)).toEqual([producer.id, idOf('note', 1), ...DEFINITION_IDS.slice(1)]);
  });
});

describe('SSTIX TAXII page: marking definitions', () => {
  it('the marking definitions the objects name are added once, after the objects', async () => {
    const tlp = marking(1);
    const selected = [tool(1, { object_marking_refs: [tlp.stix.id] }), tool(2, { object_marking_refs: [tlp.stix.id] })];
    world.objects = [tlp, ...selected];
    const result = await page(selected);
    expect(ids(result.objects)).toEqual([idOf('tool', 1), idOf('tool', 2), tlp.stix.id]);
    expect(result.first?.id).toBe(idOf('tool', 1));
    expect(result.last?.id).toBe(idOf('tool', 2));
  });
  it('a marking definition named only inside SSTIX content is added, also under the ID its producer gave it', async () => {
    const statement: Stored = { ...marking(2), x_opencti_stix_ids: [idOf('marking-definition', 99)] };
    const selected = [stored('Sstix-Observation', 'sstix-observation', 1, { handling: { statement_ref: idOf('marking-definition', 99) }, extensions: { [STIX_EXT_SSTIX_E03]: { extension_type: 'new-sco' } } })];
    world.objects = [statement, ...selected];
    const result = await page(selected);
    expect(ids(result.objects)).toEqual([selected[0].stix.id, ...DEFINITION_IDS, statement.stix.id]);
  });
  it('a marking definition the requesting user may not see is not added', async () => {
    const tlp = marking(1);
    const statement = marking(2);
    const selected = [stored('Sstix-Observation', 'sstix-observation', 1, {
      object_marking_refs: [tlp.stix.id],
      handling: { statement_ref: statement.stix.id },
      extensions: { [STIX_EXT_SSTIX_E03]: { extension_type: 'new-sco' } },
    })];
    world.objects = [tlp, statement, ...selected];
    const restricted = await page(selected, 500, true, reader([tlp]));
    expect(ids(restricted.objects)).toEqual([selected[0].stix.id, ...DEFINITION_IDS, tlp.stix.id]);
    const all = await page(selected, 500, true, reader([tlp, statement]));
    expect(ids(all.objects)).toEqual([selected[0].stix.id, ...DEFINITION_IDS, tlp.stix.id, statement.stix.id]);
  });
  it('a marking definition that is not stored is left out, and asked for once', async () => {
    const selected = [tool(1, { object_marking_refs: [idOf('marking-definition', 7)] })];
    world.objects = selected;
    const result = await page(selected);
    expect(ids(result.objects)).toEqual([idOf('tool', 1)]);
    expect(world.loads).toHaveLength(2);
  });
});

describe('SSTIX TAXII page: creators and relationship ends', () => {
  it('a relationship comes with its two ends, their creator and their marking definitions', async () => {
    const tlp = marking(1);
    const creator = identity(1, { object_marking_refs: [tlp.stix.id] });
    const from = tool(1, { created_by_ref: creator.stix.id });
    const to = tool(2);
    const link = relationship(1, from, to);
    world.objects = [tlp, creator, from, to, link];
    const result = await page([link]);
    expect(ids(result.objects)).toEqual([link.stix.id, tlp.stix.id, creator.stix.id, from.stix.id, to.stix.id]);
    expect(result.first?.id).toBe(link.stix.id);
    expect(result.last?.id).toBe(link.stix.id);
    expect(result.added).toBe(4);
  });
  it('an end that is selected on the same page is not sent twice', async () => {
    const from = tool(1);
    const to = tool(2);
    const link = relationship(1, from, to);
    world.objects = [from, to, link];
    const result = await page([link, from, to]);
    expect(ids(result.objects)).toEqual([link.stix.id, from.stix.id, to.stix.id]);
    expect(result.added).toBe(0);
  });
  it('a Note comes with its creator and not with the objects it lists', async () => {
    const creator = identity(1);
    const listed = tool(1);
    const carrier = note(1, { created_by_ref: creator.stix.id, object_refs: [listed.stix.id] });
    world.objects = [creator, listed, carrier];
    const result = await page([carrier]);
    expect(ids(result.objects)).toEqual([carrier.stix.id, ...DEFINITION_IDS, creator.stix.id]);
  });
  it('without them (a public collection, or switched off): marking definitions and definitions only', async () => {
    const tlp = marking(1);
    const creator = identity(1);
    const end = tool(1);
    const carrier = note(1, { created_by_ref: creator.stix.id, object_marking_refs: [tlp.stix.id] });
    const link = relationship(1, end, creator);
    world.objects = [tlp, creator, end, carrier, link];
    const result = await page([carrier, link], 500, true, SYSTEM_USER, { references: false });
    expect(ids(result.objects)).toEqual([carrier.stix.id, link.stix.id, ...DEFINITION_IDS, tlp.stix.id]);
    expect(world.loads).toHaveLength(2);
  });
});

describe('SSTIX TAXII page: the limit of the request', () => {
  it('a page never holds more objects than the limit, and says how many selected objects it served', async () => {
    const tlp = marking(1);
    const selected = [1, 2, 3, 4, 5, 6].map((n) => tool(n, { object_marking_refs: [tlp.stix.id] }));
    world.objects = [tlp, ...selected];
    const result = await page(selected, 4);
    expect(result.objects).toHaveLength(4);
    expect(ids(result.objects)).toEqual([idOf('tool', 1), idOf('tool', 2), idOf('tool', 3), tlp.stix.id]);
    expect(result.served).toBe(3);
    expect(result.last?.id).toBe(idOf('tool', 3));
  });
  it('the page is cut before the object whose needs do not fit', async () => {
    const creator = identity(1);
    const ends = [1, 2, 3, 4].map((n) => tool(n, { created_by_ref: creator.stix.id }));
    const selected = [tool(9), relationship(1, ends[0], ends[1]), relationship(2, ends[2], ends[3])];
    world.objects = [creator, ...ends, ...selected];
    const result = await page(selected, 6);
    expect(ids(result.objects)).toEqual([idOf('tool', 9), idOf('relationship', 1), creator.stix.id, ends[0].stix.id, ends[1].stix.id]);
    expect(result.served).toBe(2);
  });
  it('the definitions count: a small page with SSTIX content holds fewer selected objects', async () => {
    const selected = [1, 2, 3, 4, 5].map((n) => note(n));
    world.objects = selected;
    const result = await page(selected, 5);
    expect(ids(result.objects)).toEqual([idOf('note', 1), ...DEFINITION_IDS]);
    expect(result.served).toBe(1);
    const later = await page(selected, 5, true, SYSTEM_USER, { definitions: false });
    expect(ids(later.objects)).toEqual(selected.map((object) => object.stix.id));
    expect(later.served).toBe(5);
  });
  it('the first object is always served: with what fits when not all it needs fits, marking definitions first', async () => {
    const tlp = marking(1);
    const creator = identity(1);
    const carrier = note(1, { created_by_ref: creator.stix.id, object_marking_refs: [tlp.stix.id] });
    world.objects = [tlp, creator, carrier, note(2)];
    const result = await page([carrier, world.objects[3]], 2);
    expect(ids(result.objects)).toEqual([carrier.stix.id, tlp.stix.id]);
    expect(result.served).toBe(1);
    expect(result.definitionsSent).toBe(false);
    const alone = await page([carrier], 1);
    expect(ids(alone.objects)).toEqual([carrier.stix.id]);
    expect(alone.served).toBe(1);
  });
  it('the definitions of SSTIX are served all together or not at all', async () => {
    const tlp = marking(1);
    const creator = identity(1);
    const carrier = note(1, { created_by_ref: creator.stix.id, object_marking_refs: [tlp.stix.id] });
    world.objects = [tlp, creator, carrier];
    const short = await page([carrier], 6);
    expect(ids(short.objects)).toEqual([carrier.stix.id, tlp.stix.id, creator.stix.id]);
    expect(short.definitionsSent).toBe(false);
    const enough = await page([carrier], 7);
    expect(ids(enough.objects)).toEqual([carrier.stix.id, ...DEFINITION_IDS, tlp.stix.id, creator.stix.id]);
    expect(enough.definitionsSent).toBe(true);
  });
  it('when the definitions do not fit with the first object they wait, and the page is filled without them', async () => {
    const creator = identity(1);
    const carrier = note(1, { created_by_ref: creator.stix.id });
    const selected = [carrier, note(2), tool(1), note(3), tool(2)];
    const later = [note(4), note(5)];
    world.objects = [creator, ...selected, ...later];
    const first = await page(selected, 5);
    expect(ids(first.objects)).toEqual([carrier.stix.id, idOf('note', 2), idOf('tool', 1), idOf('note', 3), creator.stix.id]);
    expect(first.served).toBe(4);
    expect(first.definitionsSent).toBe(false);
    // The next page of the read starts with an object that leaves room for them
    const second = await page([selected[4], later[0]], 5);
    expect(ids(second.objects)).toEqual([idOf('tool', 2)]);
    expect(second.served).toBe(1);
    expect(second.definitionsSent).toBe(false);
    const third = await page(later, 5);
    expect(ids(third.objects)).toEqual([idOf('note', 4), ...DEFINITION_IDS]);
    expect(third.definitionsSent).toBe(true);
  });
  it('a page that starts without SSTIX content ends before the object that would bring the definitions past the limit', async () => {
    const selected = [tool(1), tool(2), note(1), tool(3)];
    world.objects = selected;
    const result = await page(selected, 6);
    expect(ids(result.objects)).toEqual([idOf('tool', 1), idOf('tool', 2)]);
    expect(result.served).toBe(2);
    const next = await page(selected.slice(2), 6);
    expect(ids(next.objects)).toEqual([idOf('note', 1), idOf('tool', 3), ...DEFINITION_IDS]);
    expect(next.definitionsSent).toBe(true);
  });
  it('an object the user may not see takes no room, and the page moves past it', async () => {
    const selected = [tool(1), tool(2), tool(3)];
    world.objects = [selected[0], selected[2]];
    const result = await page(selected, 2);
    expect(ids(result.objects)).toEqual([idOf('tool', 1), idOf('tool', 3)]);
    expect(result.served).toBe(3);
    world.objects = [];
    const empty = await page(selected, 2);
    expect(empty.objects).toEqual([]);
    expect(empty.served).toBe(3);
    expect(empty.first).toBeUndefined();
  });
});

describe('SSTIX TAXII page: the bytes of an Artifact', () => {
  it('an Artifact gets its bytes', async () => {
    const selected = [tool(1), artifact(1, 100)];
    world.objects = selected;
    const result = await page(selected);
    expect(result.objects[1].payload_bin).toBe('bytes-of-internal-artifact-1');
    expect(result.objects[0].payload_bin).toBeUndefined();
    expect(world.sizes).toEqual(['internal-artifact-1']);
  });
  it('the page is cut before the Artifact that would pass the budget, and no byte of it is read', async () => {
    settings.values['sstix:taxii_page_file_bytes'] = 250;
    const selected = [artifact(1, 100), artifact(2, 100), artifact(3, 100), tool(1)];
    world.objects = selected;
    const result = await page(selected);
    expect(ids(result.objects)).toEqual([idOf('artifact', 1), idOf('artifact', 2)]);
    expect(result.served).toBe(2);
    expect(world.reads).toEqual(['internal-artifact-1', 'internal-artifact-2']);
  });
  it('the first Artifact is served with its bytes even when it alone passes the budget', async () => {
    settings.values['sstix:taxii_page_file_bytes'] = 50;
    const selected = [artifact(1, 100), artifact(2, 10)];
    world.objects = selected;
    const result = await page(selected);
    expect(ids(result.objects)).toEqual([idOf('artifact', 1)]);
    expect(result.objects[0].payload_bin).toBe('bytes-of-internal-artifact-1');
    expect(result.served).toBe(1);
  });
  it('a file above the cap of one Artifact is not read and takes nothing from the budget', async () => {
    settings.values['sstix:artifact_payload_max_bytes'] = 150;
    settings.values['sstix:taxii_page_file_bytes'] = 250;
    const selected = [artifact(1, 200), artifact(2, 100), artifact(3, 100)];
    world.objects = selected;
    const result = await page(selected);
    expect(ids(result.objects)).toEqual(selected.map((object) => object.stix.id));
    expect(result.objects[0].payload_bin).toBeUndefined();
    expect(result.objects[1].payload_bin).toBeDefined();
    expect(world.reads).toEqual(['internal-artifact-2', 'internal-artifact-3']);
  });
  it('a file above the cap is reported once, with the ID of the Artifact and the size of the file', async () => {
    settings.values['sstix:artifact_payload_max_bytes'] = 150;
    const warn = vi.spyOn(logApp, 'warn').mockImplementation(() => undefined);
    try {
      const selected = [artifact(1, 200), artifact(2, 150), artifact(3, undefined), tool(1)];
      world.objects = selected;
      const result = await page(selected);
      expect(ids(result.objects)).toEqual(selected.map((object) => object.stix.id));
      const said = warn.mock.calls.filter(([message]) => String(message).includes('above the cap'));
      expect(said).toHaveLength(1);
      expect(said[0][1]).toEqual({ id: idOf('artifact', 1), file_bytes: 200, cap_bytes: 150 });
    } finally {
      warn.mockRestore();
    }
  });
  it('an Artifact above the cap that the page does not serve is not reported on that page', async () => {
    settings.values['sstix:artifact_payload_max_bytes'] = 150;
    const warn = vi.spyOn(logApp, 'warn').mockImplementation(() => undefined);
    try {
      const selected = [tool(1), tool(2), artifact(1, 200)];
      world.objects = selected;
      const result = await page(selected, 2);
      expect(ids(result.objects)).toEqual([idOf('tool', 1), idOf('tool', 2)]);
      expect(warn.mock.calls.filter(([message]) => String(message).includes('above the cap'))).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });
  it('an Artifact without a file is served as it is', async () => {
    const selected = [artifact(1, undefined)];
    world.objects = selected;
    const result = await page(selected);
    expect(result.objects[0].payload_bin).toBeUndefined();
    expect(world.reads).toEqual([]);
  });
  it('an Artifact added as the end of a relationship gets its bytes and counts in the budget', async () => {
    settings.values['sstix:taxii_page_file_bytes'] = 150;
    const file = artifact(1, 100);
    const other = artifact(2, 100);
    const selected = [relationship(1, tool(1), file), other];
    world.objects = [tool(1), file, ...selected];
    const result = await page(selected);
    expect(ids(result.objects)).toEqual([idOf('relationship', 1), idOf('tool', 1), idOf('artifact', 1)]);
    expect(result.objects[2].payload_bin).toBe('bytes-of-internal-artifact-1');
    expect(result.served).toBe(1);
  });
});

describe('SSTIX TAXII page: a request that names objects or types', () => {
  it('gets the selected objects and nothing else, and an Artifact still gets its bytes', async () => {
    const tlp = marking(1);
    const creator = identity(1);
    const selected = [note(1, { created_by_ref: creator.stix.id, object_marking_refs: [tlp.stix.id] }), artifact(1, 100)];
    world.objects = [tlp, creator, ...selected];
    const result = await page(selected, 500, false);
    expect(ids(result.objects)).toEqual(selected.map((object) => object.stix.id));
    expect(result.objects[1].payload_bin).toBe('bytes-of-internal-artifact-1');
    expect(result.added).toBe(0);
    expect(world.loads).toHaveLength(1);
  });
});
