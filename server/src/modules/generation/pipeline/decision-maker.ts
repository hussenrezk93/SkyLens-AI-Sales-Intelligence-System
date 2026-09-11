/**
 * Who counts as a decision maker (FR-CB-02, BRD 7.6 Contactability).
 *
 * The Company Brain asks a tenant to list the roles that decide a purchase —
 * "Marketing Manager", "CMO", "صاحب المطعم" — and until this existed, nothing
 * read that list. Whether a contact was a decision maker came entirely from
 * whatever the connector happened to assert, and a connector that says nothing
 * left every lead scoring zero on half of Contactability, permanently, no
 * matter how carefully the tenant had filled the field in.
 *
 * So: the connector's own judgement wins when it makes one, because it may have
 * seen a source this code never will. When it stays silent, the contact's title
 * is matched against the roles the tenant named.
 *
 * A contact with no title stays false. BR-05 cuts both ways — a lead is not
 * penalised for what a source failed to report, and it is not promoted on it
 * either. Contactability rewards a *found* decision maker, and someone whose
 * title nobody recorded has not been found.
 */

const normalise = (value: unknown): string => String(value ?? '').trim().toLowerCase();

export function isDecisionMaker(
  contact: { role?: string | null | undefined; isDecisionMaker?: boolean | undefined },
  buyerRoles: string[],
): boolean {
  // The source made a call; it saw more than we can.
  if (typeof contact.isDecisionMaker === 'boolean') return contact.isDecisionMaker;

  const role = normalise(contact.role);
  if (role.length === 0) return false;

  return buyerRoles.some(buyerRole => {
    const term = normalise(buyerRole);
    if (term.length === 0) return false;

    // Substring both ways: a tenant writing "Marketing Manager" should match a
    // contact titled "Head of Marketing Manager, MENA", and one writing "CMO"
    // should match "CMO". Matching the other direction too lets a tenant list a
    // broad "Manager" and catch "Marketing Manager".
    return role.includes(term) || term.includes(role);
  });
}
