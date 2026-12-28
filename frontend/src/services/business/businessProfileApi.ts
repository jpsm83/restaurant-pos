import { useMutation, useQuery } from "@tanstack/react-query";
import {
  BUSINESS_CONTACT_VERIFICATION_OUTCOMES,
  type BusinessContactVerificationOutcome,
} from "restaurant-pos-packages/interfaces/IBusiness";
import { http } from "../http";
import { IDEMPOTENCY_KEY_HEADER, runKeyedAttempt } from "../idempotencyKey";
import { multipartFormDataConfig } from "../multipartRequest";
import { queryKeys } from "../queryKeys";
import {
  ServiceRequestError,
  toServiceRequestError,
  type ServiceFailure,
} from "../serviceErrors";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";
import type {
  BusinessProfileDto,
  ManagementContactOption,
  UpdateBusinessProfileResponseBody,
  UpdateBusinessProfileSuccess,
} from "./businessService";

const inFlightProfileUpdates = new Map<
  string,
  Promise<UpdateBusinessProfileSuccess>
>();
const DIAGNOSTICS_SCOPE = "services.businessProfile";

export class BusinessServiceError extends ServiceRequestError {
  constructor(failure: ServiceFailure, options?: { cause?: unknown }) {
    super(failure, options);
    this.name = "BusinessServiceError";
  }
}

function toBusinessServiceError(
  error: unknown,
  operation: "businessFetch" | "businessUpdate" | "businessContactVerification",
): BusinessServiceError {
  const mapped = toServiceRequestError(error, operation);
  return new BusinessServiceError(mapped, { cause: error });
}

const fileIdentities = new WeakMap<File, number>();
let nextFileIdentity = 0;

function fileIdentity(file: File): number {
  const existing = fileIdentities.get(file);
  if (existing !== undefined) return existing;
  nextFileIdentity += 1;
  fileIdentities.set(file, nextFileIdentity);
  return nextFileIdentity;
}

function formDataSignature(formData: FormData): string {
  const entries = Array.from(formData.entries(), ([name, value]) =>
    typeof value === "string"
      ? [name, "string", value]
      : [
          name,
          "file",
          fileIdentity(value),
          value.name,
          value.size,
          value.type,
          value.lastModified,
        ],
  );
  entries.sort((left, right) => {
    const leftName = String(left[0]);
    const rightName = String(right[0]);
    if (leftName < rightName) return -1;
    if (leftName > rightName) return 1;
    return 0;
  });
  return JSON.stringify(entries);
}

function nowMs(): number {
  return Date.now();
}

function logProfileDiagnostics(event: {
  action: "fetch" | "save";
  stage: "success" | "error" | "coalesced";
  businessId: string;
  durationMs?: number;
  status?: number;
  message?: string;
}) {
  const payload = {
    scope: DIAGNOSTICS_SCOPE,
    ...event,
  };
  if (event.stage === "error") {
    console.warn(payload);
    return;
  }
  console.info(payload);
}

export async function fetchManagementContactOptions(
  businessId: string,
  signal?: AbortSignal,
): Promise<ManagementContactOption[]> {
  try {
    const { data } = await http.get<ManagementContactOption[]>(
      `/api/v1/employees/business/${businessId}/management-contacts`,
      { signal },
    );
    return Array.isArray(data) ? data : [];
  } catch (e) {
    throw toBusinessServiceError(e, "businessFetch");
  }
}

export async function getBusinessById(
  businessId: string,
  signal?: AbortSignal,
): Promise<BusinessProfileDto> {
  const startedAtMs = nowMs();
  try {
    const { data } = await http.get<BusinessProfileDto>(
      `/api/v1/business/${businessId}/profile`,
      { signal },
    );
    logProfileDiagnostics({
      action: "fetch",
      stage: "success",
      businessId,
      durationMs: nowMs() - startedAtMs,
    });
    return data;
  } catch (e) {
    const mapped = toBusinessServiceError(e, "businessFetch");
    logProfileDiagnostics({
      action: "fetch",
      stage: "error",
      businessId,
      durationMs: nowMs() - startedAtMs,
      status: mapped.status,
      message: mapped.message,
    });
    throw mapped;
  }
}

