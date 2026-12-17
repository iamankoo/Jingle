/**
 * The public profile projection (task 4.2; AD-04; OD-22 decided: USERNAME ONLY).
 *
 * This is an ALLOW-LIST: the output is built field by field from the input, never copied or
 * spread. A column added to the profile later is invisible to other users until this function
 * names it AND the owner's OD-22 decision allows it. Email, visibility mode, notification
 * opt-ins, enhancement and matchmaking preferences, keywords and every id are never part of it.
 */
export interface PublicProfile {
  readonly username: string;
}

export function toPublicProfile(source: { readonly username: string }): PublicProfile {
  return { username: source.username };
}
