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
import { ENTITY_TYPE_SSTIX_OBSERVATION } from './sstix-names';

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
// The platform checks the types of the two ends. It does not check the other conditions
// the model puts on these relationships (evidence, deployment roles, that a note at an end
// of sstix-same-alarm-episode reports an alarm): those stay with the SSTIX validator.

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

// Called by the platform before it creates a core relationship (addStixCoreRelationship).
// With the flag on it does nothing. With the flag off it refuses what the stock platform
// refuses: an SSTIX relationship type, and the pair this fork adds to "targets".
export const assertSstixRelationshipCreation = async (context: AuthContext, user: AuthUser, input: RelationshipCreationInput) => {
  if (isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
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
