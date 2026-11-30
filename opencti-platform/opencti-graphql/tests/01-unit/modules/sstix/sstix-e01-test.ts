import { describe, expect, it } from 'vitest';
import { STIX_EXT_SSTIX_E01 } from '../../../../src/modules/sstix/sstix-constants';
import { computeNoteId, deriveE01Attributes, e01KindOf, isFixedNoteId, noteIdentityInput, sameRecordKey } from '../../../../src/modules/sstix/sstix-e01';
import { checkSstixPayload } from '../../../../src/modules/sstix/sstix-validation';
import { e01PayloadOf, loadSstixE01Cases, loadSstixFixture, SSTIX_FIXTURE_NAMES, type StixLikeObject } from './sstix-test-utils';

const reference = loadSstixE01Cases();
const { cases } = reference;
const receivedOf = (object: StixLikeObject) => ({ created_by_ref: object.created_by_ref, content: object.content, object_refs: object.object_refs });
const idOf = (object: StixLikeObject) => computeNoteId(e01PayloadOf(object), receivedOf(object));

describe('SSTIX E01 note IDs (registry recipes e01_record and e01_assertion)', () => {
  it('should use reference IDs computed from the expected package revision', () => {
    expect(reference.package_revision).toEqual('revision-3');
    expect(Object.values(reference.packaged).flat().length).toEqual(260);
  });

  it('should compute the reference ID for every packaged E01 note', () => {
    let checked = 0;
    const kinds = { record: 0, assertion: 0 };
    SSTIX_FIXTURE_NAMES.forEach((name) => {
      loadSstixFixture(name).filter((object) => object.extensions?.[STIX_EXT_SSTIX_E01]).forEach((object) => {
        const expected = reference.packaged[name].find((note) => note.id === object.id);
        expect(expected, `${name} ${object.id}`).toBeDefined();
        expect(idOf(object), `${name} ${object.id}`).toEqual(expected?.computed_id);
        expect(e01KindOf(e01PayloadOf(object)), `${name} ${object.id}`).toEqual(expected?.kind);
        kinds[e01KindOf(e01PayloadOf(object))] += 1;
        checked += 1;
      });
    });
    expect(checked).toEqual(260);
    expect(kinds).toEqual({ record: 140, assertion: 120 });
  });

  it('should compute the reference ID for every test-only case with a valid payload', () => {
    const valid = Object.entries(cases).filter(([, testCase]) => testCase.computed_id !== null);
    expect(valid.length).toEqual(15);
    valid.forEach(([name, testCase]) => {
      expect(checkSstixPayload('E01', e01PayloadOf(testCase.object)), name).toEqual([]);
      expect(idOf(testCase.object), name).toEqual(testCase.computed_id);
    });
  });

  it('should give one ID to one source record whatever ID and text it arrives with', () => {
    const record = cases['record-a'].object;
    expect(idOf(cases['record-a-fresh-id'].object)).toEqual(idOf(record));
    expect(idOf({ ...record, content: 'another text', object_refs: [] })).toEqual(idOf(record));
  });

  it('should give another ID to the same record key from another producer, and to another record key', () => {
    expect(idOf(cases['record-a-other-producer'].object)).not.toEqual(idOf(cases['record-a'].object));
    expect(idOf(cases['record-a-other-key'].object)).not.toEqual(idOf(cases['record-a'].object));
  });

  it('should leave created_by_ref out of the hashed object when the note has none', () => {
    const { object } = cases['record-no-creator'];
    expect(object.created_by_ref).toBeUndefined();
    expect(Object.keys(noteIdentityInput(e01PayloadOf(object), receivedOf(object)))).toEqual(['record_key']);
    expect(Object.keys(noteIdentityInput(e01PayloadOf(object), { created_by_ref: null }))).toEqual(['record_key']);
  });

  it('should hash content, object_refs and the whole extension of an assessment', () => {
    const { object } = cases['assessment-a-v1'];
    const base = idOf(object);
    expect(Object.keys(noteIdentityInput(e01PayloadOf(object), receivedOf(object))).sort()).toEqual(['content', 'created_by_ref', 'extension', 'object_refs']);
    expect(idOf({ ...object, content: `${object.content} ` })).not.toEqual(base);
    expect(idOf({ ...object, object_refs: object.object_refs.slice(1) })).not.toEqual(base);
    expect(idOf({ ...object, object_refs: [...object.object_refs].reverse() })).not.toEqual(base);
    const changed = structuredClone(object);
    changed.extensions[STIX_EXT_SSTIX_E01].assertion.body.result = 'not-supported';
    expect(idOf(changed)).not.toEqual(base);
    // created and modified are not part of the identity
    expect(idOf({ ...object, modified: '2030-01-01T00:00:00.000Z' })).toEqual(base);
  });

  it('should depend on the text as received: a rewritten code tag gives another ID', () => {
    const { object } = cases['assessment-code-tag'];
    expect(object.content).toContain('<code>');
    const rewritten = object.content.replaceAll('<code>', '`').replaceAll('</code>', '`');
    expect(idOf({ ...object, content: rewritten })).not.toEqual(cases['assessment-code-tag'].computed_id);
  });
});

describe('SSTIX E01 helpers', () => {
  it('should tell a name-based note ID from a random one', () => {
    expect(isFixedNoteId(cases['record-fixed-id'].object.id)).toBe(true);
    expect(isFixedNoteId(cases['record-a'].computed_id)).toBe(true);
    expect(isFixedNoteId(cases['record-a'].object.id)).toBe(false);
    expect(isFixedNoteId('infrastructure--0e1dea99-dfd3-5d54-afab-e799c491dca4')).toBe(false);
    expect(isFixedNoteId('note--not-a-uuid')).toBe(false);
    expect(isFixedNoteId(undefined)).toBe(false);
  });

  it('should compare source records by their record key', () => {
    const record = e01PayloadOf(cases['record-a'].object);
    expect(sameRecordKey(record, e01PayloadOf(cases['record-a-other-producer'].object))).toBe(true);
    expect(sameRecordKey(record, e01PayloadOf(cases['record-a-other-key'].object))).toBe(false);
  });

  it('should derive the search attributes of a source record and of an assessment', () => {
    const record = e01PayloadOf(cases['record-a'].object);
    expect(deriveE01Attributes(record)).toEqual({
      x_sstix_e01_kind: 'record',
      x_sstix_evidence_kind: 'direct-record',
      x_sstix_source_namespace: record.record.record_key.source_namespace,
      x_sstix_record_locator: '/records/opencti-step-3/a',
    });
    expect(deriveE01Attributes(e01PayloadOf(cases['assessment-a-v1'].object))).toEqual({
      x_sstix_e01_kind: 'assertion',
      x_sstix_assertion_kind: 'relationship-evidence',
    });
  });
});
