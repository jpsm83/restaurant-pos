/**
 * POST /api/v1/auth/google — one verified Google entry path.
 *
 * The verifier is a deterministic fake; no test calls Google.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  beforeAll,
  afterAll,
} from "vitest";
import { Types } from "mongoose";
import { testRequestHeaders } from "../helpers/idempotency.ts";
import bcrypt from "bcrypt";

const sendEmailMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    channel: "email",
    success: true,
    sentCount: 1,
  }),
);

vi.mock("../../src/communications/channels/emailChannel.ts", () => ({
  default: { send: sendEmailMock },
}));

import { buildApp } from "../../src/server.ts";
import Employee from "../../src/models/employee.ts";
import Schedule from "../../src/models/schedule.ts";
import User from "../../src/models/user.ts";
import {
  GoogleCredentialError,
  type GoogleIdentity,
  type GoogleVerifier,
} from "../../src/auth/google.ts";
import { REACTIVATION_REQUIRED_MESSAGE } from "../../src/auth/requestEmailConfirmation.ts";
import ownerCompanyCreation from "../../src/owners/ownerCompanyCreation.ts";
import {
  createTestBusiness,
  fakeBusinessRecord,
} from "../helpers/fixtures.ts";
import { multipart } from "../helpers/multipart.ts";

const password = "TestPassword123!";

const defaultIdentity: GoogleIdentity = {
  subject: "google-subject",
  email: "google-user@test.com",
  firstName: "Google",
  lastName: "User",
};

const verifyGoogle = vi.fn<GoogleVerifier>();

let app: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  app = await buildApp({
    logger: false,
    skipDb: true,
    googleVerifier: (credential) => verifyGoogle(credential),
  });
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  verifyGoogle.mockReset();
  verifyGoogle.mockResolvedValue(defaultIdentity);
  sendEmailMock.mockReset();
  sendEmailMock.mockResolvedValue({
    channel: "email",
    success: true,
    sentCount: 1,
  });
});

async function postGoogle(
  target: Awaited<ReturnType<typeof buildApp>>,
  payload: Record<string, unknown> = {
    credential: "google-id-token",
    intent: "signup",
    privacyAccepted: true,
  },
) {
  return target.inject({
    method: "POST",
    url: "/api/v1/auth/google",
    payload,
  });
}

function refreshCookieFrom(
  response: Awaited<ReturnType<typeof postGoogle>>,
): string {
  const cookie = response.cookies.find(
    (candidate) => candidate.name === "refresh_token",
  );
  if (!cookie?.value) throw new Error("response did not set a refresh cookie");
  return cookie.value;
}

async function createBusiness(label: string) {
  return createTestBusiness({
    ...fakeBusinessRecord({ country: "USA" }),
    tradeName: `${label} Venue`,
    legalName: `${label} Venue Legal`,
    email: `${label}-venue@test.com`,
  });
}

async function createEmployee(
  businessId: Types.ObjectId,
  userId: Types.ObjectId,
  role: string,
) {
  return Employee.create({
    businessId,
    userId,
    taxNumber: `EMP-${role}-${userId}`,
    joinDate: new Date(),
    vacationDaysPerYear: 20,
    allEmployeeRoles: [role],
    currentShiftRole: role,
    active: true,
  });
}

function tokenFromLastEmail(path: string): string {
  const payload = sendEmailMock.mock.calls.at(-1)?.[0] as {
    text?: string;
  };
  const link = String(payload?.text ?? "")
    .match(/https?:\/\/\S+/g)
    ?.find((candidate) => candidate.includes(`/${path}`));
  if (!link) throw new Error(`${path} email did not carry a link`);
  const token = new URL(link).searchParams.get("token");
  if (!token) throw new Error(`${path} link did not carry a token`);
  return token;
}

describe("POST /api/v1/auth/google", () => {
  it("creates a verified Google User with no password, names, and language", async () => {
    const before = Date.now();
    const response = await postGoogle(app, {
      credential: "google-id-token",
      intent: "signup",
      languagePreference: "es",
      privacyAccepted: true,
    });

    expect(response.statusCode).toBe(201);
    expect(response.headers["content-type"]).toContain("application/json");
    const body = response.json();
    expect(body.accessToken).toEqual(expect.any(String));
    expect(body.user).toMatchObject({
      email: defaultIdentity.email,
      type: "user",
      emailVerified: true,
      languagePreference: "es",
      hasGoogleIdentity: true,
      hasPassword: false,
      mode: "customer",
      role: "Customer",
    });
    expect(body.refreshToken).toBeUndefined();
    expect(
      response.cookies.find((cookie) => cookie.name === "refresh_token")?.value,
    ).toBeTruthy();
    expect(verifyGoogle).toHaveBeenCalledWith("google-id-token");

    const stored = await User.findOne({
      "personalDetails.email": defaultIdentity.email,
    }).lean();
    expect(stored?.googleId).toBe(defaultIdentity.subject);
    expect(stored?.personalDetails?.firstName).toBe("Google");
    expect(stored?.personalDetails?.lastName).toBe("User");
    expect(stored?.personalDetails?.emailVerified).toBe(true);
    expect(stored?.personalDetails?.password).toBeUndefined();
    expect(stored?.languagePreference).toBe("es");
    expect(stored?.privacyAccepted).toBe(true);
    expect(stored?.privacyAcceptedAt).toBeInstanceOf(Date);
    expect(stored?.privacyAcceptedAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(stored?.privacyAcceptedAt?.getTime()).toBeLessThanOrEqual(
      Date.now(),
    );
    expect(stored?.marketingConsent).toBe(false);
    expect(stored?.marketingConsentUpdatedAt).toBeUndefined();
    expect(stored?.verificationToken).toBeUndefined();
    expect(sendEmailMock).not.toHaveBeenCalled();

    const refreshCookie = response.cookies.find(
      (cookie) => cookie.name === "refresh_token",
    );
    const refreshed = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `refresh_token=${refreshCookie!.value}` },
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json().user.email).toBe(defaultIdentity.email);
  });

  it("stores the Google picture and seeds the language from a supported locale", async () => {
    verifyGoogle.mockResolvedValue({
      ...defaultIdentity,
      imageUrl: "https://lh3.googleusercontent.com/a/avatar.png",
      locale: "es-419",
    });

    const response = await postGoogle(app, {
      credential: "google-id-token",
      intent: "signup",
      privacyAccepted: true,
    });

    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().user.languagePreference).toBe("es");
    expect(response.json().user.firstName).toBe("Google");
    expect(response.json().user.lastName).toBe("User");
    expect(response.json().user.imageUrl).toBe(
      "https://lh3.googleusercontent.com/a/avatar.png",
    );

    const stored = await User.findOne({
      "personalDetails.email": defaultIdentity.email,
    }).lean();
    expect(stored?.personalDetails?.imageUrl).toBe(
      "https://lh3.googleusercontent.com/a/avatar.png",
    );
    expect(stored?.personalDetails?.imageSource).toBe("google");
    expect(stored?.personalDetails?.imageUpdatedAt).toBeInstanceOf(Date);
    expect(stored?.languagePreference).toBe("es");

    const profile = await app.inject({
      method: "GET",
      url: `/api/v1/users/${response.json().user.id as string}`,
      headers: {
        authorization: `Bearer ${response.json().accessToken as string}`,
      },
    });
    expect(profile.statusCode, profile.body).toBe(200);
    expect(profile.json().personalDetails.imageUrl).toBe(
      "https://lh3.googleusercontent.com/a/avatar.png",
    );

    const me = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: {
        authorization: `Bearer ${response.json().accessToken as string}`,
      },
    });
    expect(me.statusCode, me.body).toBe(200);
    expect(me.json().user.imageUrl).toBe(
      "https://lh3.googleusercontent.com/a/avatar.png",
    );

    const refreshCookie = response.cookies.find(
      (cookie) => cookie.name === "refresh_token",
    );
    const refreshed = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `refresh_token=${refreshCookie!.value}` },
    });
    expect(refreshed.statusCode, refreshed.body).toBe(200);
    expect(refreshed.json().user.imageUrl).toBe(
      "https://lh3.googleusercontent.com/a/avatar.png",
    );
  });

  it("prefers the sign-up form language over the Google locale", async () => {
    verifyGoogle.mockResolvedValue({
      ...defaultIdentity,
      locale: "es-ES",
    });

    const response = await postGoogle(app, {
      credential: "google-id-token",
      intent: "signup",
      languagePreference: "en",
      privacyAccepted: true,
    });

    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().user.languagePreference).toBe("en");

    const stored = await User.findOne({
      "personalDetails.email": defaultIdentity.email,
    }).lean();
    expect(stored?.languagePreference).toBe("en");
  });

  it("does not backfill an existing account's language from the sign-up form", async () => {
    await User.create({
      personalDetails: {
        email: defaultIdentity.email,
        emailVerified: true,
      },
    });

    const response = await postGoogle(app, {
      credential: "google-id-token",
      intent: "signup",
      languagePreference: "es",
      privacyAccepted: true,
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().user.languagePreference).toBeUndefined();

    const stored = await User.findOne({
      "personalDetails.email": defaultIdentity.email,
    }).lean();
    expect(stored?.languagePreference).toBeUndefined();
  });

  it.each([
    ["unsupported", "fr-FR"],
    ["missing", undefined],
  ])(
    "leaves the language unset for a %s Google locale",
    async (_label, locale) => {
      verifyGoogle.mockResolvedValue({
        ...defaultIdentity,
        ...(locale ? { locale } : {}),
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signup",
        privacyAccepted: true,
      });

      expect(response.statusCode, response.body).toBe(201);
      expect(response.json().user.languagePreference).toBeUndefined();

      const stored = await User.findOne({
        "personalDetails.email": defaultIdentity.email,
      }).lean();
      expect(stored?.languagePreference).toBeUndefined();
      expect(stored?.personalDetails?.imageUrl).toBeUndefined();
    },
  );

  it("rejects Google sign-up without acceptance as validation and creates no User", async () => {
    for (const payload of [
      { credential: "google-id-token", intent: "signup" },
      { credential: "google-id-token", intent: "signup", privacyAccepted: false },
    ]) {
      const response = await postGoogle(app, payload);

      expect(response.statusCode, response.body).toBe(400);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(response.json()).toMatchObject({
        type: "https://restaurant-pos.app/errors/validation",
        detail: "Request body is invalid",
      });
      expect(response.json().errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "privacyAccepted" }),
        ]),
      );
      expect(response.json().accessToken).toBeUndefined();
      expect(
        response.cookies.find((cookie) => cookie.name === "refresh_token"),
      ).toBeUndefined();
      expect(await User.countDocuments()).toBe(0);
    }
  });

  it("requires an explicit sign-in or sign-up intent", async () => {
    const response = await postGoogle(app, {
      credential: "google-id-token",
      privacyAccepted: true,
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers["content-type"]).toContain(
      "application/problem+json",
    );
    expect(response.json().errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "intent" })]),
    );
    expect(await User.countDocuments()).toBe(0);
  });

  it("signs in the existing active User by Google subject without rewriting acceptance", async () => {
    const existing = await User.create({
      googleId: defaultIdentity.subject,
      privacyAccepted: false,
      personalDetails: {
        email: defaultIdentity.email,
        password: await bcrypt.hash(password, 10),
        emailVerified: true,
      },
    });

    const response = await postGoogle(app, {
      credential: "google-id-token",
      intent: "signup",
      privacyAccepted: true,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().user.id).toBe(String(existing._id));
    expect(await User.countDocuments()).toBe(1);
    expect(
      await User.countDocuments({
        "personalDetails.email": defaultIdentity.email,
      }),
    ).toBe(1);

    const stored = await User.findById(existing._id).lean();
    expect(stored?.privacyAccepted).toBe(false);
    expect(stored?.privacyAcceptedAt).toBeUndefined();
  });

  describe("Google profile backfill", () => {
    const googleProfile: GoogleIdentity = {
      ...defaultIdentity,
      firstName: "Google",
      lastName: "User",
      imageUrl: "https://lh3.googleusercontent.com/a/avatar.png",
      locale: "es-419",
    };

    it("links by verified email and backfills only empty fields in the same update", async () => {
      verifyGoogle.mockResolvedValue(googleProfile);
      const existing = await User.create({
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          emailVerified: false,
          firstName: "Existing",
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signup",
        privacyAccepted: true,
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().user.id).toBe(String(existing._id));
      expect(response.json().user.languagePreference).toBe("es");
      expect(response.json().user.firstName).toBe("Existing");
      expect(response.json().user.lastName).toBe("User");
      expect(response.json().user.imageUrl).toBe(googleProfile.imageUrl);

      const stored = await User.findById(existing._id).lean();
      expect(stored?.googleId).toBe(defaultIdentity.subject);
      expect(stored?.personalDetails?.emailVerified).toBe(true);
      expect(stored?.personalDetails?.firstName).toBe("Existing");
      expect(stored?.personalDetails?.lastName).toBe("User");
      expect(stored?.personalDetails?.imageUrl).toBe(googleProfile.imageUrl);
      expect(stored?.personalDetails?.imageSource).toBe("google");
      expect(stored?.languagePreference).toBe("es");
      expect(await User.countDocuments()).toBe(1);
    });

    it("never overwrites a populated profile when linking by email", async () => {
      verifyGoogle.mockResolvedValue(googleProfile);
      const existing = await User.create({
        languagePreference: "en",
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          emailVerified: false,
          firstName: "Ada",
          lastName: "Lovelace",
          imageUrl: "https://example.com/ada.png",
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signup",
        privacyAccepted: true,
      });

      expect(response.statusCode, response.body).toBe(200);
      const stored = await User.findById(existing._id).lean();
      expect(stored?.googleId).toBe(defaultIdentity.subject);
      expect(stored?.personalDetails?.emailVerified).toBe(true);
      expect(stored?.personalDetails?.firstName).toBe("Ada");
      expect(stored?.personalDetails?.lastName).toBe("Lovelace");
      expect(stored?.personalDetails?.imageUrl).toBe(
        "https://example.com/ada.png",
      );
      expect(stored?.languagePreference).toBe("en");
    });

    it("fills only missing fields on a returning Google-subject sign-in", async () => {
      verifyGoogle.mockResolvedValue(googleProfile);
      const existing = await User.create({
        googleId: defaultIdentity.subject,
        languagePreference: "en",
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          emailVerified: true,
          firstName: "Ada",
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().user.firstName).toBe("Ada");
      expect(response.json().user.lastName).toBe("User");
      expect(response.json().user.imageUrl).toBe(googleProfile.imageUrl);
      const stored = await User.findById(existing._id).lean();
      expect(stored?.personalDetails?.firstName).toBe("Ada");
      expect(stored?.personalDetails?.lastName).toBe("User");
      expect(stored?.personalDetails?.imageUrl).toBe(googleProfile.imageUrl);
      expect(stored?.personalDetails?.imageSource).toBe("google");
      expect(stored?.languagePreference).toBe("en");
    });

    it("does not restore a profile picture the person removed", async () => {
      verifyGoogle.mockResolvedValue(googleProfile);
      const existing = await User.create({
        googleId: defaultIdentity.subject,
        languagePreference: "en",
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          emailVerified: true,
          firstName: "Ada",
          lastName: "Lovelace",
          imageSource: "removed",
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().user.imageUrl).toBeUndefined();
      const stored = await User.findById(existing._id).lean();
      expect(stored?.personalDetails?.imageUrl).toBeUndefined();
      expect(stored?.personalDetails?.imageSource).toBe("removed");
    });

    it("fills the language preference from the Google locale on a returning sign-in", async () => {
      verifyGoogle.mockResolvedValue(googleProfile);
      const existing = await User.create({
        googleId: defaultIdentity.subject,
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          emailVerified: true,
          firstName: "Ada",
          lastName: "Lovelace",
          imageUrl: "https://example.com/ada.png",
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
        languagePreference: "en",
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().user.languagePreference).toBe("es");
      const stored = await User.findById(existing._id).lean();
      expect(stored?.languagePreference).toBe("es");
    });

    it("does not write when a returning sign-in has nothing to fill", async () => {
      verifyGoogle.mockResolvedValue(googleProfile);
      const existing = await User.create({
        googleId: defaultIdentity.subject,
        languagePreference: "en",
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          emailVerified: true,
          firstName: "Ada",
          lastName: "Lovelace",
          imageUrl: "https://example.com/ada.png",
        },
      });
      const before = await User.findById(existing._id).lean();

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode, response.body).toBe(200);
      const after = await User.findById(existing._id).lean();
      expect(after?.personalDetails?.firstName).toBe("Ada");
      expect(after?.personalDetails?.lastName).toBe("Lovelace");
      expect(after?.personalDetails?.imageUrl).toBe(
        "https://example.com/ada.png",
      );
      expect(after?.languagePreference).toBe("en");
      expect(after?.updatedAt?.getTime()).toBe(before?.updatedAt?.getTime());
    });

    it("leaves a soft-deleted account's profile untouched on reactivation", async () => {
      verifyGoogle.mockResolvedValue(googleProfile);
      const deleted = await User.create({
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          firstName: "Gone",
        },
        deleted: true,
        deletedAt: new Date(),
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode).toBe(202);
      const stored = await User.findById(deleted._id)
        .setOptions({ includeDeleted: true })
        .lean();
      expect(stored?.deleted).toBe(true);
      expect(stored?.googleId).toBeUndefined();
      expect(stored?.personalDetails?.firstName).toBe("Gone");
      expect(stored?.personalDetails?.lastName).toBeUndefined();
      expect(stored?.personalDetails?.imageUrl).toBeUndefined();
      expect(stored?.languagePreference).toBeUndefined();
    });

    it("creates nothing for a sign-in with no matching account", async () => {
      verifyGoogle.mockResolvedValue(googleProfile);

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode).toBe(404);
      expect(await User.countDocuments()).toBe(0);
    });
  });

  it("resolves by Google subject before verified email", async () => {
    const subjectUser = await User.create({
      googleId: defaultIdentity.subject,
      personalDetails: {
        email: "subject-user@test.com",
        password: await bcrypt.hash(password, 10),
        emailVerified: true,
      },
    });
    const emailUser = await User.create({
      personalDetails: {
        email: defaultIdentity.email,
        password: await bcrypt.hash(password, 10),
        emailVerified: true,
      },
    });

    const response = await postGoogle(app);

    expect(response.statusCode).toBe(200);
    expect(response.json().user.id).toBe(String(subjectUser._id));
    const untouched = await User.findById(emailUser._id).lean();
    expect(untouched?.personalDetails?.email).toBe(defaultIdentity.email);
    expect(untouched?.googleId).toBeUndefined();
  });

  it("links a verified Google email to the existing active User", async () => {
    const existing = await User.create({
      personalDetails: {
        email: defaultIdentity.email,
        password: await bcrypt.hash(password, 10),
        emailVerified: false,
        firstName: "Existing",
      },
    });

    const response = await postGoogle(app, {
      credential: "google-id-token",
      intent: "signup",
      privacyAccepted: true,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().user.id).toBe(String(existing._id));
    expect(await User.countDocuments()).toBe(1);

    const stored = await User.findById(existing._id).lean();
    expect(stored?.googleId).toBe(defaultIdentity.subject);
    expect(stored?.personalDetails?.emailVerified).toBe(true);
    expect(stored?.personalDetails?.firstName).toBe("Existing");
    expect(stored?.privacyAccepted).toBe(false);
    expect(stored?.privacyAcceptedAt).toBeUndefined();
  });

  describe("sign-in intent", () => {
    it("signs in an active User by Google subject without acceptance", async () => {
      const existing = await User.create({
        googleId: defaultIdentity.subject,
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          emailVerified: true,
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().user.id).toBe(String(existing._id));
      expect(await User.countDocuments()).toBe(1);
    });

    it("links a verified Google email to the existing active User without acceptance", async () => {
      const existing = await User.create({
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          emailVerified: false,
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().user.id).toBe(String(existing._id));

      const stored = await User.findById(existing._id).lean();
      expect(stored?.googleId).toBe(defaultIdentity.subject);
      expect(stored?.personalDetails?.emailVerified).toBe(true);
      expect(await User.countDocuments()).toBe(1);
    });

    it("returns account-not-found and creates no User when no account exists", async () => {
      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode).toBe(404);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(response.json()).toMatchObject({
        type: "https://restaurant-pos.app/errors/account-not-found",
        title: "Not Found",
        status: 404,
        detail: "No account found for this Google sign-in.",
      });
      expect(response.json().accessToken).toBeUndefined();
      expect(
        response.cookies.find((cookie) => cookie.name === "refresh_token"),
      ).toBeUndefined();
      expect(await User.countDocuments()).toBe(0);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("keeps the reactivation response for a soft-deleted account", async () => {
      await User.create({
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
        },
        deleted: true,
        deletedAt: new Date(),
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode).toBe(202);
      expect(response.json()).toEqual({
        message: REACTIVATION_REQUIRED_MESSAGE,
      });
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
    });

    it("keeps the conflict response for a different linked Google subject", async () => {
      await User.create({
        googleId: "different-subject",
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          emailVerified: true,
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().detail).toBe(
        "This email is linked to a different Google account.",
      );
      expect(await User.countDocuments()).toBe(1);
    });

    it("keeps the legacy sign-up create path with an explicit signup intent", async () => {
      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signup",
        privacyAccepted: true,
      });

      expect(response.statusCode, response.body).toBe(201);
      expect(await User.countDocuments()).toBe(1);
    });
  });

  it("refuses a different Google subject already linked to the email", async () => {
    const existing = await User.create({
      googleId: "different-subject",
      personalDetails: {
        email: defaultIdentity.email,
        password: await bcrypt.hash(password, 10),
        emailVerified: true,
      },
    });

    const response = await postGoogle(app);

    expect(response.statusCode).toBe(409);
    expect(response.headers["content-type"]).toContain(
      "application/problem+json",
    );
    expect(response.json().detail).toBe(
      "This email is linked to a different Google account.",
    );
    expect(response.json().accessToken).toBeUndefined();
    expect(
      response.cookies.find((cookie) => cookie.name === "refresh_token"),
    ).toBeUndefined();

    const stored = await User.findById(existing._id).lean();
    expect(stored?.googleId).toBe("different-subject");
    expect(await User.countDocuments()).toBe(1);
  });

  it("keeps the email-confirmed reactivation path for a soft-deleted User", async () => {
    const deleted = await User.create({
      personalDetails: {
        email: defaultIdentity.email,
        password: await bcrypt.hash(password, 10),
      },
      deleted: true,
      deletedAt: new Date(),
    });

    const response = await postGoogle(app);

    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({
      message: REACTIVATION_REQUIRED_MESSAGE,
    });
    expect(response.json().accessToken).toBeUndefined();
    expect(
      response.cookies.find((cookie) => cookie.name === "refresh_token"),
    ).toBeUndefined();

    const stored = await User.findOne({
      _id: deleted._id,
      deleted: true,
    }).lean();
    expect(stored?.deleted).toBe(true);
    expect(stored?.verificationToken).toEqual(expect.any(String));
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it("does not resend reactivation inside the verification cooldown", async () => {
    const deleted = await User.create({
      personalDetails: {
        email: defaultIdentity.email,
        password: await bcrypt.hash(password, 10),
      },
      deleted: true,
      deletedAt: new Date(),
      verificationToken: "existing-token",
      verificationRequestedAt: new Date(),
    });

    const response = await postGoogle(app);

    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({
      message: REACTIVATION_REQUIRED_MESSAGE,
    });
    expect(sendEmailMock).not.toHaveBeenCalled();

    const stored = await User.findOne({
      _id: deleted._id,
      deleted: true,
    }).lean();
    expect(stored?.verificationToken).toBe("existing-token");
  });

  it("lets a Google-only User set a password through reset and sign in with it", async () => {
    const created = await postGoogle(app);
    expect(created.statusCode).toBe(201);

    const noPasswordLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: defaultIdentity.email, password },
    });
    expect(noPasswordLogin.statusCode).toBe(401);
    expect(noPasswordLogin.json().detail).toBe("Invalid credentials");

    const requested = await app.inject({
      method: "POST",
      url: "/api/v1/auth/request-password-reset",
      payload: { email: defaultIdentity.email },
    });
    expect(requested.statusCode).toBe(200);

    const resetToken = tokenFromLastEmail("reset-password");
    const reset = await app.inject({
      method: "POST",
      url: "/api/v1/auth/reset-password",
      headers: testRequestHeaders("POST"),
      payload: { token: resetToken, newPassword: password },
    });
    expect(reset.statusCode).toBe(200);

    const login = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: defaultIdentity.email, password },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.id).toBe(created.json().user.id);
  });

  it("returns 401 when the verifier refuses the credential", async () => {
    verifyGoogle.mockRejectedValue(new GoogleCredentialError());

    const response = await postGoogle(app);

    expect(response.statusCode).toBe(401);
    expect(response.headers["content-type"]).toContain(
      "application/problem+json",
    );
    expect(response.json().detail).toBe("Invalid Google credential");
    expect(await User.countDocuments()).toBe(0);
  });

  it("hides the endpoint when Google is not configured while email auth still works", async () => {
    const unconfiguredApp = await buildApp({
      logger: false,
      skipDb: true,
      googleVerifier: null,
    });

    try {
      const google = await postGoogle(unconfiguredApp);
      expect(google.statusCode).toBe(404);
      expect(google.headers["content-type"]).toContain(
        "application/problem+json",
      );

      const signup = await unconfiguredApp.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: testRequestHeaders("POST"),
        payload: {
          email: `email-auth-${Date.now()}@test.com`,
          password,
          privacyAccepted: true,
        },
      });
      expect(signup.statusCode).toBe(201);
      expect(signup.json().user.emailVerified).toBe(false);
    } finally {
      await unconfiguredApp.close();
    }
  });

  describe("refresh session replacement", () => {
    async function signInPresenter(label: string) {
      const presenter = await User.create({
        personalDetails: {
          email: `${label}-presenter@test.com`,
          password: await bcrypt.hash(password, 10),
          emailVerified: true,
        },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: presenter.personalDetails.email, password },
      });
      expect(login.statusCode).toBe(200);
      return {
        presenter,
        cookie: refreshCookieFrom(login),
        accessToken: login.json().accessToken as string,
      };
    }

    async function postGooglePresenting(
      cookie: string,
      payload: Record<string, unknown> = {
        credential: "google-id-token",
        intent: "signup",
        privacyAccepted: true,
      },
    ) {
      return app.inject({
        method: "POST",
        url: "/api/v1/auth/google",
        payload,
        headers: { cookie: `refresh_token=${cookie}` },
      });
    }

    async function expectPresenterSessionAlive(cookie: string) {
      const refreshed = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${cookie}` },
      });
      expect(refreshed.statusCode).toBe(200);
    }

    it("replaces the presented session when Google sign-in issues a session", async () => {
      const { cookie, accessToken } = await signInPresenter(
        "google-replace",
      );

      const response = await postGooglePresenting(cookie);

      expect(response.statusCode, response.body).toBe(201);
      const replacementCookie = refreshCookieFrom(response);
      expect(replacementCookie).not.toBe(cookie);

      const oldRefresh = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${cookie}` },
      });
      expect(oldRefresh.statusCode).toBe(401);
      expect(oldRefresh.json().detail).toBe(
        "Invalid or expired refresh token",
      );

      const oldAccess = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(oldAccess.statusCode).toBe(401);
      expect(oldAccess.json().detail).toBe("Invalid or expired access token");

      const newRefresh = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${replacementCookie}` },
      });
      expect(newRefresh.statusCode).toBe(200);
      expect(newRefresh.json().user.email).toBe(defaultIdentity.email);
    });

    it("leaves the presented session untouched when sign-up acceptance is missing", async () => {
      const { cookie } = await signInPresenter("google-consent");

      const response = await postGooglePresenting(cookie, {
        credential: "google-id-token",
        intent: "signup",
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(
        response.cookies.find((candidate) => candidate.name === "refresh_token"),
      ).toBeUndefined();

      await expectPresenterSessionAlive(cookie);
    });

    it("re-signing in with Google revokes only the presented row and keeps a peer session alive", async () => {
      const peer = await postGoogle(app);
      expect(peer.statusCode, peer.body).toBe(201);
      const presented = await postGoogle(app);
      expect(presented.statusCode, presented.body).toBe(200);
      const peerCookie = refreshCookieFrom(peer);
      const presentedCookie = refreshCookieFrom(presented);
      const peerAccessToken = peer.json().accessToken as string;
      const presentedAccessToken = presented.json().accessToken as string;

      const reSignIn = await postGooglePresenting(presentedCookie);
      expect(reSignIn.statusCode, reSignIn.body).toBe(200);
      const reSignInCookie = refreshCookieFrom(reSignIn);

      const replacedRefresh = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${presentedCookie}` },
      });
      expect(replacedRefresh.statusCode).toBe(401);

      const replacedAccess = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${presentedAccessToken}` },
      });
      expect(replacedAccess.statusCode).toBe(401);

      for (const cookie of [peerCookie, reSignInCookie]) {
        const refreshed = await app.inject({
          method: "POST",
          url: "/api/v1/auth/refresh",
          headers: { cookie: `refresh_token=${cookie}` },
        });
        expect(refreshed.statusCode).toBe(200);
      }

      const peerReads = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${peerAccessToken}` },
      });
      expect(peerReads.statusCode).toBe(200);
    });

    it("leaves the presented session untouched when reactivation is required", async () => {
      const { cookie } = await signInPresenter("google-reactivation");
      await User.create({
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
        },
        deleted: true,
        deletedAt: new Date(),
      });

      const response = await postGooglePresenting(cookie);

      expect(response.statusCode).toBe(202);
      expect(response.json()).toEqual({
        message: REACTIVATION_REQUIRED_MESSAGE,
      });
      expect(
        response.cookies.find((candidate) => candidate.name === "refresh_token"),
      ).toBeUndefined();

      await expectPresenterSessionAlive(cookie);
    });
  });

  describe("sign-in confirmation", () => {
    function lastEmailPayload() {
      const payload = sendEmailMock.mock.calls.at(-1)?.[0] as {
        to?: string;
        subject?: string;
        text?: string;
        html?: string;
      };
      if (!payload) throw new Error("no email was sent");
      return payload;
    }

    it("sends one localized confirmation for a sign-in intent resolving an active User by subject", async () => {
      await User.create({
        googleId: defaultIdentity.subject,
        languagePreference: "es",
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          firstName: "Pat",
          emailVerified: true,
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      const payload = lastEmailPayload();
      expect(payload.to).toBe(defaultIdentity.email);
      expect(payload.subject).toBe(
        "Nuevo inicio de sesión en tu cuenta de POS",
      );
      expect(payload.text).toContain("Hola Pat!");
      expect(payload.text).not.toContain("http");
      expect(payload.html).not.toContain("href=");
    });

    it("prefers the saved username for the greeting", async () => {
      await User.create({
        googleId: defaultIdentity.subject,
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          firstName: "Pat",
          username: "patty",
          emailVerified: true,
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      const payload = lastEmailPayload();
      expect(payload.subject).toBe("New Sign-In to Your POS Account");
      expect(payload.text).toContain("Hello patty!");
    });

    it("sends one confirmation for a signup intent that resolves an existing active User", async () => {
      const existing = await User.create({
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          firstName: "Existing",
          emailVerified: false,
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signup",
        privacyAccepted: true,
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().user.id).toBe(String(existing._id));
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      const payload = lastEmailPayload();
      expect(payload.to).toBe(defaultIdentity.email);
      expect(payload.subject).toBe("New Sign-In to Your POS Account");
      expect(payload.text).toContain("Hello Existing!");

      const stored = await User.findById(existing._id).lean();
      expect(stored?.googleId).toBe(defaultIdentity.subject);
    });

    it("sends nothing when Google sign-up creates a new User", async () => {
      const response = await postGoogle(app);

      expect(response.statusCode, response.body).toBe(201);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("sends nothing for an unknown Google account", async () => {
      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode).toBe(404);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("sends nothing when the Google email conflicts with a different linked identity", async () => {
      await User.create({
        googleId: "different-subject",
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          emailVerified: true,
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode).toBe(409);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("sends only the reactivation email for a soft-deleted account", async () => {
      await User.create({
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
        },
        deleted: true,
        deletedAt: new Date(),
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode).toBe(202);
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      expect(lastEmailPayload().subject).toBe(
        "Confirm Your Email - POS",
      );
    });

    it("leaves the response and session unchanged when the confirmation send fails", async () => {
      sendEmailMock.mockResolvedValue({
        channel: "email",
        success: false,
        sentCount: 0,
        error: "SMTP down",
      });
      await User.create({
        googleId: defaultIdentity.subject,
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          emailVerified: true,
        },
      });

      const response = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signin",
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().accessToken).toEqual(expect.any(String));
      expect(sendEmailMock).toHaveBeenCalledTimes(1);

      const me = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: {
          authorization: `Bearer ${response.json().accessToken as string}`,
        },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().user.email).toBe(defaultIdentity.email);
    });
  });

  describe("cross-slice identity regression", () => {
    it("refuses a Google-only User's earlier refresh session after a password reset", async () => {
      const created = await postGoogle(app);
      expect(created.statusCode).toBe(201);
      const userId = created.json().user.id as string;
      const refreshCookie = refreshCookieFrom(created);

      const before = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${refreshCookie}` },
      });
      expect(before.statusCode, before.body).toBe(200);
      expect(before.json().user.id).toBe(userId);

      const requested = await app.inject({
        method: "POST",
        url: "/api/v1/auth/request-password-reset",
        payload: { email: defaultIdentity.email },
      });
      expect(requested.statusCode).toBe(200);

      const reset = await app.inject({
        method: "POST",
        url: "/api/v1/auth/reset-password",
        headers: testRequestHeaders("POST"),
        payload: {
          token: tokenFromLastEmail("reset-password"),
          newPassword: password,
        },
      });
      expect(reset.statusCode, reset.body).toBe(200);

      const refreshed = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${refreshCookie}` },
      });
      expect(refreshed.statusCode).toBe(401);
      expect(refreshed.json().detail).toBe("Invalid or expired refresh token");
    });

    it("reactivates a soft-deleted Google User by confirmation link, then signs in to the same User", async () => {
      const deleted = await User.create({
        googleId: defaultIdentity.subject,
        languagePreference: "es",
        personalDetails: {
          email: defaultIdentity.email,
          emailVerified: true,
        },
        deleted: true,
        deletedAt: new Date(),
      });

      const reactivation = await postGoogle(app);
      expect(reactivation.statusCode).toBe(202);
      expect(reactivation.json()).toEqual({
        message: REACTIVATION_REQUIRED_MESSAGE,
      });
      expect(reactivation.json().accessToken).toBeUndefined();
      expect(
        reactivation.cookies.find(
          (cookie) => cookie.name === "refresh_token",
        ),
      ).toBeUndefined();
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      expect(sendEmailMock).toHaveBeenCalledWith(
        expect.objectContaining({
          to: defaultIdentity.email,
          subject: "Confirma tu correo electrónico - POS",
        }),
      );

      const awaiting = await User.findById(deleted._id)
        .setOptions({ includeDeleted: true })
        .lean();
      expect(awaiting?.deleted).toBe(true);
      expect(awaiting?.verificationToken).toEqual(expect.any(String));

      const confirmed = await app.inject({
        method: "POST",
        url: "/api/v1/auth/confirm-email",
        headers: testRequestHeaders("POST"),
        payload: { token: tokenFromLastEmail("confirm-email") },
      });
      expect(confirmed.statusCode, confirmed.body).toBe(200);

      const restored = await User.findById(deleted._id)
        .setOptions({ includeDeleted: true })
        .lean();
      expect(restored?.deleted).toBe(false);
      expect(restored?.deletedAt).toBeFalsy();
      expect(restored?.personalDetails?.emailVerified).toBe(true);
      expect(restored?.verificationToken).toBeFalsy();

      const signedIn = await postGoogle(app);
      expect(signedIn.statusCode, signedIn.body).toBe(200);
      expect(signedIn.json().user.id).toBe(String(deleted._id));
      expect(await User.countDocuments()).toBe(1);
    });

    it("keeps a Google-created User's saved language across refresh and /me", async () => {
      const created = await postGoogle(app, {
        credential: "google-id-token",
        intent: "signup",
        languagePreference: "en",
        privacyAccepted: true,
      });
      expect(created.statusCode).toBe(201);
      expect(created.json().user.languagePreference).toBe("en");
      const userId = created.json().user.id as string;
      const accessToken = created.json().accessToken as string;
      const refreshCookie = refreshCookieFrom(created);

      const saved = await app.inject({
        method: "PATCH",
        url: `/api/v1/users/${userId}`,
        payload: multipart({ languagePreference: "es" }),
        headers: {
          "content-type": "multipart/form-data",
          authorization: `Bearer ${accessToken}`,
        },
      });
      expect(saved.statusCode, saved.body).toBe(200);

      const refreshed = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${refreshCookie}` },
      });
      expect(refreshed.statusCode).toBe(200);
      expect(refreshed.json().user.languagePreference).toBe("es");

      const me = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().user.languagePreference).toBe("es");
    });

    it("keeps the existing language and profile when Google links to a password account", async () => {
      const existing = await User.create({
        languagePreference: "en",
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          firstName: "Ada",
          lastName: "Lovelace",
          username: "adalovelace",
          phoneNumber: "9876543210",
          birthDate: new Date("1990-01-01"),
          gender: "Woman",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
        },
      });

      const linked = await postGoogle(app);
      expect(linked.statusCode).toBe(200);
      expect(linked.json().user.id).toBe(String(existing._id));
      expect(await User.countDocuments()).toBe(1);
      const accessToken = linked.json().accessToken as string;

      const stored = await User.findById(existing._id).lean();
      expect(stored?.googleId).toBe(defaultIdentity.subject);
      expect(stored?.personalDetails?.emailVerified).toBe(true);
      expect(stored?.languagePreference).toBe("en");
      expect(stored?.personalDetails?.firstName).toBe("Ada");
      expect(stored?.personalDetails?.lastName).toBe("Lovelace");
      expect(stored?.personalDetails?.username).toBe("adalovelace");
      expect(stored?.personalDetails?.phoneNumber).toBe("9876543210");

      const profile = await app.inject({
        method: "GET",
        url: `/api/v1/users/${existing._id}`,
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(profile.statusCode, profile.body).toBe(200);
      expect(profile.json().languagePreference).toBe("en");
      expect(profile.json().personalDetails).toMatchObject({
        email: defaultIdentity.email,
        firstName: "Ada",
        lastName: "Lovelace",
        username: "adalovelace",
        phoneNumber: "9876543210",
      });
    });

    it("lets a Google-created Owner enter Business mode through Owner → Company → Business", async () => {
      const created = await postGoogle(app);
      expect(created.statusCode).toBe(201);
      const userId = created.json().user.id as string;
      const accessToken = created.json().accessToken as string;

      const venue = await ownerCompanyCreation({
        userId,
        business: {
          _id: new Types.ObjectId(),
          tradeName: "Google Owner Venue",
          currencyTrade: "USD",
          country: "USA",
        },
      });
      expect(venue.owner.userId.toString()).toBe(userId);
      expect(venue.company.ownerId.toString()).toBe(
        venue.owner._id.toString(),
      );
      expect(venue.business.companyId?.toString()).toBe(
        venue.company._id.toString(),
      );

      const setMode = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "business" },
      });
      expect(setMode.statusCode, setMode.body).toBe(200);
      expect(setMode.json().mode).toBe("business");
    });

    it("resolves a Google-created Employee membership and its management role gate", async () => {
      const created = await postGoogle(app);
      expect(created.statusCode).toBe(201);
      const userId = created.json().user.id as string;
      const accessToken = created.json().accessToken as string;

      const business = await createBusiness("google-created-employee");
      const employee = await createEmployee(
        business._id,
        new Types.ObjectId(userId),
        "Manager",
      );

      const me = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().user).toMatchObject({
        id: userId,
        employeeId: String(employee._id),
        businessId: String(business._id),
        canLogAsEmployee: true,
        role: "Manager",
      });

      const setMode = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "business" },
      });
      expect(setMode.statusCode, setMode.body).toBe(200);
      expect(setMode.json().mode).toBe("business");
    });

    it("applies the existing role and schedule gate to a Google-linked Employee", async () => {
      const existing = await User.create({
        languagePreference: "en",
        personalDetails: {
          email: defaultIdentity.email,
          password: await bcrypt.hash(password, 10),
          firstName: "Linked",
          lastName: "Waiter",
        },
      });
      const business = await createBusiness("google-linked-employee");
      const employee = await createEmployee(business._id, existing._id, "Waiter");

      const linked = await postGoogle(app);
      expect(linked.statusCode).toBe(200);
      expect(linked.json().user.id).toBe(String(existing._id));
      const accessToken = linked.json().accessToken as string;

      const before = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(before.statusCode).toBe(200);
      expect(before.json().user).toMatchObject({
        employeeId: String(employee._id),
        businessId: String(business._id),
        canLogAsEmployee: false,
        role: "Waiter",
      });

      const blocked = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "business" },
      });
      expect(blocked.statusCode).toBe(403);

      const now = new Date();
      await Schedule.create({
        businessId: business._id,
        date: now,
        weekNumber: 1,
        employeesSchedules: [
          {
            employeeId: employee._id,
            role: "Waiter",
            timeRange: {
              startTime: new Date(now.getTime() - 60 * 60 * 1000),
              endTime: new Date(now.getTime() + 60 * 60 * 1000),
            },
            shiftHours: 2,
            employeeCost: 30,
          },
        ],
      });

      const after = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(after.statusCode).toBe(200);
      expect(after.json().user.canLogAsEmployee).toBe(true);

      const allowed = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "business" },
      });
      expect(allowed.statusCode, allowed.body).toBe(200);
      expect(allowed.json().mode).toBe("business");
    });
  });
});
