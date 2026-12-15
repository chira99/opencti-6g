import nconf, { isFeatureEnabled, logApp, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { INPUT_OBJECTS } from '../../schema/general';
import type { StoreObject } from '../../types/store';
import type { AuthContext, AuthUser } from '../../types/user';
import { getDraftContext } from '../../utils/draftContext';
import { rememberSstixOpenEntries } from './sstix-links';
import { attachSstixExportData } from './sstix-loader';
import { hasValue, SSTIX_E01_ATTRIBUTE, SSTIX_E02_ATTRIBUTE, SSTIX_E03_ATTRIBUTE } from './sstix-names';
import { getSstixExportData, setSstixExportData } from './sstix-references';

// One form on the wire.
//
// The STIX converter writes SSTIX content in its exported form only for an instance the
// loader has prepared (sstix-loader.ts): references as the current ID of their target, and
// the links of a Note split into the producer's list and the links added on the platform.
// An event is built at write time from an instance held in memory, which the loader has
// not seen. Its SSTIX content would then have another form than the same object has in an
// export, a TAXII page or an event that is read again later, and a receiver would store
// that other form.
//
// So the object of an event gets the loader's reference map before the event is built, the
// same map every export uses. This applies only with SSTIX switched on and only to an
// object that carries SSTIX content; every other event is built exactly as before, with no
// query.
//
// The map is resolved with the rights of the user who wrote. An event that is read again
// later is built with the rights of its reader, so the two can differ for a reader who sees
// more than the writer did.

const PAYLOAD_ATTRIBUTES = [SSTIX_E01_ATTRIBUTE, SSTIX_E02_ATTRIBUTE, SSTIX_E03_ATTRIBUTE];

// Two ways to give the object of an event the form of an export.
// With the map: the instance in memory is kept and gets the loader's reference map only, one
// lookup and no load. The rest of the object is what the write held in memory, as in every
// other event of the platform. For a label or a link that is added or removed the write
// holds the object with the updated_at it had before, so such an event would carry that
// time, and a platform that follows drops an update that looks older than its own last
// change of the field.
// Read back: the object is read after the write, one load more for the event. The same
// references and the same split of a Note's links, and the stored updated_at.
// The default uses the map for a create event, where the object in memory is the stored one,
// and reads back for an update event, so that every update event carries the stored time.
// The setting names one way for both kinds of event: "attached" or "loaded".
const SSTIX_LIVE_EVENT_FORM_CONF = 'sstix:live_event_form';
const FORM_LOADED = 'loaded';
const FORM_ATTACHED = 'attached';
const readsBack = (update: boolean): boolean => {
  const form = nconf.get(SSTIX_LIVE_EVENT_FORM_CONF);
  if (form === FORM_LOADED) {
    return true;
  }
  return form === FORM_ATTACHED ? false : update;
};

const carriesSstixContent = (instance: StoreObject): boolean => {
  return PAYLOAD_ATTRIBUTES.some((attribute) => hasValue((instance as unknown as Record<string, unknown>)[attribute]));
};

const applies = (context: AuthContext, user: AuthUser, instance: StoreObject): boolean => {
  // Nothing leaves the platform from a draft
  return isFeatureEnabled(SSTIX_FEATURE_FLAG) && carriesSstixContent(instance) && !getDraftContext(context, user);
};

// A copy of the instance with the loader's reference map. The caller's object is not touched.
const withReferenceMap = async <T extends StoreObject>(context: AuthContext, user: AuthUser, instance: T): Promise<T> => {
  if (getSstixExportData(instance)) {
    return instance;
  }
  const copy = { ...instance };
  await attachSstixExportData(context, user, [copy]);
  return copy;
};

// The instance of the event: with the reference map, or read back after the write
const writtenForm = async <T extends StoreObject>(context: AuthContext, user: AuthUser, instance: T, update: boolean): Promise<T> => {
  if (readsBack(update)) {
    // Imported here: the write path imports the event functions, which import this file
    const { storeLoadByIdWithRefs } = await import('../../database/middleware');
    const loaded = await storeLoadByIdWithRefs<T>(context, user, instance.internal_id, { type: instance.entity_type });
    if (loaded) {
      return loaded;
    }
  }
  return withReferenceMap(context, user, instance);
};

// The form before a link was added to an object that the producer's list of a Note names
// (sstix-links.ts links a Note to an object that is stored after it). An export resolves
// the producer's list against what is stored, so with the object stored the forms before
// and after both list it: the event would have no difference, and the builder refuses that.
// Before the link the Note did not list the object, so the form before leaves it out of the
// producer's part of the list, on a copy. The references inside the payload stay as they
// are. A link to an object the list does not name changes nothing here.
const beforeAddedLinks = <T extends StoreObject>(before: T, previous: StoreObject, instance: StoreObject): T => {
  const data = getSstixExportData(before);
  const linksOf = (object: StoreObject): Record<string, any>[] => ((object as unknown as Record<string, any>)[INPUT_OBJECTS] ?? []);
  if (!data || !hasValue((instance as unknown as Record<string, unknown>)[SSTIX_E01_ATTRIBUTE])) {
    return before;
  }
  const linkedBefore = new Set<string>(linksOf(previous).map((target) => target?.internal_id));
  const added = linksOf(instance).filter((target) => !linkedBefore.has(target?.internal_id)).map((target) => target?.standard_id);
  const listed = new Set<string>(Object.values(data.refs));
  const notListed = added.filter((standardId) => listed.has(standardId));
  if (notListed.length === 0) {
    return before;
  }
  const copy = { ...before };
  setSstixExportData(copy, { ...data, notListed });
  return copy;
};

const fallback = (message: string, instance: StoreObject, cause: unknown): void => {
  logApp.warn(message, { id: instance.internal_id, type: instance.entity_type, cause });
};

// The event of a created object. "build" is the platform's own builder.
export const buildSstixCreateEvent = async <E>(
  context: AuthContext,
  user: AuthUser,
  instance: StoreObject,
  build: (instance: StoreObject) => E,
): Promise<E> => {
  if (!applies(context, user, instance)) {
    return build(instance);
  }
  let written: StoreObject;
  try {
    written = await writtenForm(context, user, instance, false);
  } catch (err) {
    // The write has happened: the event is sent in the form it had before, not lost
    fallback('[SSTIX] The created object could not be prepared for its event; the event carries the form held in memory', instance, err);
    return build(instance);
  }
  // The map says which entries of a Note have no target yet, or a target it is not linked to (sstix-links.ts)
  rememberSstixOpenEntries(instance, written);
  return build(written);
};

// The event of a changed object, or of an object that gained or lost a link. The form
// before the change gets the reference map as well, so the patch of the event compares two
// objects of one form.
export const buildSstixUpdateEvent = async <E>(
  context: AuthContext,
  user: AuthUser,
  previous: StoreObject,
  instance: StoreObject,
  build: (previous: StoreObject, instance: StoreObject) => E,
): Promise<E> => {
  if (!applies(context, user, instance)) {
    return build(previous, instance);
  }
  let before: StoreObject;
  let after: StoreObject;
  try {
    [before, after] = await Promise.all([withReferenceMap(context, user, previous), writtenForm(context, user, instance, true)]);
    before = beforeAddedLinks(before, previous, instance);
  } catch (err) {
    fallback('[SSTIX] The changed object could not be prepared for its event; the event carries the form held in memory', instance, err);
    return build(previous, instance);
  }
  rememberSstixOpenEntries(instance, after);
  try {
    return build(before, after);
  } catch (err) {
    // The builder refuses an event without a difference. The write has happened, so the
    // event is built as it was before this file existed rather than failing the write.
    fallback('[SSTIX] The event of a changed object could not be built from its prepared form; the event carries the form held in memory', instance, err);
    return build(previous, instance);
  }
};
