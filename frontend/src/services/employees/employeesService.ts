/**
 * Venue membership and access service.
 *
 * ## Flow
 * - `fetchBusinessAccessSnapshot` — `GET /api/v1/business/:businessId/access`
 *   resolves the signed-in User's effective layer at the venue.
 * - `fetchVenueMemberships` — `GET /api/v1/employees/business/:businessId`
 *   returns the manager-visible membership list with linked User identity.
 * - `fetchEmployeeMembership` — `GET /api/v1/employees/:employeeId` returns
 *   the manager record or the caller's non-sensitive self-view. The People page
 *   does not need it because the manager list already carries the full record;
 *   it is the read the employee surface (row 1.6/7) consumes.
 * - `hireEmployee` — `POST /api/v1/employees` links an existing User by sign-in
 *   email; the hire is deliberately limited to roles, status, and join date and
 *   replays one `Idempotency-Key` per intentional attempt.
 *
 * Hooks expose stable `queryKeys` entries for the access snapshot and the venue
 * list. A successful hire invalidates the venue list.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  BUSINESS_ACCESS_LAYERS,
  compareAccessLayers,
  type AccessCapabilityKey,
  type AccessLayer,
} from "restaurant-pos-packages/access";
import type { IEmployee } from "restaurant-pos-packages/interfaces/IEmployee";
import type { CreateEmployeeBody } from "restaurant-pos-packages/schemas/employee";
import { http } from "../http";
import {
  attemptPayloadSignature,
  runKeyedAttempt,
} from "../idempotencyKey";
import { multipartFormDataConfig } from "../multipartRequest";
import { queryKeys } from "../queryKeys";
import {
  toServiceRequestError,
  type ServiceFailure,
} from "../serviceErrors";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

export type BusinessAccessSource = "ownership" | "membership" | "none";

/** The signed-in User's effective access at one venue. */
export interface BusinessAccessSnapshot {
  businessId: string;
  effectiveLayer: AccessLayer;
  source: BusinessAccessSource;
  jobRoles: string[];
  capabilities: AccessCapabilityKey[];
  canEnterBusiness: boolean;
}

/**
 * One membership row as JSON returns it. Dates arrive as ISO strings; the
 * manager list adds the linked User's display name and email.
 */
export interface EmployeeMembershipRecord
  extends Omit<
    IEmployee,
    "_id" | "businessId" | "userId" | "joinDate" | "terminatedDate"
  > {
  _id: string;
  businessId: string;
  userId: string;
  joinDate: string;
  terminatedDate?: string;
  displayName?: string;
  email?: string;
}

export type VenueMembership = EmployeeMembershipRecord & {
  displayName: string;
  email: string;
};

/** The only fields the minimal hire collects, derived from the shared DTO. */
export type HireEmployeeInput = Pick<
  CreateEmployeeBody,
  "businessId" | "userEmail" | "allEmployeeRoles" | "employmentStatus"
> & {
  joinDate: string;
};

export type HireFailureReason =
  | "accountNotFound"
  | "alreadyMember"
  | "forbidden"
  | "validation"
  | "other";

function effectiveBusinessLayer(
  access: BusinessAccessSnapshot | null | undefined,
): AccessLayer | null {
  const layer = access?.effectiveLayer;
  if (!layer || !(BUSINESS_ACCESS_LAYERS as readonly string[]).includes(layer)) {
    return null;
  }
  return layer;
}

/** True when the access snapshot reaches the manager layer or above. */
export function canManageVenue(
  access: BusinessAccessSnapshot | null | undefined,
): boolean {
  const layer = effectiveBusinessLayer(access);
  if (!layer) return false;
  return compareAccessLayers(layer, "manager") >= 0;
}

/**
 * True when the caller may perform venue-administration acts: an effective
 * admin layer, or ownership of the venue (owner access is admin-equivalent).
 */
export function canAdministerVenue(
  access: BusinessAccessSnapshot | null | undefined,
): boolean {
  if (!access) return false;
  if (access.source === "ownership") return true;
  const layer = effectiveBusinessLayer(access);
  if (!layer) return false;
  return compareAccessLayers(layer, "admin") >= 0;
}

