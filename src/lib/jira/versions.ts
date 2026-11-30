/**
 * JQL version variants for an OCPBUGS `affectedVersion in (…)` clause.
 *
 * A branch resolves to one of two JIRA version shapes: `X.Y.0` for a trunk
 * branch and `X.Y.z` for a maintenance branch. The dedup search has to look
 * for the bare `X.Y` as well, because bugs are filed against all three forms.
 */

/** Placeholder emitted when the dev version could not be resolved. */
export const UNRESOLVED_VERSION = "⚠️ SET MANUALLY";

export interface JiraVersionVariants {
  /** The version as resolved, e.g. "5.1.0" or "5.0.z" */
  version: string;
  /** The bare X.Y form, e.g. "5.1" */
  short: string;
  /** The z-stream form, e.g. "5.0.z" */
  z: string;
}

/**
 * Derive the three JQL version forms from a resolved JIRA version.
 *
 * The patch segment is stripped for both shapes. Matching only `\.\d+$` would
 * leave a z-stream untouched — "5.0.z" would keep its suffix and then gain a
 * second one, producing the nonexistent version "5.0.z.z" and dropping the
 * bare "5.0" the search needs.
 */
export function jiraVersionVariants(
  version: string | null,
  placeholder: string = UNRESOLVED_VERSION,
): JiraVersionVariants {
  if (version === null || version === "") {
    return { version: placeholder, short: placeholder, z: placeholder };
  }
  const short = version.endsWith(".z")
    ? version.slice(0, -2)
    : version.replace(/\.\d+$/, "");
  return { version, short, z: `${short}.z` };
}
