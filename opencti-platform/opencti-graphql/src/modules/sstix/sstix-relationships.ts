import { isFeatureEnabled, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { FunctionalError, UnsupportedError } from '../../config/errors';
import { internalLoadById } from '../../database/middleware-loader';
import { REL_EXTENDED, REL_NEW, type RelationDefinition, stixCoreRelationshipsMapping } from '../../database/stix';
import { ABSTRACT_STIX_CORE_RELATIONSHIP } from '../../schema/general';
import { schemaAttributesDefinition } from '../../schema/schema-attributes';
import { schemaTypesDefinition } from '../../schema/schema-types';
import { RELATION_TARGETS, STIX_CORE_RELATIONSHIPS } from '../../schema/stixCoreRelationship';
import { ENTITY_TYPE_ATTACK_PATTERN, ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_INFRASTRUCTURE } from '../../schema/stixDomainObject';
import type { AuthContext, AuthUser } from '../../types/user';
import { stixCoreRelationshipsAttributes } from '../attributes/stixCoreRelationship-registrationAttributes';
import { ENTITY_TYPE_SSTIX_OBSERVATION, SSTIX_ALARM_EPISODE_END_NOT_ALLOWED, SSTIX_E01_ATTRIBUTE, SSTIX_E03_ATTRIBUTE } from './sstix-names';
import { sstixRefusal } from './sstix-work';

// The relationship types of SSTIX, and the one pair of object types this fork adds to a
// relationship type of STIX.
//
// Names and pairs are registered whatever the SSTIX flag says. The platform cannot export
// a stored relationship whose pair of types it does not know, and a live stream that meets
// one stops with an error, so an instance that stored such relationships with the flag on
// must still know them with the flag off. The flag gates creation
// (assertSstixRelationshipCreation). A consequence: with the flag off the index mapping
// has one field per SSTIX relationship type (rel_sstix-*), and no other SSTIX field.
//
// The platform checks the types of the two ends, and one more condition of the model
// (rule V25, a recorded exception to "validation stays with the validator"): each end of
// sstix-same-alarm-episode must be an alarm occurrence, see assertAlarmEpisodeEnds.
// It does not check the other conditions the model puts on these relationships (evidence,
// deployment roles, the "inferred" clause of V25): those stay with the SSTIX validator.

export const RELATION_SSTIX_REALIZES = 'sstix-realizes';
export const RELATION_SSTIX_DEPLOYED_ON = 'sstix-deployed-on';
export const RELATION_SSTIX_DEPENDS_ON = 'sstix-depends-on';
export const RELATION_SSTIX_SAME_ALARM_EPISODE = 'sstix-same-alarm-episode';

export const SSTIX_RELATIONSHIP_TYPES = [
  RELATION_SSTIX_REALIZES,
  RELATION_SSTIX_DEPLOYED_ON,
  RELATION_SSTIX_DEPENDS_ON,
  RELATION_SSTIX_SAME_ALARM_EPISODE,
];

export type SstixRelationshipPair = { from: string; to: string; name: string; type: RelationDefinition['type'] };

// An alarm occurrence is an observation, or a note that reports one
const ALARM_OCCURRENCE_TYPES = [ENTITY_TYPE_SSTIX_OBSERVATION, ENTITY_TYPE_CONTAINER_NOTE];

export const SSTIX_RELATIONSHIP_PAIRS: SstixRelationshipPair[] = [
  { from: ENTITY_TYPE_INFRASTRUCTURE, to: ENTITY_TYPE_INFRASTRUCTURE, name: RELATION_SSTIX_REALIZES, type: REL_NEW },
  { from: ENTITY_TYPE_INFRASTRUCTURE, to: ENTITY_TYPE_INFRASTRUCTURE, name: RELATION_SSTIX_DEPLOYED_ON, type: REL_NEW },
  { from: ENTITY_TYPE_INFRASTRUCTURE, to: ENTITY_TYPE_INFRASTRUCTURE, name: RELATION_SSTIX_DEPENDS_ON, type: REL_NEW },
  ...ALARM_OCCURRENCE_TYPES.flatMap((from) => ALARM_OCCURRENCE_TYPES.map((to) => {
    return { from, to, name: RELATION_SSTIX_SAME_ALARM_EPISODE, type: REL_NEW };
  })),
];

// STIX 2.1 lists identity, location and vulnerability as what an attack pattern targets.
// The model needs "this technique targets this network function". The pair is marked as
// an extension of STIX, so an exported relationship says it is not a built-in one.
export const SSTIX_EXTENDED_PAIRS: SstixRelationshipPair[] = [
  { from: ENTITY_TYPE_ATTACK_PATTERN, to: ENTITY_TYPE_INFRASTRUCTURE, name: RELATION_TARGETS, type: REL_EXTENDED },
];

// Called once, from sstix.ts. A new relationship type needs four things: its name in the
// list the index mapping and the filters read, its name among the core relationship
// types, the attributes of a core relationship, and its pairs of end types.
export const registerSstixRelationships = () => {
  SSTIX_RELATIONSHIP_TYPES.forEach((name) => {
    if (!STIX_CORE_RELATIONSHIPS.includes(name)) {
      STIX_CORE_RELATIONSHIPS.push(name);
    }
    schemaTypesDefinition.add(ABSTRACT_STIX_CORE_RELATIONSHIP, name);
    schemaAttributesDefinition.registerAttributes(name, stixCoreRelationshipsAttributes);
  });
  [...SSTIX_RELATIONSHIP_PAIRS, ...SSTIX_EXTENDED_PAIRS].forEach(({ from, to, name, type }) => {
    const key: `${string}_${string}` = `${from}_${to}`;
    const definitions = stixCoreRelationshipsMapping[key] ?? [];
    if (!definitions.some((definition) => definition.name === name)) {
      stixCoreRelationshipsMapping[key] = [...definitions, { name, type }];
    }
  });
};

type RelationshipCreationInput = { relationship_type: string; fromId?: string | null; toId?: string | null };

const ALARM_EVENT = 'alarm-event';
const REPORTED_OCCURRENCE = 'reported-occurrence';

const storedJson = (stored: unknown): Record<string, any> => {
  return typeof stored === 'string' && stored.length > 0 ? JSON.parse(stored) : {};
};

// The model's test (rule V25, the validator's "alarm"): an observation whose occurrence is
// an alarm event, or a note whose assessment reports an occurrence that is an alarm event
export const isAlarmOccurrence = (end: Record<string, any> | undefined | null): boolean => {
  if (end?.entity_type === ENTITY_TYPE_SSTIX_OBSERVATION) {
    return storedJson(end[SSTIX_E03_ATTRIBUTE]).occurrence?.event_kind === ALARM_EVENT;
  }
  if (end?.entity_type === ENTITY_TYPE_CONTAINER_NOTE) {
    const assertion = storedJson(end[SSTIX_E01_ATTRIBUTE]).assertion;
    return assertion?.assertion_kind === REPORTED_OCCURRENCE && assertion?.body?.event_kind === ALARM_EVENT;
  }
  return false;
};

// Each end of a new sstix-same-alarm-episode must be an alarm occurrence, by what is
// stored for it when the relationship is created. An end that cannot be loaded, and an end
// of a type this relationship type does not join, are left to the platform, which refuses
// the relationship with its own error.
// Not checked: the "inferred" clause of V25 (an inferred grouping must stay an assessment),
// an end that is edited or replaced later, a relationship made by the rule engine or
// restored from the trash, and one written while the flag was off.
const assertAlarmEpisodeEnds = async (context: AuthContext, user: AuthUser, input: RelationshipCreationInput) => {
  const ends = await Promise.all([
    internalLoadById(context, user, input.fromId ?? undefined),
    internalLoadById(context, user, input.toId ?? undefined),
  ]) as Array<Record<string, any> | undefined>;
  const loaded = ends.filter((end) => end !== undefined && end !== null) as Array<Record<string, any>>;
  if (loaded.some((end) => end.entity_type !== ENTITY_TYPE_SSTIX_OBSERVATION && end.entity_type !== ENTITY_TYPE_CONTAINER_NOTE)) {
    return;
  }
  const refused = loaded.filter((end) => !isAlarmOccurrence(end));
  if (refused.length > 0) {
    const named = refused.map((end) => `${end.standard_id} (${end.entity_type})`);
    const message = `${SSTIX_ALARM_EPISODE_END_NOT_ALLOWED}: ${RELATION_SSTIX_SAME_ALARM_EPISODE} links two alarm occurrences, and `
      + `${named.join(' and ')} ${refused.length === 1 ? 'is' : 'are'} not one: an end must be an observation whose occurrence is an `
      + `${ALARM_EVENT}, or a note whose assessment reports one. The relationship was not created.`;
    throw sstixRefusal(SSTIX_ALARM_EPISODE_END_NOT_ALLOWED, (input as { stix_id?: string }).stix_id ?? refused[0].standard_id, message, { http_status: 400, genre: 'BUSINESS', ends: refused.map((end) => end.standard_id) });
  }
};

// Called by the platform before it creates a core relationship (addStixCoreRelationship).
// With the flag on it checks the ends of sstix-same-alarm-episode and nothing else. With
// the flag off it refuses what the stock platform refuses: an SSTIX relationship type, and
// the pair this fork adds to "targets".
export const assertSstixRelationshipCreation = async (context: AuthContext, user: AuthUser, input: RelationshipCreationInput) => {
  if (isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    if (input.relationship_type === RELATION_SSTIX_SAME_ALARM_EPISODE) {
      await assertAlarmEpisodeEnds(context, user, input);
    }
    return;
  }
  const relationshipType = input.relationship_type;
  if (SSTIX_RELATIONSHIP_TYPES.includes(relationshipType)) {
    throw UnsupportedError('Feature is disabled', { flag: SSTIX_FEATURE_FLAG, relationship_type: relationshipType });
  }
  const extendedPairs = SSTIX_EXTENDED_PAIRS.filter((pair) => pair.name === relationshipType);
  if (extendedPairs.length === 0) {
    return;
  }
  // Only the types of the two ends say whether this is the added pair
  const [from, to] = await Promise.all([
    internalLoadById(context, user, input.fromId ?? undefined),
    internalLoadById(context, user, input.toId ?? undefined),
  ]);
  if (from && to && extendedPairs.some((pair) => pair.from === from.entity_type && pair.to === to.entity_type)) {
    // The message the platform gives for any pair it does not allow
    throw FunctionalError(`The relationship type ${relationshipType} is not allowed between ${from.entity_type} and ${to.entity_type}`);
  }
};
