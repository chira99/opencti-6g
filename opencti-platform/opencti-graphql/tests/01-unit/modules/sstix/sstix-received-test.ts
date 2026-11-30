import { describe, expect, it } from 'vitest';
import { STIX_EXT_SSTIX_E01, STIX_TYPE_SSTIX_OBSERVATION } from '../../../../src/modules/sstix/sstix-constants';
import { captureSstixReceived, SSTIX_RECEIVED_KEY } from '../../../../src/modules/sstix/sstix-received';
import { Stix2Splitter } from '../../../../src/utils/stix2-splitter';
import { loadSstixE01Cases, loadSstixFixture, SSTIX_FIXTURE_NAMES, type StixLikeObject } from './sstix-test-utils';

const { cases } = loadSstixE01Cases();
const noteOf = (name: string): StixLikeObject => structuredClone(cases[name].object);

// The platform splits a bundle that arrives through the API before it reaches the worker
const split = (objects: StixLikeObject[]): Map<string, StixLikeObject> => {
  const bundle = { type: 'bundle', id: 'bundle--5f3e3cca-be90-4562-9a1c-e924c63dca87', objects: structuredClone(objects) };
  const { bundles } = new Stix2Splitter().splitBundleWithExpectations(JSON.stringify(bundle));
  return new Map((bundles as string[]).map((raw) => JSON.parse(raw).objects[0]).map((object) => [object.id, object]));
};

describe('SSTIX received references of a note', () => {
  it('should copy created_by_ref and object_refs of an E01 note', () => {
    const note = noteOf('assessment-a-v1');
    const expected = { created_by_ref: note.created_by_ref, object_refs: [...note.object_refs] };
    captureSstixReceived(note);
    expect(note[SSTIX_RECEIVED_KEY]).toEqual(expected);
    // A copy: pruning the note afterwards does not change it
    note.object_refs.length = 1;
    note.created_by_ref = null;
    expect(note[SSTIX_RECEIVED_KEY]).toEqual(expected);
  });

  it('should keep the first captured value', () => {
    const note = noteOf('assessment-a-v1');
    const all = [...note.object_refs];
    captureSstixReceived(note);
    note.object_refs = all.slice(0, 1);
    captureSstixReceived(note);
    expect(note[SSTIX_RECEIVED_KEY].object_refs).toEqual(all);
  });

  it('should leave created_by_ref out when the note has none', () => {
    const note = noteOf('record-no-creator');
    captureSstixReceived(note);
    expect(Object.keys(note[SSTIX_RECEIVED_KEY])).toEqual(['object_refs']);
  });

  it('should leave a note without E01 and any other type untouched', () => {
    const plain = noteOf('plain-a');
    captureSstixReceived(plain);
    expect(SSTIX_RECEIVED_KEY in plain).toBe(false);
    const report = { ...noteOf('record-a'), type: 'report' };
    captureSstixReceived(report);
    expect(SSTIX_RECEIVED_KEY in report).toBe(false);
  });

  it('should use a name that is neither a custom property nor a reference', () => {
    expect(SSTIX_RECEIVED_KEY.startsWith('x_')).toBe(false);
    expect(SSTIX_RECEIVED_KEY.endsWith('_ref') || SSTIX_RECEIVED_KEY.endsWith('_refs')).toBe(false);
  });
});

describe('SSTIX received references through the platform bundle splitter', () => {
  it('should keep the references of every packaged E01 note as received, while the splitter prunes them', () => {
    let notes = 0;
    let pruned = 0;
    let observationRefs = 0;
    SSTIX_FIXTURE_NAMES.forEach((name) => {
      const objects = loadSstixFixture(name);
      const result = split(objects);
      objects.forEach((object) => {
        const out = result.get(object.id);
        if (!object.extensions?.[STIX_EXT_SSTIX_E01]) {
          expect(out === undefined || !(SSTIX_RECEIVED_KEY in out), `${name} ${object.id}`).toBe(true);
          return;
        }
        notes += 1;
        expect(out, `${name} ${object.id}`).toBeDefined();
        expect(out?.[SSTIX_RECEIVED_KEY], `${name} ${object.id}`).toEqual({ created_by_ref: object.created_by_ref, object_refs: object.object_refs });
        expect(out?.extensions[STIX_EXT_SSTIX_E01], `${name} ${object.id}`).toEqual(object.extensions[STIX_EXT_SSTIX_E01]);
        observationRefs += object.object_refs.filter((ref: string) => ref.startsWith(`${STIX_TYPE_SSTIX_OBSERVATION}--`)).length;
        if (out?.object_refs.length !== object.object_refs.length) {
          pruned += 1;
        }
        // An observation is a type the splitter knows, and nothing in its body is followed,
        // so it never depends on the note: every reference to one stays in the native list
        const isObservationRef = (ref: string) => ref.startsWith(`${STIX_TYPE_SSTIX_OBSERVATION}--`);
        expect(new Set(out?.object_refs.filter(isObservationRef)), `${name} ${object.id}`).toEqual(new Set(object.object_refs.filter(isObservationRef)));
      });
    });
    expect(notes).toEqual(260);
    expect(observationRefs).toEqual(78);
    expect(pruned).toBeGreaterThan(0);
  });

  it('should leave a bundle without E01 notes exactly as before', () => {
    const objects = loadSstixFixture('rrc-storm').filter((object) => !object.extensions?.[STIX_EXT_SSTIX_E01]);
    split(objects).forEach((object) => {
      expect(SSTIX_RECEIVED_KEY in object, object.id).toBe(false);
    });
  });
});

describe('SSTIX observation through the platform bundle splitter', () => {
  it('should leave the body of every packaged observation as received', () => {
    let observations = 0;
    SSTIX_FIXTURE_NAMES.forEach((name) => {
      const objects = loadSstixFixture(name);
      const result = split(objects);
      objects.filter((object) => object.type === STIX_TYPE_SSTIX_OBSERVATION).forEach((object) => {
        observations += 1;
        const { nb_deps: _deps, ...out } = result.get(object.id) as Record<string, any>;
        expect(out, `${name} ${object.id}`).toEqual(object);
        expect(out.evidence_ref, `${name} ${object.id}`).toEqual(object.evidence_ref);
      });
    });
    expect(observations).toEqual(60);
  });

  it('should keep references in the body that name a missing or an unknown object', () => {
    const [observation] = loadSstixFixture('rrc-storm').filter((object) => object.type === STIX_TYPE_SSTIX_OBSERVATION);
    const alone = { ...structuredClone(observation), other_refs: ['x-unknown--1', observation.id], some_ref: observation.id };
    const { nb_deps: deps, ...out } = split([alone]).get(observation.id) as Record<string, any>;
    expect(out).toEqual(alone);
    expect(deps).toEqual(1);
  });

  it('should still handle the markings of an observation like on any object', () => {
    const [observation] = loadSstixFixture('rrc-storm').filter((object) => object.type === STIX_TYPE_SSTIX_OBSERVATION);
    const marking = { type: 'marking-definition', id: 'marking-definition--613f2e26-407d-48c7-9eca-b8e91df99dc9', name: 'TLP:CLEAR' } as StixLikeObject;
    const marked = { ...structuredClone(observation), object_marking_refs: [marking.id, 'x-unknown--1'] };
    const result = split([marked, marking]);
    expect(result.get(observation.id)?.object_marking_refs).toEqual([marking.id]);
    expect(result.get(observation.id)?.nb_deps).toBeGreaterThan(result.get(marking.id)?.nb_deps);
  });
});