/** Classify the known hire outcomes for localized page copy. */
export function hireFailureReason(
  failure: Pick<ServiceFailure, "code" | "status" | "serverMessage">,
): HireFailureReason {
  if (failure.code === "employeesCreate.accountNotFound") return "accountNotFound";
  if (failure.code === "employeesCreate.conflict") return "alreadyMember";
  if (failure.code === "employeesCreate.forbidden") return "forbidden";
  if (failure.code === "employeesCreate.validation") return "validation";
  return "other";
}

export async function fetchBusinessAccessSnapshot(
  businessId: string,
  signal?: AbortSignal,
): Promise<BusinessAccessSnapshot> {
  try {
    const { data } = await http.get<BusinessAccessSnapshot>(
      `/api/v1/business/${businessId}/access`,
      { signal },
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "businessAccess");
  }
}

export async function fetchVenueMemberships(
  businessId: string,
  signal?: AbortSignal,
): Promise<VenueMembership[]> {
  try {
    const { data } = await http.get<VenueMembership[]>(
      `/api/v1/employees/business/${businessId}`,
      { signal },
    );
    return Array.isArray(data) ? data : [];
  } catch (error) {
    throw toServiceRequestError(error, "employeesFetch");
  }
}

export async function fetchEmployeeMembership(
  employeeId: string,
  signal?: AbortSignal,
): Promise<EmployeeMembershipRecord> {
  try {
    const { data } = await http.get<EmployeeMembershipRecord>(
      `/api/v1/employees/${employeeId}`,
      { signal },
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "employeesRead");
  }
}

export async function hireEmployee(
  input: HireEmployeeInput,
): Promise<{ message?: string }> {
  const signature = `hireEmployee:${attemptPayloadSignature({
    businessId: input.businessId,
    userEmail: input.userEmail,
    allEmployeeRoles: input.allEmployeeRoles,
    employmentStatus: input.employmentStatus,
    joinDate: input.joinDate,
  })}`;

  return runKeyedAttempt(signature, "employeesCreate", async (headers) => {
    const body = new FormData();
    body.append("businessId", input.businessId);
    body.append("userEmail", input.userEmail);
    body.append("allEmployeeRoles", JSON.stringify(input.allEmployeeRoles));
    body.append("employmentStatus", input.employmentStatus);
    body.append("joinDate", input.joinDate);

    const { data } = await http.post<{ message?: string }>(
      "/api/v1/employees",
      body,
      { ...multipartFormDataConfig, headers },
    );
    return data;
  });
}

export function useBusinessAccessSnapshotQuery(
  businessId: string | undefined,
  options: { enabled?: boolean } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(businessId);

  return useQuery({
    queryKey: businessId
      ? queryKeys.business.access(businessId)
      : queryKeys.business.accessPending(),
    queryFn: ({ signal }) =>
      fetchBusinessAccessSnapshot(businessId as string, signal),
    enabled,
  });
}

/** Access snapshot query resolved into manager/admin capability booleans. */
export function useVenueAccess(
  businessId: string | undefined,
  options: { enabled?: boolean } = {},
) {
  const accessQuery = useBusinessAccessSnapshotQuery(businessId, options);
  const access = accessQuery.data;
  return {
    accessQuery,
    access,
    canManage: canManageVenue(access),
    canAdminister: canAdministerVenue(access),
  };
}

export function useVenueMembershipsQuery(
  businessId: string | undefined,
  options: { enabled?: boolean } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(businessId);

  return useQuery({
    queryKey: businessId
      ? queryKeys.employees.byBusiness(businessId)
      : queryKeys.employees.byBusinessPending(),
    queryFn: ({ signal }) => fetchVenueMemberships(businessId as string, signal),
    enabled,
  });
}

export function useHireEmployeeMutation(businessId: string) {
  return useMutation({
    mutationFn: (input: Omit<HireEmployeeInput, "businessId">) =>
      hireEmployee({ ...input, businessId }),
    onSuccess: useInvalidateOnSuccess(queryKeys.employees.byBusiness(businessId)),
  });
}
