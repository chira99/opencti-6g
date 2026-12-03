import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../../../src/modules/index';
import { assertSstixEditAllowed, assertSstixLinkDeletionAllowed, assertSstixMergeAllowed } from '../../../../src/modules/sstix/sstix-guard';
import { ENTITY_TYPE_SSTIX_OBSERVATION, SSTIX_EDIT_NOT_ALLOWED, SSTIX_MERGE_NOT_ALLOWED } from '../../../../src/modules/sstix/sstix-names';
import { ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_CONTAINER_REPORT, ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import { RELATION_CREATED_BY, RELATION_OBJECT, RELATION_OBJECT_LABEL } from '../../../../src/schema/stixRefRelationship';

// Step 7: what the platform's own operations may not do to a stored SSTIX object.
// An edit of an E01 Note (content, a link its producer lists, its producer), the deletion
// of such a link by its own ID, and a merge whose source carries SSTIX content.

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
// The producer listed two objects. The platform knows the first by another ID of its own,
// and holds the producer's ID as a former one; the second kept the producer's ID.
const LISTED_BY_FORMER_ID = `infrastructure--${uuid(11)}`;
const LISTED_BY_OWN_ID = `infrastructure--${uuid(12)}`;
const first = { internal_id: uuid(1), standard_id: `infrastructure--${uuid(21)}`, x_opencti_stix_ids: [LISTED_BY_FORMER_ID], entity_type: ENTITY_TYPE_INFRASTRUCTURE };
const second = { internal_id: uuid(2), standard_id: LISTED_BY_OWN_ID, entity_type: ENTITY_TYPE_INFRASTRUCTURE };
// Linked on the platform after import: the producer's list does not have it
const added = { internal_id: uuid(3), standard_id: `infrastructure--${uuid(23)}`, entity_type: ENTITY_TYPE_INFRASTRUCTURE };
const another = { internal_id: uuid(4), standard_id: `infrastructure--${uuid(24)}`, entity_type: ENTITY_TYPE_INFRASTRUCTURE };
const producer = { internal_id: uuid(5), standard_id: `identity--${uuid(25)}` };
const otherIdentity = { internal_id: uuid(6), standard_id: `identity--${uuid(26)}` };

const sstixNote = (more: Record<string, any> = {}): Record<string, any> => ({
  entity_type: NOTE,
  internal_id: uuid(9),
  standard_id: `note--${uuid(29)}`,
  content: 'the text of the record',
  x_sstix_e01: '{"extension_type":"property-extension"}',
  x_sstix_object_refs: [LISTED_BY_FORMER_ID, LISTED_BY_OWN_ID],
  objects: [first, second, added],
  createdBy: producer,
  'created-by': producer.internal_id,
  ...more,
});
const plainNote = (): Record<string, any> => ({ ...sstixNote(), x_sstix_e01: undefined, x_sstix_object_refs: undefined });
const errorOf = (action: () => unknown): any => {
  try {
    action();
  } catch (e) {
    return e;
  }
  return undefined;
};
const expectRefused = (error: any, property: string) => {
  expect(error?.extensions?.code).toEqual(SSTIX_EDIT_NOT_ALLOWED);
  expect(error.message).toContain('SSTIX_EDIT_NOT_ALLOWED');
  expect(error.message).toContain(`note--${uuid(29)}`);
  expect(error.message).toContain('Nothing was changed');
  expect(error.extensions.data.property).toEqual(property);
  expect(error.extensions.data.http_status).toEqual(400);
};

describe('SSTIX guard: an edit of an E01 note', () => {
  it('should refuse a change of the content', () => {
    expectRefused(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'content', value: ['another text'] }])), 'content');
    expectRefused(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'content', value: [] }])), 'content');
    expectRefused(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'content', value: ['more'], operation: 'add' }])), 'content');
  });

  it('should let the content through when it does not change, and when the same change carries the payload', () => {
    expect(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'content', value: ['the text of the record'] }]))).toBeUndefined();
    const version = [{ key: 'content', value: ['another text'] }, { key: 'x_sstix_e01', value: ['{"extension_type":"property-extension","record":{}}'] }];
    expect(errorOf(() => assertSstixEditAllowed(sstixNote(), version))).toBeUndefined();
  });

  it('should refuse the removal of a link that the producer lists, whichever ID names the target', () => {
    const byFormerId = errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'objects', value: [first], operation: 'remove' }]));
    expectRefused(byFormerId, 'object_refs');
    expect(byFormerId.extensions.data.targets).toEqual([first.standard_id]);
    expect(byFormerId.message).toContain('Adding a link is allowed');
    expectRefused(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'objects', value: [added, second], operation: 'remove' }])), 'object_refs');
    // The same change under the name the STIX form has
    expectRefused(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'object_refs', value: [second], operation: 'remove' }])), 'object_refs');
  });

  it('should refuse a replacement of the links that loses one the producer lists', () => {
    const error = errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'objects', value: [first, added, another] }]));
    expectRefused(error, 'object_refs');
    expect(error.extensions.data.targets).toEqual([second.standard_id]);
    expectRefused(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'objects', value: [], operation: 'replace' }])), 'object_refs');
  });

  it('should allow adding a link, removing one that was added on the platform, and a replacement that keeps the listed ones', () => {
    expect(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'objects', value: [another], operation: 'add' }]))).toBeUndefined();
    expect(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'objects', value: [added], operation: 'remove' }]))).toBeUndefined();
    expect(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'objects', value: [second, first, another] }]))).toBeUndefined();
  });

  it('should let the links through when the same change carries the list of the producer', () => {
    const version = [{ key: 'objects', value: [first] }, { key: 'x_sstix_object_refs', value: [LISTED_BY_FORMER_ID] }];
    expect(errorOf(() => assertSstixEditAllowed(sstixNote(), version))).toBeUndefined();
  });

  it('should refuse a change of the producer', () => {
    expectRefused(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'createdBy', value: [otherIdentity] }])), 'created_by_ref');
    expectRefused(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'createdBy', value: [] }])), 'created_by_ref');
    expectRefused(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'created_by_ref', value: [otherIdentity] }])), 'created_by_ref');
    // A note that arrived without a producer does not get one on the platform
    expectRefused(errorOf(() => assertSstixEditAllowed(sstixNote({ createdBy: undefined, 'created-by': undefined }), [{ key: 'createdBy', value: [producer] }])), 'created_by_ref');
  });

  // relationDelete(toId: <producer>, relationship_type: "created-by") reaches the update as a
  // removal with the stored producer as its value. The platform reads that as "set it to
  // this target" and changes nothing; the guard refuses what was asked for.
  it('should refuse the removal of the producer, which the platform itself would answer without an error', () => {
    const error = errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'createdBy', value: [producer], operation: 'remove' }]));
    expectRefused(error, 'created_by_ref');
    expect(error.message).toContain('cannot be changed or removed');
  });

  it('should let the producer through when it stays the same', () => {
    expect(errorOf(() => assertSstixEditAllowed(sstixNote(), [{ key: 'createdBy', value: [producer] }]))).toBeUndefined();
    expect(errorOf(() => assertSstixEditAllowed(sstixNote({ createdBy: undefined, 'created-by': undefined }), [{ key: 'createdBy', value: [] }]))).toBeUndefined();
  });

  it('should leave every other property to the platform', () => {
    const changes = [
      { key: 'attribute_abstract', value: ['a summary'] },
      { key: 'objectLabel', value: [{ internal_id: uuid(40) }], operation: 'remove' },
      { key: 'objectMarking', value: [{ internal_id: uuid(41) }] },
      { key: 'confidence', value: [10] },
    ];
    expect(errorOf(() => assertSstixEditAllowed(sstixNote(), changes))).toBeUndefined();
  });

  it('should not judge an import: the write path decides what an incoming version changes', () => {
    const version = [{ key: 'content', value: ['another text'] }, { key: 'objects', value: [first] }, { key: 'createdBy', value: [otherIdentity] }];
    expect(errorOf(() => assertSstixEditAllowed(sstixNote(), version, { upsert: true }))).toBeUndefined();
    // A synchronised upsert carries the option too, set to false
    expect(errorOf(() => assertSstixEditAllowed(sstixNote(), version, { upsert: false }))).toBeUndefined();
    expectRefused(errorOf(() => assertSstixEditAllowed(sstixNote(), version, { locks: [] })), 'content');
  });

  it('should do nothing for a note without E01, for another type, and with the flag off', () => {
    const changes = [{ key: 'content', value: ['another text'] }, { key: 'objects', value: [], operation: 'replace' }, { key: 'createdBy', value: [] }];
    expect(errorOf(() => assertSstixEditAllowed(plainNote(), changes))).toBeUndefined();
    expect(errorOf(() => assertSstixEditAllowed({ ...sstixNote(), entity_type: ENTITY_TYPE_CONTAINER_REPORT }, changes))).toBeUndefined();
    expect(errorOf(() => assertSstixEditAllowed(undefined, changes))).toBeUndefined();
    flag.enabled = false;
    expect(errorOf(() => assertSstixEditAllowed(sstixNote(), changes))).toBeUndefined();
  });
});

