import { eq, ilike, or, sql } from "drizzle-orm";
import { residentsTable } from "@workspace/db";

/** Shared resident-list predicate for the Residents and Pending Registrations searches. */
export function residentSearchCondition(search: string | undefined) {
  const trimmedSearch = search?.trim();
  if (!trimmedSearch) return undefined;

  const like = `%${trimmedSearch}%`;
  const searchedId = /^\d+$/.test(trimmedSearch) ? Number(trimmedSearch) : NaN;
  return or(
    ...(Number.isSafeInteger(searchedId) && searchedId > 0 ? [eq(residentsTable.id, searchedId)] : []),
    ilike(residentsTable.firstName, like),
    ilike(residentsTable.lastName, like),
    ilike(residentsTable.email, like),
    ilike(residentsTable.secEmail, like),
    ilike(residentsTable.phone, like),
    ilike(residentsTable.unitNumber, like),
    ilike(residentsTable.address, like),
    ilike(residentsTable.secAddress, like),
    sql`(${residentsTable.firstName} || ' ' || ${residentsTable.lastName}) ilike ${like}`,
    sql`exists (
      select 1 from vehicles
      where vehicles.resident_id = ${residentsTable.id}
        and (
          vehicles.license_plate ilike ${like}
          or vehicles.rfid_tag ilike ${like}
          or vehicles.toll_tag_number ilike ${like}
        )
    )`,
    sql`exists (
      select 1 from credentials
      where credentials.resident_id = ${residentsTable.id}
        and credentials.pin_value ilike ${like}
    )`,
  );
}