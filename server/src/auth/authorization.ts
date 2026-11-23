export type LdapProfile = {
  uid?: string;
  sAMAccountName?: string;
  cn?: string;
  displayName?: string;
  memberOf?: LdapAttributeValue;
  groups?: LdapAttributeValue;
  groupMembership?: LdapAttributeValue;
  groupMemberships?: LdapAttributeValue;
  isMemberOf?: LdapAttributeValue;
  authorizedByGroupSearch?: boolean;
  adminByGroupSearch?: boolean;
  [attribute: string]: unknown;
};

type LdapAttributeValue =
  string | string[] | { value?: string | string[] } | Array<{ value?: string | string[] }>;

function groupName(value: string): string {
  const match = value.match(/(?:^|,)\s*cn=([^,]+)/i);
  return (match?.[1] ?? value).trim().toLowerCase();
}

export function isAuthorizedUser(profile: LdapProfile, requiredGroup: string): boolean {
  const membershipValues = [
    profile.memberOf,
    profile.groups,
    profile.groupMembership,
    profile.groupMemberships,
    profile.isMemberOf,
    profile.memberof,
    profile.groupmembership,
  ];
  const memberships = membershipValues.flatMap((value) => toStrings(value));
  const expected = groupName(requiredGroup);
  return memberships.some((membership) => groupName(membership) === expected);
}

function toStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap((item) => toStrings(item));
  if (value && typeof value === "object" && "value" in value) {
    return toStrings(value.value);
  }
  return [];
}