describe('SSTIX guard: a link deleted by its own ID', () => {
  const linkOf = (type: string, from: Record<string, any>, to: Record<string, any>) => ({ entity_type: type, internal_id: uuid(50), from, to });

  it('should refuse the link to an object that the producer lists', () => {
    expectRefused(errorOf(() => assertSstixLinkDeletionAllowed(linkOf(RELATION_OBJECT, sstixNote(), first))), 'object_refs');
    expectRefused(errorOf(() => assertSstixLinkDeletionAllowed(linkOf(RELATION_OBJECT, sstixNote(), second))), 'object_refs');
  });

  it('should refuse the link to the producer', () => {
    expectRefused(errorOf(() => assertSstixLinkDeletionAllowed(linkOf(RELATION_CREATED_BY, sstixNote(), producer))), 'created_by_ref');
  });

  it('should allow a link that was added on the platform, and any other kind of link', () => {
    expect(errorOf(() => assertSstixLinkDeletionAllowed(linkOf(RELATION_OBJECT, sstixNote(), added)))).toBeUndefined();
    expect(errorOf(() => assertSstixLinkDeletionAllowed(linkOf(RELATION_OBJECT_LABEL, sstixNote(), { internal_id: uuid(40) })))).toBeUndefined();
  });

  it('should do nothing for a note without E01, for an element that is not a link, and with the flag off', () => {
    expect(errorOf(() => assertSstixLinkDeletionAllowed(linkOf(RELATION_OBJECT, plainNote(), first)))).toBeUndefined();
    expect(errorOf(() => assertSstixLinkDeletionAllowed(sstixNote() as any))).toBeUndefined();
    flag.enabled = false;
    expect(errorOf(() => assertSstixLinkDeletionAllowed(linkOf(RELATION_OBJECT, sstixNote(), first)))).toBeUndefined();
    expect(errorOf(() => assertSstixLinkDeletionAllowed(linkOf(RELATION_CREATED_BY, sstixNote(), producer)))).toBeUndefined();
  });
});