/**
 * POST `/api/v1/business/:businessId/request-email-verification`.
 * The venue contact address is verified through the account-email rail; the
 * caller maps the machine outcome to localised copy.
 */
export type BusinessContactVerificationSuccess = {
  outcome: BusinessContactVerificationOutcome;
};

function isBusinessContactVerificationOutcome(
  value: unknown,
): value is BusinessContactVerificationOutcome {
  return (
    typeof value === "string" &&
    (BUSINESS_CONTACT_VERIFICATION_OUTCOMES as readonly string[]).includes(
      value,
    )
  );
}

export async function requestBusinessContactVerification(
  businessId: string,
): Promise<BusinessContactVerificationSuccess> {
  let data: { outcome?: unknown };
  try {
    data = await runKeyedAttempt(
      `businessContactVerification:${businessId}`,
      "businessContactVerification",
      async (headers) => {
        const response = await http.post<{ outcome?: unknown }>(
          `/api/v1/business/${businessId}/request-email-verification`,
          {},
          { headers },
        );
        return response.data;
      },
    );
  } catch (e) {
    throw toBusinessServiceError(e, "businessContactVerification");
  }

  if (!isBusinessContactVerificationOutcome(data.outcome)) {
    throw new BusinessServiceError({
      code: "businessContactVerification.internal",
    });
  }

  return { outcome: data.outcome };
}

/**
 * Multipart `PATCH /api/v1/business/:businessId`.
 * The business is venue data, not a session actor; the response carries no new session.
 */
export function updateBusinessProfile(
  businessId: string,
  formData: FormData,
): Promise<UpdateBusinessProfileSuccess> {
  const signature = `businessUpdate:${businessId}:${formDataSignature(formData)}`;
  const existing = inFlightProfileUpdates.get(signature);
  if (existing) {
    logProfileDiagnostics({
      action: "save",
      stage: "coalesced",
      businessId,
    });
    return existing;
  }
  const startedAtMs = nowMs();

  const requestPromise = (async () => {
    try {
      const data = await runKeyedAttempt(
        signature,
        "businessUpdate",
        async (headers) => {
          const response = await http.patch<UpdateBusinessProfileResponseBody>(
            `/api/v1/business/${businessId}`,
            formData,
            {
              ...multipartFormDataConfig,
              headers: {
                ...headers,
                "X-Correlation-Id": headers[IDEMPOTENCY_KEY_HEADER] ?? "",
              },
            },
          );
          return response.data;
        },
      );

      const result: UpdateBusinessProfileSuccess = {
        message: data.message,
      };
      logProfileDiagnostics({
        action: "save",
        stage: "success",
        businessId,
        durationMs: nowMs() - startedAtMs,
      });
      return result;
    } catch (e) {
      const mapped = toBusinessServiceError(e, "businessUpdate");
      logProfileDiagnostics({
        action: "save",
        stage: "error",
        businessId,
        durationMs: nowMs() - startedAtMs,
        status: mapped.status,
        message: mapped.message,
      });
      throw mapped;
    }
  })();

  inFlightProfileUpdates.set(signature, requestPromise);
  void requestPromise
    .catch(() => {
      // Callers handle the rejection; swallow it here so the cleanup chain
      // below does not surface a spurious unhandled rejection.
    })
    .finally(() => {
      if (inFlightProfileUpdates.get(signature) === requestPromise) {
        inFlightProfileUpdates.delete(signature);
      }
    });
  return requestPromise;
}

export function useBusinessProfileQuery(
  businessId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: businessId
      ? queryKeys.business.detail(businessId)
      : queryKeys.business.detailPending(),
    queryFn: ({ signal }) => getBusinessById(businessId!, signal),
    enabled: Boolean(businessId && enabled),
  });
}

export function useUpdateBusinessProfileMutation() {
  return useMutation({
    mutationFn: ({
      businessId,
      formData,
    }: {
      businessId: string;
      formData: FormData;
    }) => updateBusinessProfile(businessId, formData),
  });
}

/** Requests one venue contact-verification email and refreshes the Owner portfolio. */
export function useRequestBusinessContactVerificationMutation() {
  return useMutation({
    mutationFn: (businessId: string) =>
      requestBusinessContactVerification(businessId),
    onSuccess: useInvalidateOnSuccess(queryKeys.portfolio.all()),
  });
}
