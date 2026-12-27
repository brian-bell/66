export type OwnerProfile = { profile: string };

export const maxOwnerProfileLength = 4_000;
export const ownerProfileLengthError = `Keep your profile to ${maxOwnerProfileLength.toLocaleString("en-US")} characters or fewer.`;

export function ownerProfileLength(profile: string) {
  return [...profile].length;
}
