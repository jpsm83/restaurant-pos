/**
 * Business Routes — public discovery/profile reads, registration and profile
 * update.
 *
 * Public reads (discovery and a single venue profile) are in the v1 public
 * allowlist. Business deletion is not registered; closing or retaining a venue
 * is owned by a later build-order row.
 *
 * Registration takes a strict JSON body. The profile update takes a multipart
 * body buffered and validated by the shared multipart helper against strict zod
 * DTOs from `packages/schemas/business.ts`; JSON-encoded fields (`address`,
 * `businessOpeningHours`, `deliveryOpeningWindows`, `metrics`,
 * `reportingConfig`, `taxConfig`) are parsed and validated there. The GET/DELETE
 * path params and the discovery query are validated by their DTOs. Every error is raised as
 * an `AppError` so the global handler emits RFC 9457 `application/problem+json`.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import mongoose, { Types } from "mongoose";
import dispatchEvent from "../../communications/dispatchEvent.ts";
import Business from "../../models/business.ts";
import ownerCompanyCreation, {
  OwnerCompanyCreationError,
  type OwnerCompanyChoice,
} from "../../owners/ownerCompanyCreation.ts";
import { withSoftDeleteFilter } from "../../models/softDelete.ts";
import {
  createAuthHook,
  requireBusinessAccessHook,
} from "../../auth/middleware.ts";
import { findProfileFieldsAboveLayer } from "../../access/businessProfileFields.ts";
import { resolveEffectiveAccess } from "../../access/resolveEffectiveAccess.ts";
import { requireBusinessLayer } from "../../access/requireBusinessLayer.ts";
import { assertBusinessCurrencyChangeAllowed } from "../../business/businessCurrencyChangeGuard.ts";
import { assertBusinessAddressCountryAllowed } from "../../business/businessPortfolioCountryGuard.ts";
import { requestBusinessContactEmailVerification } from "../../business/businessContactEmail.ts";
import { profileUpdateActorSource } from "../../communications/businessProfileUpdateActor.ts";
import uploadFilesCloudinary from "../../cloudinary/uploadFilesCloudinary.ts";
import deleteFilesCloudinary from "../../cloudinary/deleteFilesCloudinary.ts";
import {
  badRequest,
  conflict,
  forbidden,
  internal,
  notFound,
} from "../../errors/appError.ts";
import { parseMultipart } from "../../schemas/multipart.ts";
import { isSupportedTimezone } from "restaurant-pos-packages/schemas";
import {
  businessIdParamsSchema,
  createBusinessBodySchema,
  discoverBusinessesQuerySchema,
  updateBusinessBodySchema,
  type BusinessIdParams,
  type CreateBusinessBody,
  type DiscoverBusinessesQuery,
} from "restaurant-pos-packages/schemas/business";
import type {
  IBusiness,
  IReportingConfig,
  ITaxConfiguration,
} from "restaurant-pos-packages/interfaces/IBusiness";
import type { ICompany } from "restaurant-pos-packages/interfaces/ICompany";
import { foodSubCategoryEnums } from "restaurant-pos-packages/enums";
import { resolveSupportedTimezoneFromAddress } from "restaurant-pos-packages/utils/timezoneFromAddress";

/**
 * The public discovery projection. A public venue read returns only these
 * published fields, never the venue's contact email, Company link, metrics,
 * reporting configuration, or delivery configuration.
 */
const BUSINESS_DISCOVERY_SELECT =
  "tradeName imageUrl cuisineType categories phoneNumber address averageRating ratingCount";

/**
 * The authenticated venue-profile projection. Legacy rows may still carry
 * credential columns removed from the schema, and `.lean()` returns stored
 * fields even when the model no longer declares them, so exclude those
 * columns explicitly.
 */
const BUSINESS_PROFILE_LEAN_SELECT =
  "-password -verificationToken -verificationTokenExpires -verificationRequestedAt -resetPasswordToken -resetPasswordExpires -resetPasswordRequestedAt -pendingEmail -pendingEmailToken -pendingEmailExpires -pendingEmailRequestedAt -refreshSessionVersion -contactVerificationToken -contactVerificationTokenExpires -contactVerificationRequestedAt";

const DEFAULT_DISCOVERY_LIMIT = 50;

function normalizeCuisineTypeForResponse(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((x): x is string => typeof x === "string");
  }
  if (typeof value === "string" && value.trim()) {
    return [value.trim()];
  }
  return [];
}