// The six merges of the first checks of step 7 (runs/2026-12-01/step-7-first-checks.md):
// the four whose source carries SSTIX content damaged it, the other two did not
describe('SSTIX guard: a merge', () => {
  const sstixNoteA = sstixNote({ internal_id: uuid(61), standard_id: `note--${uuid(61)}` });
  const sstixNoteB = sstixNote({ internal_id: uuid(62), standard_id: `note--${uuid(62)}` });
  const plainNoteC = { entity_type: NOTE, internal_id: uuid(63), standard_id: `note--${uuid(63)}`, content: 'plain' };
  const resourceOf = (n: number, payload?: string) => ({ entity_type: ENTITY_TYPE_INFRASTRUCTURE, internal_id: uuid(n), standard_id: `infrastructure--${uuid(n)}`, x_sstix_e02: payload });
  const sstixResourceA = resourceOf(71, '{"asset_kind":"network-function"}');
  const sstixResourceB = resourceOf(72, '{"asset_kind":"network-function"}');
  const plainResourceC = resourceOf(73);
  const expectMergeRefused = (error: any, sources: string[]) => {
    expect(error?.extensions?.code).toEqual(SSTIX_MERGE_NOT_ALLOWED);
    expect(error.message).toContain('SSTIX_MERGE_NOT_ALLOWED');
    expect(error.message).toContain('Merging an object without SSTIX content into the SSTIX object is allowed');
    expect(error.message).toContain('Nothing was merged');
    sources.forEach((source) => expect(error.message).toContain(source));
    expect(error.extensions.data.sources).toEqual(sources);
    expect(error.extensions.data.http_status).toEqual(400);
  };

  it('should refuse an SSTIX note merged into a plain note', () => {
    expectMergeRefused(errorOf(() => assertSstixMergeAllowed(plainNoteC.internal_id, [plainNoteC, sstixNoteA])), [sstixNoteA.standard_id]);
  });

  it('should refuse an SSTIX note merged into another SSTIX note', () => {
    expectMergeRefused(errorOf(() => assertSstixMergeAllowed(sstixNoteA.internal_id, [sstixNoteA, sstixNoteB])), [sstixNoteB.standard_id]);
  });

  it('should refuse an SSTIX resource merged into a plain resource', () => {
    expectMergeRefused(errorOf(() => assertSstixMergeAllowed(plainResourceC.internal_id, [sstixResourceA, plainResourceC])), [sstixResourceA.standard_id]);
  });

  it('should refuse an SSTIX resource merged into another SSTIX resource', () => {
    expectMergeRefused(errorOf(() => assertSstixMergeAllowed(sstixResourceA.internal_id, [sstixResourceA, sstixResourceB])), [sstixResourceB.standard_id]);
  });

  it('should allow a plain note merged into an SSTIX note', () => {
    expect(errorOf(() => assertSstixMergeAllowed(sstixNoteA.internal_id, [sstixNoteA, plainNoteC]))).toBeUndefined();
  });

  it('should allow a plain resource merged into an SSTIX resource', () => {
    expect(errorOf(() => assertSstixMergeAllowed(sstixResourceA.internal_id, [plainResourceC, sstixResourceA]))).toBeUndefined();
  });

  it('should name every refused source, and refuse an observation as a source too', () => {
    const observation = { entity_type: ENTITY_TYPE_SSTIX_OBSERVATION, internal_id: uuid(81), standard_id: `sstix-observation--${uuid(81)}`, x_sstix_e03: '{}' };
    const other = { ...observation, internal_id: uuid(82), standard_id: `sstix-observation--${uuid(82)}` };
    expectMergeRefused(errorOf(() => assertSstixMergeAllowed(observation.internal_id, [observation, other])), [other.standard_id]);
    expectMergeRefused(
      errorOf(() => assertSstixMergeAllowed(plainResourceC.internal_id, [plainResourceC, sstixResourceA, sstixResourceB])),
      [sstixResourceA.standard_id, sstixResourceB.standard_id],
    );
  });

  it('should find the target by any ID it is known by', () => {
    const target = { ...sstixResourceA, x_opencti_stix_ids: [`infrastructure--${uuid(99)}`] };
    expect(errorOf(() => assertSstixMergeAllowed(target.standard_id, [target, plainResourceC]))).toBeUndefined();
    expect(errorOf(() => assertSstixMergeAllowed(`infrastructure--${uuid(99)}`, [target, plainResourceC]))).toBeUndefined();
  });

  it('should leave objects without SSTIX content, and everything with the flag off, to the platform', () => {
    expect(errorOf(() => assertSstixMergeAllowed(plainResourceC.internal_id, [plainResourceC, resourceOf(74)]))).toBeUndefined();
    flag.enabled = false;
    expect(errorOf(() => assertSstixMergeAllowed(plainNoteC.internal_id, [plainNoteC, sstixNoteA]))).toBeUndefined();
  });
});
