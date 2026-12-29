/**
 * Users Routes Tests
 *
 * The profile is self-only: a signed-in person may read and update only their
 * own client profile. Validation and error responses are asserted at the HTTP
 * seam as RFC 9457 `application/problem+json` documents. The anonymous listing
 * and creation routes are gone.
 */

import { describe, it, expect, vi } from "vitest";

const uploadFilesCloudinaryMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(["https://res.cloudinary.com/demo/image/upload/new.jpg"]),
);
const deleteFilesCloudinaryMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(true),
);
const deleteFolderCloudinaryMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(true),
);

vi.mock("../../src/cloudinary/uploadFilesCloudinary.ts", () => ({
  default: uploadFilesCloudinaryMock,
}));
vi.mock("../../src/cloudinary/deleteFilesCloudinary.ts", () => ({
  default: deleteFilesCloudinaryMock,
}));
vi.mock("../../src/cloudinary/deleteFolderCloudinary.ts", () => ({
  default: deleteFolderCloudinaryMock,
}));

import { Types } from "mongoose";
import bcrypt from "bcrypt";
import { getTestApp, generateTestToken } from "../setup.ts";
import {
  expectIdempotentReplay,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
import User from "../../src/models/user.ts";
import { multipart } from "../helpers/multipart.ts";
import {
  detail,
  errorMessages,
  errorPaths,
  isProblemDetails,
} from "../helpers/problemDetails.ts";

describe("Users Routes", () => {
  const validAddress = {
    country: "USA",
    state: "CA",
    city: "Los Angeles",
    street: "Main St",
    buildingNumber: "123",
    postCode: "90001",
  };

  const createValidUser = async (
    emailPrefix: string,
    overrides: Record<string, unknown> = {},
  ) => {
    return await User.create({
      personalDetails: {
        email: `${emailPrefix}@test.com`,
        password: "hashedpassword",
        firstName: "Test",
        lastName: "User",
        ...overrides,
      },
    });
  };

  const tokenFor = async (user: {
    _id: Types.ObjectId;
    personalDetails: { email: string };
  }) =>
    generateTestToken({
      id: user._id.toString(),
      email: user.personalDetails.email,
      type: "user",
      role: "Customer",
    });

  const SERVER_OWNED_FIELDS = [
    "googleId",
    "verificationToken",
    "verificationTokenExpires",
    "spentVerificationTokenHash",
    "resetPasswordToken",
    "resetPasswordExpires",
    "spentResetPasswordTokenHash",
    "pendingEmailToken",
    "pendingEmailExpires",
    "spentPendingEmailTokenHash",
    "refreshSessionVersion",
    "notifications",
    "selfOrders",
    "deleted",
    "deletedAt",
    "deletedBy",
  ] as const;

  /** Assert a profile response carries no server-owned field. */
  const expectNoServerOwnedFields = (profile: Record<string, unknown>) => {
    for (const field of SERVER_OWNED_FIELDS) {
      expect(profile, field).not.toHaveProperty(field);
    }
    const personalDetails = profile.personalDetails as Record<string, unknown>;
    expect(personalDetails).not.toHaveProperty("password");
    expect(personalDetails).not.toHaveProperty("emailVerified");
  };

  /**
   * Seed every server-owned field, including a Google link, and prove the link
   * persisted so the omission assertions cannot pass on an empty fixture.
   */
  const seedServerOwnedFields = async (
    userId: Types.ObjectId,
    googleId: string,
  ) => {
    await User.updateOne(
      { _id: userId },
      {
        $set: {
          googleId,
          verificationToken: "verification",
          verificationTokenExpires: new Date("2030-01-01"),
          spentVerificationTokenHash: "spent-verification",
          resetPasswordToken: "reset",
          resetPasswordExpires: new Date("2030-01-01"),
          spentResetPasswordTokenHash: "spent-reset",
          pendingEmailToken: "pending",
          pendingEmailExpires: new Date("2030-01-01"),
          spentPendingEmailTokenHash: "spent-pending",
          refreshSessionVersion: 3,
          notifications: [
            {
              notificationId: new Types.ObjectId(),
              readFlag: false,
              deletedFlag: false,
            },
          ],
          selfOrders: [new Types.ObjectId()],
          deletedAt: new Date("2025-01-01"),
          deletedBy: new Types.ObjectId(),
        },
      },
    );

    const stored = await User.findById(userId).lean();
    expect(stored?.googleId).toBe(googleId);
  };

  describe("removed anonymous user routes", () => {
    it("no longer lists users", async () => {
      const app = await getTestApp();
      await createValidUser("listuser");

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/users",
      });

      expect(response.statusCode).toBe(404);
    });

    it("no longer creates users anonymously", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/users",
        payload: multipart({ email: "someone@test.com" }),
        headers: { "content-type": "multipart/form-data" },
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe("GET /api/v1/users/:userId", () => {
    it("returns the signed-in person's full client profile", async () => {
      const app = await getTestApp();
      const user = await createValidUser("getbyid", {
        username: "getbyiduser",
        phoneNumber: "9876543210",
        birthDate: new Date("1990-01-01"),
        gender: "Man",
        nationality: "USA",
        address: validAddress,
        imageUrl: "https://res.cloudinary.com/demo/image/upload/old.jpg",
      });
      await User.updateOne(
        { _id: user._id },
        { $set: { languagePreference: "es" } },
      );

      const response = await app.inject({
        method: "GET",
        url: `/api/v1/users/${user._id}`,
        headers: { authorization: await tokenFor(user) },
      });

      expect(response.statusCode, response.body).toBe(200);
      const body = response.json();
      expect(body._id).toBe(user._id.toString());
      expect(body.languagePreference).toBe("es");
      expect(body.personalDetails.email).toBe("getbyid@test.com");
      expect(body.personalDetails.address).toEqual(
        expect.objectContaining({ country: "USA", postCode: "90001" }),
      );
      expectNoServerOwnedFields(body);
    });

    it("omits the Google identity from the read response", async () => {
      const app = await getTestApp();
      const user = await createValidUser("googleget");
      await seedServerOwnedFields(user._id, "google-subject-read");

      const response = await app.inject({
        method: "GET",
        url: `/api/v1/users/${user._id}`,
        headers: { authorization: await tokenFor(user) },
      });

      expect(response.statusCode, response.body).toBe(200);
      expectNoServerOwnedFields(response.json());
    });

    it("returns the account-status facts without server-owned values", async () => {
      const app = await getTestApp();
      const pendingEmail = "pending-address@test.com";
      const verificationRequestedAt = new Date("2026-03-01T10:00:00.000Z");
      const pendingEmailRequestedAt = new Date("2026-03-02T11:00:00.000Z");
      const privacyAcceptedAt = new Date("2026-02-01T09:00:00.000Z");

      const user = await createValidUser("accountstatus", {
        emailVerified: true,
        password: "hashedpassword",
      });
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            googleId: "google-account-status",
            privacyAcceptedAt,
            pendingEmail,
            pendingEmailRequestedAt,
            verificationRequestedAt,
            verificationToken: "verification-token-value",
            verificationTokenExpires: new Date("2030-01-01"),
            resetPasswordToken: "reset-token-value",
            resetPasswordExpires: new Date("2030-01-01"),
            resetPasswordRequestedAt: new Date("2026-03-03T12:00:00.000Z"),
            pendingEmailToken: "pending-email-token-value",
            pendingEmailExpires: new Date("2030-01-01"),
            refreshSessionVersion: 4,
            marketingConsent: true,
            marketingConsentUpdatedAt: new Date("2026-03-04T13:00:00.000Z"),
          },
        },
      );
      const stored = await User.findById(user._id).lean();

      const response = await app.inject({
        method: "GET",
        url: `/api/v1/users/${user._id}`,
        headers: { authorization: await tokenFor(user) },
      });

      expect(response.statusCode, response.body).toBe(200);
      const body = response.json();
      expect(body.accountStatus).toEqual({
        createdAt: stored?.createdAt?.toISOString(),
        emailVerified: true,
        privacyAcceptedAt: privacyAcceptedAt.toISOString(),
        hasPendingEmailChange: true,
        pendingEmailRequestedAt: pendingEmailRequestedAt.toISOString(),
        verificationRequestedAt: verificationRequestedAt.toISOString(),
        hasPassword: true,
        hasGoogleIdentity: true,
      });

      expectNoServerOwnedFields(body);
      expect(body).not.toHaveProperty("pendingEmail");
      expect(body).not.toHaveProperty("pendingEmailToken");
      expect(body).not.toHaveProperty("pendingEmailExpires");
      expect(body).not.toHaveProperty("pendingEmailRequestedAt");
      expect(body).not.toHaveProperty("verificationRequestedAt");
      expect(body).not.toHaveProperty("verificationTokenExpires");
      expect(body).not.toHaveProperty("resetPasswordExpires");
      expect(body).not.toHaveProperty("resetPasswordRequestedAt");
      expect(body).not.toHaveProperty("privacyAccepted");
      expect(body).not.toHaveProperty("privacyAcceptedAt");
      expect(body).not.toHaveProperty("marketingConsent");
      expect(body).not.toHaveProperty("marketingConsentUpdatedAt");
      expect(body.accountStatus).not.toHaveProperty("pendingEmail");
      expect(body.accountStatus).not.toHaveProperty("googleId");
      expect(body.accountStatus).not.toHaveProperty("password");
      expect(body.accountStatus).not.toHaveProperty("resetPasswordRequestedAt");

      const rawBody = response.body;
      expect(rawBody).not.toContain(pendingEmail);
      expect(rawBody).not.toContain("verification-token-value");
      expect(rawBody).not.toContain("reset-token-value");
      expect(rawBody).not.toContain("pending-email-token-value");
      expect(rawBody).not.toContain("google-account-status");
      expect(rawBody).not.toContain("hashedpassword");
    });

    it("reports absent credential and email-change facts as false or null", async () => {
      const app = await getTestApp();
      const user = await createValidUser("accountstatusempty", {
        password: undefined,
      });
      await User.updateOne(
        { _id: user._id },
        { $unset: { privacyAcceptedAt: 1 } },
      );

      const response = await app.inject({
        method: "GET",
        url: `/api/v1/users/${user._id}`,
        headers: { authorization: await tokenFor(user) },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().accountStatus).toEqual({
        createdAt: expect.any(String),
        emailVerified: false,
        privacyAcceptedAt: null,
        hasPendingEmailChange: false,
        pendingEmailRequestedAt: null,
        verificationRequestedAt: null,
        hasPassword: false,
        hasGoogleIdentity: false,
      });
    });

    it("does not report an expired pending email change", async () => {
      const app = await getTestApp();
      const user = await createValidUser("accountstatusexpired", {
        password: undefined,
      });
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            pendingEmail: "expired-pending@test.com",
            pendingEmailToken: "expired-token",
            pendingEmailExpires: new Date("2020-01-01T00:00:00.000Z"),
            pendingEmailRequestedAt: new Date("2020-01-01T00:00:00.000Z"),
          },
        },
      );

      const response = await app.inject({
        method: "GET",
        url: `/api/v1/users/${user._id}`,
        headers: { authorization: await tokenFor(user) },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().accountStatus).toMatchObject({
        hasPendingEmailChange: false,
        pendingEmailRequestedAt: null,
      });
      expect(response.body).not.toContain("expired-pending@test.com");
      expect(response.body).not.toContain("expired-token");
    });

    it("returns 401 without authentication", async () => {
      const app = await getTestApp();
      const user = await createValidUser("noauthget");

      const response = await app.inject({
        method: "GET",
        url: `/api/v1/users/${user._id}`,
      });

      expect(response.statusCode).toBe(401);
      expect(isProblemDetails(response)).toBe(true);
      expect(detail(response)).toBe("Authentication required");
    });

    it("returns 403 when reading another user's profile", async () => {
      const app = await getTestApp();
      const user = await createValidUser("otherget");
      const actor = await createValidUser("actorget");

      const response = await app.inject({
        method: "GET",
        url: `/api/v1/users/${user._id}`,
        headers: { authorization: await tokenFor(actor) },
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("returns a validation problem for an invalid ID format", async () => {
      const app = await getTestApp();
      const auth = await generateTestToken({
        id: new Types.ObjectId().toString(),
        email: "invalid-id@test.com",
        type: "user",
        role: "Customer",
      });

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/users/invalid-id",
        headers: { authorization: auth },
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect(errorPaths(response)).toContain("userId");
    });

    it("returns 404 for a missing user when the token matches the URL", async () => {
      const app = await getTestApp();
      const fakeId = new Types.ObjectId();
      const auth = await generateTestToken({
        id: fakeId.toString(),
        email: "ghost@test.com",
        type: "user",
        role: "Customer",
      });

      const response = await app.inject({
        method: "GET",
        url: `/api/v1/users/${fakeId}`,
        headers: { authorization: auth },
      });

      expect(response.statusCode).toBe(404);
      expect(isProblemDetails(response)).toBe(true);
      expect(detail(response)).toBe("User not found!");
    });
  });

  describe("PATCH /api/v1/users/:userId", () => {
    it("returns a validation problem for an invalid userId", async () => {
      const app = await getTestApp();
      const auth = await generateTestToken({
        id: new Types.ObjectId().toString(),
        email: "any@test.com",
        type: "user",
        role: "Customer",
      });

      const response = await app.inject({
        method: "PATCH",
        url: "/api/v1/users/invalid-id",
        payload: multipart({ firstName: "Pat" }),
        headers: {
          "content-type": "multipart/form-data",
          authorization: auth,
        },
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect(errorPaths(response)).toContain("userId");
    });

    it("returns 401 when PATCH user without auth", async () => {
      const app = await getTestApp();
      const user = await createValidUser("noauthpatch");

      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/users/${user._id}`,
        payload: multipart({ firstName: "Pat" }),
        headers: { "content-type": "multipart/form-data" },
      });

      expect(response.statusCode).toBe(401);
      expect(isProblemDetails(response)).toBe(true);
      expect(detail(response)).toBe("Authentication required");
    });

    it("returns 403 when the JWT does not match the URL id", async () => {
      const app = await getTestApp();
      const user = await createValidUser("forbiddenpatch");
      const otherUser = await createValidUser("forbiddenpatchother");

      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/users/${user._id}`,
        payload: multipart({ firstName: "Pat" }),
        headers: {
          "content-type": "multipart/form-data",
          authorization: await tokenFor(otherUser),
        },
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("keeps profile field edits natural repeats without a key", async () => {
      const app = await getTestApp();
      const user = await createValidUser("naturalpatch");
      const auth = await tokenFor(user);

      for (let i = 0; i < 2; i += 1) {
        const response = await app.inject({
          method: "PATCH",
          url: `/api/v1/users/${user._id}`,
          payload: multipart({ firstName: "Pat" }),
          headers: {
            "content-type": "multipart/form-data",
            authorization: auth,
          },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json().user.personalDetails.firstName).toBe("Pat");
      }

      const stored = await User.findById(user._id).lean();
      expect(stored?.personalDetails.firstName).toBe("Pat");
    });

    it("returns 404 for a non-existent user when the JWT matches the URL id", async () => {
      const app = await getTestApp();
      const fakeId = new Types.ObjectId();
      const auth = await generateTestToken({
        id: fakeId.toString(),
        email: "ghost@test.com",
        type: "user",
        role: "Customer",
      });

      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/users/${fakeId}`,
        payload: multipart({ firstName: "Pat" }),
        headers: {
          "content-type": "multipart/form-data",
          authorization: auth,
        },
      });

      expect(response.statusCode, response.body).toBe(404);
      expect(isProblemDetails(response)).toBe(true);
      expect(detail(response)).toBe("User not found!");
    });

    it("updates optional profile fields and language without replacing the session", async () => {
      const app = await getTestApp();
      const email = "updateself@test.com";
      const password = "TestPassword123!";
      const user = await User.create({
        personalDetails: {
          email,
          password: await bcrypt.hash(password, 10),
          firstName: "Old",
          username: "oldname",
        },
      });

      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password },
      });
      expect(login.statusCode).toBe(200);
      const accessToken = login.json().accessToken as string;
      const originalRefreshCookie = login.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      )!.value;

      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/users/${user._id}`,
        payload: multipart({
          username: "newname",
          firstName: "New",
          lastName: "Person",
          phoneNumber: "9876543210",
          nationality: "USA",
          gender: "Woman",
          birthDate: "1990-01-01",
          address: JSON.stringify(validAddress),
          languagePreference: "es",
        }),
        headers: {
          "content-type": "multipart/form-data",
          authorization: `Bearer ${accessToken}`,
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      const body = response.json();
      expect(body.message).toBe("User updated successfully!");
      expect(body.accessToken).toBeUndefined();
      expect(body.user.personalDetails.username).toBe("newname");
      expect(body.user.personalDetails.firstName).toBe("New");
      expect(body.user.personalDetails.lastName).toBe("Person");
      expect(body.user.personalDetails.gender).toBe("Woman");
      expect(body.user.personalDetails.address).toEqual(
        expect.objectContaining(validAddress),
      );
      expect(body.user.languagePreference).toBe("es");
      expectNoServerOwnedFields(body.user);
      expect(
        response.cookies.find((cookie) => cookie.name === "refresh_token"),
      ).toBeUndefined();

      const stored = await User.findById(user._id).lean();
      expect(stored?.personalDetails.username).toBe("newname");
      expect(stored?.languagePreference).toBe("es");

      const refresh = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${originalRefreshCookie}` },
      });
      expect(refresh.statusCode).toBe(200);
      expect(refresh.json().user.languagePreference).toBe("es");

      const me = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().user.languagePreference).toBe("es");
    });

    it("omits the Google identity from the update response", async () => {
      const app = await getTestApp();
      const user = await createValidUser("googlepatch");
      await seedServerOwnedFields(user._id, "google-subject-update");

      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/users/${user._id}`,
        payload: multipart({ firstName: "Linked" }),
        headers: {
          "content-type": "multipart/form-data",
          authorization: await tokenFor(user),
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      const body = response.json();
      expectNoServerOwnedFields(body.user);
      expect(body.user.personalDetails.firstName).toBe("Linked");
    });

    it("rejects a googleId in the update body and leaves the link unchanged", async () => {
      const app = await getTestApp();
      const user = await createValidUser("googlereject");
      await User.updateOne(
        { _id: user._id },
        { $set: { googleId: "google-subject-keep" } },
      );

      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/users/${user._id}`,
        payload: multipart({
          firstName: "Changed",
          googleId: "attacker-subject",
        }),
        headers: {
          "content-type": "multipart/form-data",
          authorization: await tokenFor(user),
        },
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect(errorMessages(response).join(" ")).toContain("googleId");

      const stored = await User.findById(user._id).lean();
      expect(stored?.googleId).toBe("google-subject-keep");
      expect(stored?.personalDetails.firstName).toBe("Test");
    });

    it("clears optional fields and the address when they are sent blank", async () => {
      const app = await getTestApp();
      const user = await createValidUser("clearprofile", {
        username: "clearuser",
        firstName: "Clear",
        phoneNumber: "1234567890",
        address: validAddress,
      });
      await User.updateOne(
        { _id: user._id },
        { $set: { languagePreference: "en" } },
      );

      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/users/${user._id}`,
        payload: multipart({
          username: "",
          firstName: "",
          phoneNumber: "",
          birthDate: "",
          gender: "",
          nationality: "",
          address: "",
          languagePreference: "",
        }),
        headers: {
          "content-type": "multipart/form-data",
          authorization: await tokenFor(user),
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      const body = response.json();
      expect(body.user.personalDetails.username).toBeUndefined();
      expect(body.user.personalDetails.firstName).toBeUndefined();
      expect(body.user.personalDetails.phoneNumber).toBeUndefined();
      expect(body.user.personalDetails.address).toBeUndefined();
      expect(body.user.languagePreference).toBeUndefined();

      const stored = await User.findById(user._id).lean();
      expect(stored?.personalDetails.username).toBeUndefined();
      expect(stored?.personalDetails.address).toBeUndefined();
      expect(stored?.languagePreference).toBeUndefined();
    });

    it("rejects password, email, employment identifiers, server-owned fields and unknown keys", async () => {
      const app = await getTestApp();
      const user = await createValidUser("rejectfields");
      const auth = await tokenFor(user);

      for (const field of [
        "password",
        "email",
        "idType",
        "idNumber",
        "imageUrl",
        "emailVerified",
        "verificationToken",
        "refreshSessionVersion",
        "privacyAccepted",
        "privacyAcceptedAt",
        "marketingConsent",
        "marketingConsentUpdatedAt",
        "isAdmin",
      ]) {
        const response = await app.inject({
          method: "PATCH",
          url: `/api/v1/users/${user._id}`,
          payload: multipart({ [field]: "x" }),
          headers: {
            "content-type": "multipart/form-data",
            authorization: auth,
          },
        });

        expect(response.statusCode, `${field}: ${response.body}`).toBe(400);
        expect(isProblemDetails(response)).toBe(true);
      }
    });

    it("rejects an incomplete address", async () => {
      const app = await getTestApp();
      const user = await createValidUser("badaddress");

      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/users/${user._id}`,
        payload: multipart({
          address: JSON.stringify({ country: "USA" }),
        }),
        headers: {
          "content-type": "multipart/form-data",
          authorization: await tokenFor(user),
        },
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect(errorPaths(response)).toContain("address.state");
    });

    it("uploads a replacement photo and deletes the previous asset", async () => {
      const app = await getTestApp();
      uploadFilesCloudinaryMock.mockClear();
      deleteFilesCloudinaryMock.mockClear();
      const previousImageUrl =
        "https://res.cloudinary.com/demo/image/upload/pos/users/previous.jpg";
      const user = await createValidUser("replacephoto", {
        imageUrl: previousImageUrl,
      });

      const form = new FormData();
      form.append("firstName", "Photo");
      form.append(
        "imageUrl",
        new Blob(["image-bytes"], { type: "image/png" }),
        "avatar.png",
      );

      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/users/${user._id}`,
        payload: form,
        headers: {
          "content-type": "multipart/form-data",
          authorization: await tokenFor(user),
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(uploadFilesCloudinaryMock).toHaveBeenCalledTimes(1);
      expect(uploadFilesCloudinaryMock).toHaveBeenCalledWith(
        expect.objectContaining({
          folder: `/users/${user._id}`,
          onlyImages: true,
        }),
      );
      expect(deleteFilesCloudinaryMock).toHaveBeenCalledWith(previousImageUrl);
      expect(response.json().user.personalDetails.imageUrl).toBe(
        "https://res.cloudinary.com/demo/image/upload/new.jpg",
      );

      const stored = await User.findById(user._id).lean();
      expect(stored?.personalDetails.imageUrl).toBe(
        "https://res.cloudinary.com/demo/image/upload/new.jpg",
      );
      expect(stored?.personalDetails.imageSource).toBe("upload");

      const me = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: await tokenFor(user) },
      });
      expect(me.statusCode, me.body).toBe(200);
      expect(me.json().user.imageUrl).toBe(
        "https://res.cloudinary.com/demo/image/upload/new.jpg",
      );
    });
  });

  it("replaces a Google-hosted picture without deleting the provider asset", async () => {
    const app = await getTestApp();
    deleteFilesCloudinaryMock.mockClear();
    const user = await createValidUser("replacegooglephoto", {
      imageUrl: "https://lh3.googleusercontent.com/a/avatar.png",
      imageSource: "google",
    });

    const form = new FormData();
    form.append("firstName", "Photo");
    form.append(
      "imageUrl",
      new Blob(["image-bytes"], { type: "image/png" }),
      "avatar.png",
    );

    const response = await app.inject({
      method: "PATCH",
      url: `/api/v1/users/${user._id}`,
      payload: form,
      headers: {
        "content-type": "multipart/form-data",
        authorization: await tokenFor(user),
      },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(deleteFilesCloudinaryMock).not.toHaveBeenCalled();

    const stored = await User.findById(user._id).lean();
    expect(stored?.personalDetails.imageUrl).toBe(
      "https://res.cloudinary.com/demo/image/upload/new.jpg",
    );
    expect(stored?.personalDetails.imageSource).toBe("upload");
  });

  describe("DELETE /api/v1/users/:userId/image", () => {
    it("requires a key and replays the removal on same-key retry", async () => {
      const app = await getTestApp();
      deleteFilesCloudinaryMock.mockClear();
      const imageUrl =
        "https://res.cloudinary.com/demo/image/upload/pos/users/replay-remove.jpg";
      const user = await createValidUser("removephotoretry", { imageUrl });
      const auth = await tokenFor(user);
      const readState = async () => {
        const stored = await User.findById(user._id).lean();
        return {
          imageUrl: stored?.personalDetails.imageUrl ?? null,
          imageSource: stored?.personalDetails.imageSource ?? null,
          deletes: deleteFilesCloudinaryMock.mock.calls.length,
        };
      };

      const { first, retry } = await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "DELETE",
          url: `/api/v1/users/${user._id}/image`,
          authorization: auth,
        },
        key: "user-image-delete-retry",
        expectedStatus: 200,
        readState,
      });

      expect(first.json().user.personalDetails.imageUrl).toBeUndefined();
      expect(retry.body).toBe(first.body);
      expect(deleteFilesCloudinaryMock).toHaveBeenCalledTimes(1);
    });

    it("deletes the stored asset and clears the image URL", async () => {
      const app = await getTestApp();
      deleteFilesCloudinaryMock.mockClear();
      const imageUrl =
        "https://res.cloudinary.com/demo/image/upload/pos/users/remove-me.jpg";
      const user = await createValidUser("removephoto", { imageUrl });

      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/users/${user._id}/image`,
        headers: testRequestHeaders("DELETE", await tokenFor(user)),
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(deleteFilesCloudinaryMock).toHaveBeenCalledWith(imageUrl);
      expect(response.json().user.personalDetails.imageUrl).toBeUndefined();

      const stored = await User.findById(user._id).lean();
      expect(stored?.personalDetails.imageUrl).toBeUndefined();
      expect(stored?.personalDetails.imageSource).toBe("removed");

      const me = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: await tokenFor(user) },
      });
      expect(me.statusCode, me.body).toBe(200);
      expect(me.json().user.imageUrl).toBeUndefined();
    });

    it("clears a Google-hosted picture without deleting the provider asset", async () => {
      const app = await getTestApp();
      deleteFilesCloudinaryMock.mockClear();
      const imageUrl = "https://lh3.googleusercontent.com/a/avatar.png";
      const user = await createValidUser("removegooglephoto", {
        imageUrl,
        imageSource: "google",
      });

      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/users/${user._id}/image`,
        headers: testRequestHeaders("DELETE", await tokenFor(user)),
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(deleteFilesCloudinaryMock).not.toHaveBeenCalled();
      expect(response.json().user.personalDetails.imageUrl).toBeUndefined();

      const stored = await User.findById(user._id).lean();
      expect(stored?.personalDetails.imageUrl).toBeUndefined();
      expect(stored?.personalDetails.imageSource).toBe("removed");
    });

    it("records removal for a legacy Google URL without deleting it", async () => {
      const app = await getTestApp();
      deleteFilesCloudinaryMock.mockClear();
      const user = await createValidUser("removelegacygooglephoto", {
        imageUrl: "https://lh3.googleusercontent.com/a/legacy-avatar.png",
      });

      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/users/${user._id}/image`,
        headers: testRequestHeaders("DELETE", await tokenFor(user)),
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(deleteFilesCloudinaryMock).not.toHaveBeenCalled();

      const stored = await User.findById(user._id).lean();
      expect(stored?.personalDetails.imageUrl).toBeUndefined();
      expect(stored?.personalDetails.imageSource).toBe("removed");
    });

    it("leaves a never-set avatar provider-fillable", async () => {
      const app = await getTestApp();
      const user = await createValidUser("removenophoto");

      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/users/${user._id}/image`,
        headers: testRequestHeaders("DELETE", await tokenFor(user)),
      });

      expect(response.statusCode, response.body).toBe(200);
      const stored = await User.findById(user._id).lean();
      expect(stored?.personalDetails.imageUrl).toBeUndefined();
      expect(stored?.personalDetails.imageSource).toBeUndefined();
    });

    it("leaves the stored image unchanged when remote deletion fails", async () => {
      const app = await getTestApp();
      const imageUrl =
        "https://res.cloudinary.com/demo/image/upload/pos/users/still-here.jpg";
      const user = await createValidUser("removephotofail", { imageUrl });
      deleteFilesCloudinaryMock.mockResolvedValueOnce(
        "DeleteCloudinaryImage failed!",
      );

      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/users/${user._id}/image`,
        headers: testRequestHeaders("DELETE", await tokenFor(user)),
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(isProblemDetails(response)).toBe(true);

      const stored = await User.findById(user._id).lean();
      expect(stored?.personalDetails.imageUrl).toBe(imageUrl);
    });

    it("returns 401 without authentication", async () => {
      const app = await getTestApp();
      const user = await createValidUser("removephotoanonymous");

      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/users/${user._id}/image`,
        headers: testRequestHeaders("DELETE"),
      });

      expect(response.statusCode).toBe(401);
    });

    it("returns 403 when the JWT does not match the URL id", async () => {
      const app = await getTestApp();
      const actor = await createValidUser("removephotoactor");
      const target = await createValidUser("removephototarget", {
        imageUrl: "https://res.cloudinary.com/demo/image/upload/target.jpg",
      });

      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/users/${target._id}/image`,
        headers: testRequestHeaders("DELETE", await tokenFor(actor)),
      });

      expect(response.statusCode).toBe(403);

      const stored = await User.findById(target._id).lean();
      expect(stored?.personalDetails.imageUrl).toBe(
        "https://res.cloudinary.com/demo/image/upload/target.jpg",
      );
    });
  });

  /**
   * Account deletion is retired until build-order row 11.5 owns the pending
   * deletion lifecycle, owned-Business resolution, reactivation, and grace
   * window. No caller may reach a deletion route in the meantime.
   */
  describe("removed account deletion route", () => {
    it("does not register DELETE for an anonymous caller", async () => {
      const app = await getTestApp();
      const user = await createValidUser("delete-anonymous");

      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/users/${user._id}`,
      });

      expect(response.statusCode).toBe(404);

      const persisted = await User.findById(user._id).lean();
      expect(persisted).toBeTruthy();
    });

    it("does not let a signed-in User delete another account", async () => {
      const app = await getTestApp();
      const actor = await createValidUser("delete-actor");
      const target = await createValidUser("delete-target");

      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/users/${target._id}`,
        headers: { authorization: await tokenFor(actor) },
      });

      expect(response.statusCode).toBe(404);

      const persisted = await User.findById(target._id).lean();
      expect(persisted).toBeTruthy();
      expect(persisted?.deleted).not.toBe(true);
    });
  });
});