function filterStringsByEnum(
  values: string[],
  allowed: readonly string[],
): string[] {
  const allow = new Set(allowed);
  return Array.from(new Set(values.filter((v) => allow.has(v))));
}

/**
 * Adds a dotted `$set` entry for each child field that changed, preserving the
 * siblings not sent in this request. Returns whether anything changed.
 */
function setChangedChildFields(params: {
  update: Record<string, unknown>;
  prefix: string;
  next: Record<string, unknown>;
  previous: object | undefined;
}): boolean {
  const previous = params.previous as Record<string, unknown> | undefined;
  let changed = false;

  for (const [key, value] of Object.entries(params.next)) {
    if (value !== previous?.[key]) {
      params.update[`${params.prefix}.${key}`] = value;
      changed = true;
    }
  }

  return changed;
}

const flattenChangedFieldPaths = (
  value: unknown,
  prefix?: string,
): string[] => {
  if (Array.isArray(value)) {
    // Arrays are treated as one changed branch to keep notifications concise.
    return prefix ? [prefix] : [];
  }

  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return prefix ? [prefix] : [];

    const nested = entries.flatMap(([key, nestedValue]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      return flattenChangedFieldPaths(nestedValue, path);
    });

    return nested.length > 0 ? nested : prefix ? [prefix] : [];
  }

  return prefix ? [prefix] : [];
};

function haversineKm(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

const KEYED_ATTEMPT = { idempotency: "keyed" } as const;

/** The trimmed key the shared rail accepted for this request, if any. */
function acceptedIdempotencyKey(req: FastifyRequest): string | undefined {
  const raw =
    req.headers["idempotency-key"] ?? req.headers["x-idempotency-key"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * A retried registration is identified by the accepted `Idempotency-Key`.
 * The Business id is still server-generated and derived per User and key, so
 * even after the rail's stored outcome expires the seam resolves the existing
 * Owner/Company/Business instead of creating another one.
 */
function registrationBusinessId(
  userId: string,
  idempotencyKey: string,
): Types.ObjectId {
  const key = idempotencyKey.trim();
  if (!key) {
    throw badRequest("Idempotency-Key header is required", [
      {
        path: "Idempotency-Key",
        message: "A non-empty idempotency key is required",
      },
    ]);
  }
  const digest = createHash("sha256")
    .update(`${userId}:${key}`)
    .digest("hex");
  return new Types.ObjectId(digest.slice(0, 24));
}

/**
 * The DTO already allows at most one Company choice; build the seam's
 * discriminated choice from it rather than forwarding both fields.
 */
function registrationCompanyChoice(
  body: CreateBusinessBody,
): OwnerCompanyChoice {
  if (body.companyId !== undefined) return { companyId: body.companyId };
  if (body.company !== undefined) return { company: body.company };
  return {};
}

/** Safe, portfolio-facing Business shape: no credentials or server-owned fields. */
function toSafeRegisteredBusiness(business: IBusiness) {
  return {
    _id: String(business._id),
    tradeName: business.tradeName,
    currencyTrade: business.currencyTrade,
    ...(business.imageUrl ? { imageUrl: business.imageUrl } : {}),
    ...(business.address ? { address: business.address } : {}),
    ...(business.companyId ? { companyId: String(business.companyId) } : {}),
  };
}

/** Safe, portfolio-facing Company shape owned by the caller's Owner. */
function toSafeRegisteredCompany(company: ICompany) {
  return {
    _id: String(company._id),
    country: company.country,
    ...(company.legalName ? { legalName: company.legalName } : {}),
    ...(company.taxNumber ? { taxNumber: company.taxNumber } : {}),
  };
}

/**
 * Translate the Owner/Company creation seam's business refusals into problem
 * details. Unknown failures stay unexpected so the global handler reports them.
 */
function throwRegistrationProblem(error: unknown): never {
  if (error instanceof OwnerCompanyCreationError) {
    switch (error.code) {
      case "company-not-found":
        throw notFound("Company not found!");
      case "company-not-owned":
        throw forbidden("Company does not belong to this Owner!");
      case "country-required":
      case "currency-unsupported":
      case "owner-country-mismatch":
      case "company-country-mismatch":
      case "company-choice-required":
      case "company-choice-conflict":
        throw badRequest(error.message);
      case "company-duplicate":
        throw conflict(error.message);
      case "business-without-company":
      case "business-other-company":
      case "payload-mismatch":
        throw conflict(error.message);
      default:
        throw error;
    }
  }

  throw error;
}

export const businessRoutes: FastifyPluginAsync = async (app) => {
  app.post<{ Body: CreateBusinessBody }>(
    "/",
    {
      preValidation: [createAuthHook(app)],
      schema: { body: createBusinessBodySchema },
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      const body = req.body;
      const idempotencyKey = acceptedIdempotencyKey(req);
      if (!idempotencyKey) {
        throw badRequest("Idempotency-Key header is required", [
          {
            path: "Idempotency-Key",
            message: "A non-empty idempotency key is required",
          },
        ]);
      }
      const businessId = registrationBusinessId(
        req.authSession!.id,
        idempotencyKey,
      );
      let result: Awaited<ReturnType<typeof ownerCompanyCreation>>;

      try {
        result = await ownerCompanyCreation({
          userId: req.authSession!.id,
          business: {
            _id: businessId,
            tradeName: body.tradeName,
            currencyTrade: body.currencyTrade,
            country: body.country,
          },
          ...registrationCompanyChoice(body),
        });
      } catch (error) {
        throwRegistrationProblem(error);
      }

      return reply.code(201).send({
        business: toSafeRegisteredBusiness(result.business),
        company: toSafeRegisteredCompany(result.company),
      });
    },
  );

  app.get<{ Querystring: DiscoverBusinessesQuery }>(
    "/",
    { schema: { querystring: discoverBusinessesQuerySchema } },
    async (req, reply) => {
      const query = req.query;

      const cuisineType = query.cuisineType;
      const categoriesParam = query.categories;
      const name = query.name ?? query.tradeName;
      const minRating = query.rating ?? query.minRating;
      const { lat, lng, radius } = query;

      const hasFilters =
        cuisineType !== undefined ||
        categoriesParam !== undefined ||
        name !== undefined ||
        minRating !== undefined ||
        (lat !== undefined && lng !== undefined);

      let businesses: unknown[];

      if (!hasFilters) {
        businesses = await Business.find(
          withSoftDeleteFilter({}, false),
        )
          .select(BUSINESS_DISCOVERY_SELECT)
          .lean();
      } else {
        const filter: Record<string, unknown> = {};

        if (cuisineType) {
          filter.cuisineType = { $in: [cuisineType] };
        }

        if (categoriesParam) {
          const categories = categoriesParam
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          const allowed = filterStringsByEnum(categories, foodSubCategoryEnums);
          if (allowed.length > 0) filter.categories = { $in: allowed };
        }

        if (name) {
          filter.tradeName = { $regex: name, $options: "i" };
        }

        if (minRating !== undefined) {
          filter.averageRating = { $gte: minRating };
          filter.ratingCount = { $gte: 1 };
        }

        const limit = query.limit ?? DEFAULT_DISCOVERY_LIMIT;

        businesses = await Business.find(
          withSoftDeleteFilter(filter as Record<string, unknown>, false),
        )
          .select(BUSINESS_DISCOVERY_SELECT)
          .limit(limit)
          .lean();
      }

      if (lat !== undefined && lng !== undefined && businesses.length > 0) {
        type BizWithCoords = {
          address?: { coordinates?: [number, number] };
          [key: string]: unknown;
        };
        const withCoords = (businesses as BizWithCoords[]).filter(
          (b) =>
            Array.isArray(b.address?.coordinates) &&
            b.address.coordinates.length >= 2,
        );
        const withDistance = withCoords.map((b) => {
          const [lon, coordLat] = (
            b.address as { coordinates: [number, number] }
          ).coordinates;
          const km = haversineKm(lng, lat, lon, coordLat);
          return { ...b, _distanceKm: km };
        });
        const filtered =
          radius !== undefined
            ? withDistance.filter(
                (b) => (b as { _distanceKm: number })._distanceKm <= radius,
              )
            : withDistance;
        const sorted = [...filtered].sort(
          (a, b) =>
            (a as { _distanceKm: number })._distanceKm -
            (b as { _distanceKm: number })._distanceKm,
        );
        businesses = sorted.map(({ _distanceKm, ...rest }) => rest);
      }

      if (!businesses.length) {
        throw badRequest("No business found!");
      }

      return reply.code(200).send(businesses);
    },
  );

  // Public venue profile read: published discovery fields only. The signed-in
  // venue shell reads the full profile from `/:businessId/profile` below so a
  // public read never exposes contact, Company, metrics, or delivery config.
  app.get<{ Params: BusinessIdParams }>(
    "/:businessId",
    { schema: { params: businessIdParamsSchema } },
    async (req, reply) => {
      const business = await Business.findOne(
        withSoftDeleteFilter({ _id: req.params.businessId }, false),
      )
        .select(BUSINESS_DISCOVERY_SELECT)
        .lean();

      if (!business) {
        throw notFound("No business found!");
      }

      return reply.code(200).send({
        ...business,
        cuisineType: normalizeCuisineTypeForResponse(
          (business as Record<string, unknown>).cuisineType,
        ),
      });
    },
  );

  // Authenticated venue profile read used by the Business shell's settings and
  // dashboard. Membership is required; soft-deleted venues are never returned.
  app.get<{ Params: BusinessIdParams }>(
    "/:businessId/profile",
    {
      preValidation: [createAuthHook(app)],
      preHandler: [requireBusinessAccessHook()],
      schema: { params: businessIdParamsSchema },
    },
    async (req, reply) => {
      const business = await Business.findOne(
        withSoftDeleteFilter({ _id: req.params.businessId }, false),
      )
        .select(BUSINESS_PROFILE_LEAN_SELECT)
        .lean();

      if (!business) {
        throw notFound("No business found!");
      }

      const storedTimezone = (business as Record<string, unknown>).timezone;
      const timezoneIsDefault = !isSupportedTimezone(storedTimezone);
      return reply.code(200).send({
        ...business,
        cuisineType: normalizeCuisineTypeForResponse(
          (business as Record<string, unknown>).cuisineType,
        ),
        timezone: timezoneIsDefault ? "UTC" : storedTimezone,
        timezoneIsDefault,
      });
    },
  );

  /**
   * Read the signed-in User's effective access at this venue. This is not
   * mode-gated and writes nothing. Members outside the entry window still
   * succeed with `canEnterBusiness` false; non-owners/non-members are refused.
   */
  app.get<{ Params: BusinessIdParams }>(
    "/:businessId/access",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: businessIdParamsSchema },
    },
    async (req, reply) => {
      const access = await resolveEffectiveAccess({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
      });

      if (!access || access.source === "none") {
        throw forbidden("Forbidden");
      }

      return reply.code(200).send(access);
    },
  );

  /**
   * POST /business/:businessId/request-email-verification
   * Authenticated Admin/Owner: issue one 24-hour contact-verification link.
   */
  app.post<{ Params: BusinessIdParams }>(
    "/:businessId/request-email-verification",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: businessIdParamsSchema },
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      const actorUserId = req.authSession!.id;
      await requireBusinessLayer({
        userId: actorUserId,
        businessId: req.params.businessId,
        minimumLayer: "admin",
      });

      const result = await requestBusinessContactEmailVerification(
        req.params.businessId,
        actorUserId,
      );

      if (result.kind === "no_contact_email") {
        throw badRequest(result.message);
      }
      if (result.kind === "not_found") {
        throw notFound(result.message);
      }
      if (result.kind === "server_error_500") {
        throw internal(result.message);
      }

      return reply.code(200).send({
        message: result.message,
        outcome: result.kind,
      });
    },
  );

  app.patch<{ Params: BusinessIdParams }>(
    "/:businessId",
    {
      preValidation: [createAuthHook(app)],
      preHandler: [requireBusinessAccessHook()],
      schema: { params: businessIdParamsSchema },
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      const businessId = req.params.businessId;

      // The membership/ownership hook has already refused non-members. Resolve
      // the effective layer once and refuse the whole request when any raw
      // submitted field sits above it; never silently drop a field. Running
      // before DTO validation means an above-layer field is refused with 403
      // even when its value would also fail validation.
      let access: Awaited<ReturnType<typeof resolveEffectiveAccess>> = null;
      const { fields, files } = await parseMultipart(
        req,
        updateBusinessBodySchema,
        {
          beforeValidate: async (submittedFields) => {
            access = await resolveEffectiveAccess({
              userId: req.authSession!.id,
              businessId,
            });
            if (!access || access.source === "none") {
              throw forbidden("Forbidden");
            }
            const refusedFields = findProfileFieldsAboveLayer({
              fields: submittedFields,
              actorLayer: access.effectiveLayer,
            });
            if (refusedFields.length > 0) {
              throw forbidden(
                `You cannot edit the following fields: ${refusedFields.join(", ")}`,
              );
            }
          },
        },
      );
      if (!access) {
        throw forbidden("Forbidden");
      }

      const business = await Business.findOne(
        withSoftDeleteFilter({ _id: businessId }),
      ).lean();
      if (!business) {
        throw notFound("Business not found!");
      }

      const businessRecord = business as Record<string, unknown>;

      await assertBusinessAddressCountryAllowed({
        companyId: business.companyId,
        nextCountry: fields.address?.country,
      });

      await assertBusinessCurrencyChangeAllowed({
        businessId,
        currentCurrency:
          typeof businessRecord.currencyTrade === "string"
            ? businessRecord.currencyTrade
            : undefined,
        nextCurrency: fields.currencyTrade,
      });

      const updateBusinessObj: Record<string, unknown> = {};
      let clearContactVerification = false;

      type UpdatableBusinessField = "tradeName" | "phoneNumber" | "currencyTrade";

      if (
        fields.email !== undefined &&
        fields.email !== businessRecord.email
      ) {
        updateBusinessObj.email = fields.email;
        updateBusinessObj.emailVerified = false;
        clearContactVerification = true;
      }

      const setIfChanged = <K extends UpdatableBusinessField>(
        key: K,
        next: (typeof fields)[K],
      ) => {
        if (next !== undefined && next !== businessRecord[key]) {
          updateBusinessObj[key] = next;
        }
      };

      setIfChanged("tradeName", fields.tradeName);
      setIfChanged("phoneNumber", fields.phoneNumber);
      setIfChanged("currencyTrade", fields.currencyTrade);

      if (fields.contactPerson !== undefined) {
        const next = fields.contactPerson.length > 0 ? fields.contactPerson : null;
        const prev = String(businessRecord.contactPerson ?? "").trim();
        const prevNorm = prev.length > 0 ? prev : null;
        if (next !== prevNorm) {
          updateBusinessObj.contactPerson = next;
        }
      }

      if (fields.cuisineType !== undefined) {
        updateBusinessObj.cuisineType = fields.cuisineType;
      }

      if (fields.categories !== undefined) {
        updateBusinessObj.categories = fields.categories;
      }

      if (fields.acceptsDelivery !== undefined) {
        updateBusinessObj.acceptsDelivery = fields.acceptsDelivery;
      }

      if (fields.deliveryRadius !== undefined) {
        updateBusinessObj.deliveryRadius = fields.deliveryRadius;
      }

      if (fields.minOrder !== undefined) {
        updateBusinessObj.minOrder = fields.minOrder;
      }

      if (fields.businessOpeningHours !== undefined) {
        updateBusinessObj.businessOpeningHours = fields.businessOpeningHours;
      }

      if (fields.deliveryOpeningWindows !== undefined) {
        updateBusinessObj.deliveryOpeningWindows = fields.deliveryOpeningWindows;
      }

      const businessAddress = businessRecord.address as
        | Record<string, unknown>
        | undefined;
      const address = fields.address;
      const addressChanged = setChangedChildFields({
        update: updateBusinessObj,
        prefix: "address",
        next: address ?? {},
        previous: businessAddress,
      });

      // Keep the derived timezone in sync with the (possibly changed) address.
      let clearTimezone = false;
      if (addressChanged) {
        const resolvedTimezone = resolveSupportedTimezoneFromAddress({
          ...(businessAddress ?? {}),
          ...address,
        });
        const storedTimezone = businessRecord.timezone;
        if (resolvedTimezone !== undefined) {
          if (resolvedTimezone !== storedTimezone)
            updateBusinessObj.timezone = resolvedTimezone;
        } else if (storedTimezone !== undefined) {
          // The address moved somewhere we cannot map: drop the stale zone so the
          // profile read falls back to UTC with `timezoneIsDefault`.
          clearTimezone = true;
        }
      }

      if (fields.metrics) {
        const businessMetrics = businessRecord.metrics as
          | Record<string, unknown>
          | undefined;
        const businessSupplierWaste = (businessMetrics
          ?.supplierGoodWastePercentage || {}) as Record<string, unknown>;
        const { supplierGoodWastePercentage, ...otherMetrics } = fields.metrics;

        setChangedChildFields({
          update: updateBusinessObj,
          prefix: "metrics",
          next: otherMetrics,
          previous: businessMetrics,
        });
        setChangedChildFields({
          update: updateBusinessObj,
          prefix: "metrics.supplierGoodWastePercentage",
          next: supplierGoodWastePercentage,
          previous: businessSupplierWaste,
        });
      }

      if (fields.reportingConfig !== undefined) {
        const previousReportingConfig = businessRecord.reportingConfig as
          | Partial<IReportingConfig>
          | undefined;
        if (
          previousReportingConfig?.weeklyReportStartDay !==
          fields.reportingConfig.weeklyReportStartDay
        ) {
          updateBusinessObj.reportingConfig = fields.reportingConfig;
        }
      }

      if (fields.taxConfig !== undefined) {
        const previousTaxConfig = businessRecord.taxConfig as
          | Partial<ITaxConfiguration>
          | undefined;

        setChangedChildFields({
          update: updateBusinessObj,
          prefix: "taxConfig",
          next: fields.taxConfig,
          previous: previousTaxConfig,
        });
      }

      const imageFile = files.find((file) => file.fieldname === "imageUrl");
      if (imageFile && imageFile.buffer.length > 0) {
        const folder = `/business/${businessId}`;

        const cloudinaryUploadResponse = await uploadFilesCloudinary({
          folder,
          filesArr: [{ buffer: imageFile.buffer, mimeType: imageFile.mimetype }],
          onlyImages: true,
        });

        if (
          typeof cloudinaryUploadResponse === "string" ||
          cloudinaryUploadResponse.length === 0 ||
          !cloudinaryUploadResponse.every((str) => str.includes("https://"))
        ) {
          throw badRequest(
            `Error uploading image: ${cloudinaryUploadResponse}`,
          );
        }

        const existingImageUrl = businessRecord.imageUrl as string | undefined;
        const deleteFilesCloudinaryResult =
          await deleteFilesCloudinary(existingImageUrl);

        if (deleteFilesCloudinaryResult !== true) {
          throw badRequest(
            typeof deleteFilesCloudinaryResult === "string"
              ? deleteFilesCloudinaryResult
              : "DeleteCloudinaryImage failed!",
          );
        }

        updateBusinessObj.imageUrl = cloudinaryUploadResponse[0];
      }

      const updateOps: mongoose.UpdateQuery<Record<string, unknown>> = {
        $set: updateBusinessObj,
      };
      const unsetFields: Record<string, 1> = {};
      if (clearTimezone) {
        unsetFields.timezone = 1;
      }
      if (clearContactVerification) {
        unsetFields.contactVerificationToken = 1;
        unsetFields.contactVerificationTokenExpires = 1;
        unsetFields.contactVerificationRequestedAt = 1;
      }
      if (Object.keys(unsetFields).length > 0) {
        updateOps.$unset = unsetFields;
      }

      const updatedBusiness = await Business.findOneAndUpdate(
        withSoftDeleteFilter({ _id: businessId }),
        updateOps,
        { returnDocument: "after", lean: true },
      );

      if (!updatedBusiness) {
        throw notFound("Business to update not found!");
      }

      const changedFields = flattenChangedFieldPaths(updateBusinessObj);
      if (changedFields.length > 0) {
        const authSession = req.authSession;
        const actorSource = profileUpdateActorSource(access);
        const correlationIdHeader = req.headers["x-correlation-id"];
        const correlationId =
          typeof correlationIdHeader === "string"
            ? correlationIdHeader
            : undefined;
        const operationId = acceptedIdempotencyKey(req);

        // Fail-soft dispatch: persistence and API response remain successful even if
        // communications channels fail. This keeps profile updates non-blocking.
        dispatchEvent(
          "BUSINESS_PROFILE_UPDATED",
          {
            businessId: new Types.ObjectId(businessId),
            actor: {
              source: actorSource,
              email: authSession?.email,
            },
            changedFields,
            changedFieldCount: changedFields.length,
            occurredAt: new Date(),
            context: {
              correlationId,
              operationId,
              requestPath: req.routeOptions.url,
              requestMethod: req.method,
            },
          },
          {
            fireAndForget: true,
            correlationId,
            idempotencyKey: operationId,
          },
        ).catch((error: unknown) => {
          req.log.warn(
            {
              scope: "business.profileUpdate.dispatch",
              businessId,
              changedFieldCount: changedFields.length,
              error:
                error instanceof Error
                  ? error.message
                  : "Unknown dispatch error",
            },
            "BUSINESS_PROFILE_UPDATED dispatch failed (fail-soft)",
          );
        });
      }

      return reply.code(200).send({
        message: "Business updated successfully",
      });
    },
  );

};
