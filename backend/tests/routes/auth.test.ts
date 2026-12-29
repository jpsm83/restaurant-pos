/**
 * Auth Routes Tests - Phase 1 Module 1
 * Tests for authentication endpoints
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import bcrypt from "bcrypt";
import type { FastifyInstance } from "fastify";
import { getTestApp } from "../setup.ts";
import { testRequestHeaders } from "../helpers/idempotency.ts";
import User from "../../src/models/user.ts";
import Business from "../../src/models/business.ts";
import Company from "../../src/models/company.ts";
import Employee from "../../src/models/employee.ts";
import RefreshSession from "../../src/models/refreshSession.ts";
import { markAsDeletedById } from "../../src/models/softDelete.ts";
import { AUTH_CONFIG } from "../../src/auth/config.ts";
import ownerCompanyCreation from "../../src/owners/ownerCompanyCreation.ts";
import {
  createTestBusiness,
  createTestEmployeeMembership,
  createTestSchedule,
  fakeScheduleEntry,
} from "../helpers/fixtures.ts";

function accessTokenLifetimeSeconds(token: string): number {
  const payload = accessTokenClaims(token);
  return payload.exp - payload.iat;
}

function accessTokenSessionId(token: string): string | undefined {
  return accessTokenClaims(token).sessionId;
}

function accessTokenClaims(token: string): {
  iat: number;
  exp: number;
  sessionId?: string;
} {
  return JSON.parse(
    Buffer.from(token.split(".")[1], "base64url").toString(),
  ) as { iat: number; exp: number; sessionId?: string };
}

describe("Auth Routes", () => {
  const testPassword = "TestPassword123!";
  let hashedPassword: string;

  beforeEach(async () => {
    hashedPassword = await bcrypt.hash(testPassword, 10);
  });

  async function createOwnerVenue(email: string, username: string) {
    const user = await User.create({
      personalDetails: {
        email,
        password: hashedPassword,
        firstName: "Owner",
        lastName: "Venue",
        username,
      },
    });
    const venue = await ownerCompanyCreation({
      userId: user._id,
      business: {
        _id: new Types.ObjectId(),
        tradeName: `${username} Venue`,
        currencyTrade: "USD",
        country: "USA",
      },
    });
    return { user, venue };
  }

  describe("POST /api/v1/auth/login", () => {
    it("logs in user with valid credentials", async () => {
      const app = await getTestApp();

      await User.create({
        personalDetails: {
          email: "user@test.com",
          password: hashedPassword,
          firstName: "Test",
          lastName: "User",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID123456",
          idType: "Passport",
          username: "testuser",
        },
        allUserRoles: ["Customer"],
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "user@test.com", password: testPassword },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.accessToken).toBeDefined();
      expect(body.user.type).toBe("user");
    });

    it("reports a linked Google identity in a password login session", async () => {
      const app = await getTestApp();

      await User.create({
        googleId: "linked-google-subject",
        personalDetails: {
          email: "mixed@test.com",
          password: hashedPassword,
          emailVerified: true,
        },
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "mixed@test.com", password: testPassword },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().user.hasGoogleIdentity).toBe(true);
      expect(response.json().user.hasPassword).toBe(true);
    });

    it("returns 401 for invalid credentials", async () => {
      const app = await getTestApp();

      await User.create({
        personalDetails: {
          email: "user2@test.com",
          password: hashedPassword,
          firstName: "Test",
          lastName: "User",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID123457",
          idType: "Passport",
          username: "testuser2",
        },
        allUserRoles: ["Customer"],
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "user2@test.com", password: "wrongpassword" },
      });

      expect(response.statusCode).toBe(401);
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/unauthorized");
      expect(body.detail).toBe("Invalid credentials");
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
    });

    it("returns 400 for missing email/password", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: {},
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/validation");
      expect(body.detail).toBe("Request body is invalid");
      expect(body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "email" }),
          expect.objectContaining({ path: "password" }),
        ]),
      );
    });

    it("returns 401 for non-existent user", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "nonexistent@test.com", password: testPassword },
      });

      expect(response.statusCode).toBe(401);
    });

    it("returns 401 when credentials belong to a soft-deleted user", async () => {
      const app = await getTestApp();

      await User.create({
        deleted: true,
        deletedAt: new Date(),
        personalDetails: {
          email: "deleted-user@test.com",
          password: hashedPassword,
          firstName: "Deleted",
          lastName: "User",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-DELETED",
          idType: "Passport",
          username: "deleteduser",
        },
        allUserRoles: ["Customer"],
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "deleted-user@test.com", password: testPassword },
      });

      expect(response.statusCode).toBe(401);
      expect(response.json().detail).toBe("Invalid credentials");
    });

    it("does not grant staff sign-in for a soft-deleted employee membership", async () => {
      const app = await getTestApp();
      const user = await User.create({
        personalDetails: {
          email: "staff-removed@test.com",
          password: hashedPassword,
          firstName: "Staff",
          lastName: "Removed",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-STAFF-REMOVED",
          idType: "Passport",
          username: "staffremoved",
        },
      });
      const business = await createTestBusiness({
        tradeName: "Staff Venue",
        legalName: "Staff Venue Legal",
        email: "staff-venue@test.com",
        taxNumber: "TAX-STAFF-VENUE",
        phoneNumber: "1234567890",
        currencyTrade: "USD",
        address: {
          country: "USA",
          state: "CA",
          city: "LA",
          street: "Main St",
          buildingNumber: "123",
          postCode: "90001",
        },
      });
      const employee = await Employee.create({
        businessId: business._id,
        userId: user._id,
        taxNumber: "EMP-STAFF-REMOVED",
        joinDate: new Date(),
        vacationDaysPerYear: 20,
        vacationDaysLeft: 20,
        allEmployeeRoles: ["Manager"],
        currentShiftRole: "Manager",
        onDuty: false,
        active: true,
      });
      const before = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "staff-removed@test.com", password: testPassword },
      });
      expect(before.statusCode).toBe(200);
      expect(before.json().user.canLogAsEmployee).toBe(true);

      await Employee.updateOne(
        { _id: employee._id },
        { $set: { deleted: true, deletedAt: new Date() } },
      );

      const after = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "staff-removed@test.com", password: testPassword },
      });
      expect(after.statusCode).toBe(200);
      expect(after.json().user.canLogAsEmployee).toBeUndefined();
    });

    it.each(["Suspended", "Terminated"])(
      "does not grant staff sign-in for a %s membership",
      async (employmentStatus) => {
        const app = await getTestApp();
        const email = `staff-${employmentStatus.replace(/\s/g, "")}@test.com`;
        const user = await User.create({
          personalDetails: {
            email,
            password: hashedPassword,
            firstName: "Status",
            lastName: employmentStatus,
            username: `staff${employmentStatus.replace(/\s/g, "")}`,
          },
        });
        const business = await createTestBusiness({
          tradeName: `Status Venue ${employmentStatus}`,
          currencyTrade: "USD",
        });
        await createTestEmployeeMembership({
          businessId: business._id,
          userId: user._id,
          roles: ["Manager"],
          employmentStatus,
        });

        const response = await app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          payload: { email, password: testPassword },
        });

        expect(response.statusCode).toBe(200);
        expect(response.json().user.canLogAsEmployee).toBeUndefined();
      },
    );

    it.each([
      "Active",
      "Seasonal",
      "Medical absence",
      "Parental leave",
      "Unpaid leave",
    ])("grants staff sign-in for a %s membership", async (employmentStatus) => {
      const app = await getTestApp();
      const email = `staff-leave-${employmentStatus.replace(/\s/g, "")}@test.com`;
      const user = await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Status",
          lastName: employmentStatus,
          username: `staffleave${employmentStatus.replace(/\s/g, "")}`,
        },
      });
      const business = await createTestBusiness({
        tradeName: `Leave Venue ${employmentStatus}`,
        currencyTrade: "USD",
      });
      await createTestEmployeeMembership({
        businessId: business._id,
        userId: user._id,
        roles: ["Manager"],
        employmentStatus,
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().user.canLogAsEmployee).toBe(true);
    });
  });

  describe("POST /api/v1/auth/logout", () => {
    it("clears session and returns success", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/logout",
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("application/json");
      const body = JSON.parse(response.body);
      expect(body.message).toBe("Logged out successfully");
      expect(
        response.cookies.find((cookie) => cookie.name === "refresh_token")
          ?.value,
      ).toBe("");
    });

    it("ignores a body and stays without a request DTO", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/logout",
        payload: { paymentId: "pay-1" },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().message).toBe("Logged out successfully");
    });

    it("revokes the presented refresh session, clears the refresh cookie, and returns the success message", async () => {
      const app = await getTestApp();
      const email = "logout-one-session@test.com";
      await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Logout",
          lastName: "One",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-LOGOUT-ONE",
          idType: "Passport",
          username: "logoutone",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      expect(loginRes.statusCode).toBe(200);
      const refreshCookie = loginRes.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(refreshCookie?.value).toBeTruthy();

      const logoutRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/logout",
        headers: { cookie: `refresh_token=${refreshCookie!.value}` },
      });

      expect(logoutRes.statusCode).toBe(200);
      expect(logoutRes.headers["content-type"]).toContain("application/json");
      expect(logoutRes.json()).toEqual({ message: "Logged out successfully" });
      expect(
        logoutRes.cookies.find((cookie) => cookie.name === "refresh_token")
          ?.value,
      ).toBe("");

      const refreshRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${refreshCookie!.value}` },
      });

      expect(refreshRes.statusCode).toBe(401);
      expect(refreshRes.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(refreshRes.json().detail).toBe("Invalid or expired refresh token");
      expect(refreshRes.json().accessToken).toBeUndefined();
      expect(
        refreshRes.cookies.find((cookie) => cookie.name === "refresh_token")
          ?.value,
      ).toBe("");
    });

    it("leaves the account generation unchanged", async () => {
      const app = await getTestApp();
      const email = "logout-generation@test.com";
      const user = await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Logout",
          lastName: "Generation",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-LOGOUT-GEN",
          idType: "Passport",
          username: "logoutgen",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      const refreshCookie = loginRes.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(refreshCookie?.value).toBeTruthy();

      const logoutRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/logout",
        headers: { cookie: `refresh_token=${refreshCookie!.value}` },
      });
      expect(logoutRes.statusCode).toBe(200);

      const stored = await User.findById(user._id).select("refreshSessionVersion");
      expect(stored?.refreshSessionVersion ?? 0).toBe(0);
    });

    it("leaves the other user session able to refresh and call current-user", async () => {
      const app = await getTestApp();
      const email = "logout-peer-user@test.com";
      const user = await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Logout",
          lastName: "Peer",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-LOGOUT-PEER",
          idType: "Passport",
          username: "logoutpeer",
        },
      });

      const first = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      const second = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      const firstCookie = first.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      const secondCookie = second.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(firstCookie?.value).toBeTruthy();
      expect(secondCookie?.value).toBeTruthy();
      expect(secondCookie!.value).not.toBe(firstCookie!.value);

      for (const cookie of [firstCookie!, secondCookie!]) {
        const beforeLogout = await app.inject({
          method: "POST",
          url: "/api/v1/auth/refresh",
          headers: { cookie: `refresh_token=${cookie.value}` },
        });
        expect(beforeLogout.statusCode).toBe(200);
        expect(beforeLogout.headers["content-type"]).toContain("application/json");
        expect(typeof beforeLogout.json().accessToken).toBe("string");
      }

      const logoutRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/logout",
        headers: { cookie: `refresh_token=${firstCookie!.value}` },
      });
      expect(logoutRes.statusCode).toBe(200);
      expect(logoutRes.headers["content-type"]).toContain("application/json");
      expect(logoutRes.json()).toEqual({ message: "Logged out successfully" });

      const signedOut = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${firstCookie!.value}` },
      });
      expect(signedOut.statusCode).toBe(401);
      expect(signedOut.json().accessToken).toBeUndefined();

      const stillIn = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${secondCookie!.value}` },
      });
      expect(stillIn.statusCode).toBe(200);
      expect(stillIn.headers["content-type"]).toContain("application/json");
      const stillInBody = stillIn.json();
      expect(typeof stillInBody.accessToken).toBe("string");
      expect(stillInBody.user.id).toBe(String(user._id));
      expect(stillInBody.user.sessionId).toBeUndefined();

      const currentUser = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${stillInBody.accessToken}` },
      });
      expect(currentUser.statusCode).toBe(200);
      expect(currentUser.headers["content-type"]).toContain("application/json");
      expect(currentUser.json().user.id).toBe(String(user._id));
      expect(currentUser.json().user.sessionId).toBeUndefined();

      const stored = await User.findById(user._id).select("refreshSessionVersion");
      expect(stored?.refreshSessionVersion ?? 0).toBe(0);
    });

    it("refuses the signed-out session's access token and still accepts the peer session", async () => {
      const app = await getTestApp();
      const email = "logout-access-peer@test.com";
      await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Logout",
          lastName: "Access",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-LOGOUT-ACCESS",
          idType: "Passport",
          username: "logoutaccess",
        },
      });

      const first = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      const second = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      const firstToken = first.json().accessToken as string;
      const secondToken = second.json().accessToken as string;
      const firstCookie = first.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(firstCookie?.value).toBeTruthy();

      const logoutRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/logout",
        headers: { cookie: `refresh_token=${firstCookie!.value}` },
      });
      expect(logoutRes.statusCode).toBe(200);

      const signedOut = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${firstToken}` },
      });
      expect(signedOut.statusCode).toBe(401);
      expect(signedOut.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(signedOut.json().detail).toBe("Invalid or expired access token");

      const stillIn = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${secondToken}` },
      });
      expect(stillIn.statusCode).toBe(200);
      expect(stillIn.headers["content-type"]).toContain("application/json");
      expect(stillIn.json().user.sessionId).toBeUndefined();
    });

    it("refuses a revoked access token on a protected route, resend-confirmation, and set-mode", async () => {
      const app = await getTestApp();
      const email = "logout-access-routes@test.com";
      await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          emailVerified: true,
          firstName: "Logout",
          lastName: "Routes",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-LOGOUT-ROUTES",
          idType: "Passport",
          username: "logoutroutes",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      expect(loginRes.statusCode).toBe(200);
      const accessToken = loginRes.json().accessToken as string;
      const refreshCookie = loginRes.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(refreshCookie?.value).toBeTruthy();

      const before = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "customer" },
      });
      expect(before.statusCode).toBe(200);

      const logoutRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/logout",
        headers: { cookie: `refresh_token=${refreshCookie!.value}` },
      });
      expect(logoutRes.statusCode).toBe(200);

      const authorization = { authorization: `Bearer ${accessToken}` };
      const protectedRead = await app.inject({
        method: "GET",
        url: "/api/v1/owners/portfolio",
        headers: authorization,
      });
      const resend = await app.inject({
        method: "POST",
        url: "/api/v1/auth/resend-email-confirmation",
        headers: authorization,
      });
      const setMode = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: authorization,
        payload: { mode: "customer" },
      });

      for (const response of [protectedRead, resend, setMode]) {
        expect(response.statusCode).toBe(401);
        expect(response.headers["content-type"]).toContain(
          "application/problem+json",
        );
        expect(response.json().detail).toBe("Invalid or expired access token");
      }
    });

    it("leaves the other user session able to refresh and call current-user", async () => {
      const app = await getTestApp();
      const email = "logout-peer-user@test.com";
      const user = await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Logout",
          lastName: "Peer",
          username: "logoutpeer",
        },
      });

      const first = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      const second = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      const firstCookie = first.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      const secondCookie = second.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(firstCookie?.value).toBeTruthy();
      expect(secondCookie?.value).toBeTruthy();
      expect(secondCookie!.value).not.toBe(firstCookie!.value);

      for (const cookie of [firstCookie!, secondCookie!]) {
        const beforeLogout = await app.inject({
          method: "POST",
          url: "/api/v1/auth/refresh",
          headers: { cookie: `refresh_token=${cookie.value}` },
        });
        expect(beforeLogout.statusCode).toBe(200);
        expect(beforeLogout.headers["content-type"]).toContain("application/json");
        expect(typeof beforeLogout.json().accessToken).toBe("string");
      }

      const logoutRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/logout",
        headers: { cookie: `refresh_token=${secondCookie!.value}` },
      });
      expect(logoutRes.statusCode).toBe(200);
      expect(logoutRes.headers["content-type"]).toContain("application/json");
      expect(logoutRes.json()).toEqual({ message: "Logged out successfully" });
      expect(
        logoutRes.cookies.find((cookie) => cookie.name === "refresh_token")
          ?.value,
      ).toBe("");

      const signedOut = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${secondCookie!.value}` },
      });
      expect(signedOut.statusCode).toBe(401);
      expect(signedOut.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(signedOut.json().detail).toBe("Invalid or expired refresh token");
      expect(signedOut.json().accessToken).toBeUndefined();

      const stillIn = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${firstCookie!.value}` },
      });
      expect(stillIn.statusCode).toBe(200);
      expect(stillIn.headers["content-type"]).toContain("application/json");
      const stillInBody = stillIn.json();
      expect(typeof stillInBody.accessToken).toBe("string");
      expect(stillInBody.user.id).toBe(String(user._id));
      expect(stillInBody.user.type).toBe("user");
      expect(stillInBody.user.sessionId).toBeUndefined();

      const currentUser = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${stillInBody.accessToken}` },
      });
      expect(currentUser.statusCode).toBe(200);
      expect(currentUser.headers["content-type"]).toContain("application/json");
      expect(currentUser.json().user.id).toBe(String(user._id));
      expect(currentUser.json().user.type).toBe("user");

      const stored = await User.findById(user._id).select(
        "refreshSessionVersion",
      );
      expect(stored?.refreshSessionVersion ?? 0).toBe(0);
    });
  });

  describe("POST /api/v1/auth/refresh", () => {
    it("returns 401 when no refresh token", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/unauthorized");
      expect(body.detail).toBe("No refresh token provided");
      expect(
        response.cookies.find((cookie) => cookie.name === "refresh_token")
          ?.value,
      ).toBe("");
    });

    it("does not treat a body as a validation problem when the cookie is missing", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        payload: { paymentId: "pay-1" },
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/unauthorized");
      expect(body.detail).toBe("No refresh token provided");
    });

    it("returns 401 for invalid refresh token", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        cookies: { refresh_token: "invalid-token" },
      });

      expect(response.statusCode).toBe(401);
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/unauthorized");
      expect(body.detail).toBe("Invalid or expired refresh token");
      expect(
        response.cookies.find((cookie) => cookie.name === "refresh_token")
          ?.value,
      ).toBe("");
    });

    it("returns 200 with new access token when refresh cookie matches session version", async () => {
      const app = await getTestApp();

      await User.create({
        personalDetails: {
          email: "refresh-ok-user@test.com",
          password: hashedPassword,
          firstName: "Refresh",
          lastName: "Ok",
          username: "refreshok",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "refresh-ok-user@test.com", password: testPassword },
      });
      expect(loginRes.statusCode).toBe(200);

      const setCookie = loginRes.headers["set-cookie"];
      const lines = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
      const refreshLine = lines.find((l) => l.startsWith("refresh_token="));
      expect(refreshLine).toBeDefined();
      const prefix = "refresh_token=";
      const afterPrefix = refreshLine!.slice(prefix.length);
      const semi = afterPrefix.indexOf(";");
      const refreshVal =
        semi >= 0 ? afterPrefix.slice(0, semi) : afterPrefix;

      const refreshRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${refreshVal}` },
      });

      expect(refreshRes.statusCode).toBe(200);
      const body = JSON.parse(refreshRes.body);
      expect(body.accessToken).toBeDefined();
      expect(body.user?.type).toBe("user");
      expect(body.user.sessionId).toBeUndefined();
      expect(body.refreshToken).toBeUndefined();
      expect(
        refreshRes.cookies.find((cookie) => cookie.name === "refresh_token"),
      ).toBeUndefined();
    });

    it("returns 401 after a logged-in user account is soft-deleted", async () => {
      const app = await getTestApp();

      const user = await User.create({
        personalDetails: {
          email: "refresh-soft-delete@test.com",
          password: hashedPassword,
          firstName: "Refresh",
          lastName: "Deleted",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-REFRESH-DELETED",
          idType: "Passport",
          username: "refreshdeleted",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "refresh-soft-delete@test.com", password: testPassword },
      });
      expect(loginRes.statusCode).toBe(200);

      const setCookie = loginRes.headers["set-cookie"];
      const lines = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
      const refreshLine = lines.find((l) => l.startsWith("refresh_token="));
      expect(refreshLine).toBeDefined();
      const prefix = "refresh_token=";
      const afterPrefix = refreshLine!.slice(prefix.length);
      const semi = afterPrefix.indexOf(";");
      const refreshVal = semi >= 0 ? afterPrefix.slice(0, semi) : afterPrefix;

      await User.updateOne(
        { _id: user._id },
        { $set: { deleted: true, deletedAt: new Date() } },
      );

      const refreshRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${refreshVal}` },
      });

      expect(refreshRes.statusCode).toBe(401);
      expect(refreshRes.json().detail).toBe("User not found");
    });
  });

  describe("refresh session issuance", () => {
    it("returns an access token and a refresh cookie that can be exchanged until that session is revoked", async () => {
      const app = await getTestApp();
      const email = "refresh-session@test.com";
      const user = await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Refresh",
          lastName: "Session",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-REFRESH-SESSION",
          idType: "Passport",
          username: "refreshsession",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });

      expect(loginRes.statusCode).toBe(200);
      expect(loginRes.headers["content-type"]).toContain("application/json");
      const loginBody = loginRes.json();
      expect(typeof loginBody.accessToken).toBe("string");
      expect(accessTokenLifetimeSeconds(loginBody.accessToken)).toBe(15 * 60);
      expect(loginBody.user.sessionId).toBeUndefined();
      expect(loginBody.refreshToken).toBeUndefined();

      const refreshCookie = loginRes.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(refreshCookie).toBeDefined();
      expect(refreshCookie!.httpOnly).toBe(true);
      expect(refreshCookie!.sameSite?.toLowerCase()).toBe("lax");
      expect(refreshCookie!.path).toBe("/");
      expect(refreshCookie!.maxAge).toBe(60 * 60 * 24 * 7);
      expect(refreshCookie!.secure).toBeFalsy();
      expect(loginRes.body).not.toContain(refreshCookie!.value);

      const refreshRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${refreshCookie!.value}` },
      });

      expect(refreshRes.statusCode).toBe(200);
      expect(refreshRes.headers["content-type"]).toContain("application/json");
      const refreshBody = refreshRes.json();
      expect(typeof refreshBody.accessToken).toBe("string");
      expect(accessTokenLifetimeSeconds(refreshBody.accessToken)).toBe(15 * 60);
      expect(refreshBody.user.sessionId).toBeUndefined();
      expect(refreshBody.user.type).toBe("user");
      expect(refreshBody.refreshToken).toBeUndefined();
      expect(refreshRes.body).not.toContain(refreshCookie!.value);
      expect(
        refreshRes.cookies.find((cookie) => cookie.name === "refresh_token"),
      ).toBeUndefined();

      const sessionRead = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${refreshBody.accessToken}` },
      });
      expect(sessionRead.statusCode).toBe(200);
      expect(sessionRead.json().user.sessionId).toBeUndefined();
      expect(sessionRead.json().user.type).toBe("user");

      const stored = await RefreshSession.findOne({
        accountId: user._id,
        accountType: "user",
      });
      expect(stored).not.toBeNull();
      expect(accessTokenSessionId(loginBody.accessToken)).toEqual(
        expect.any(String),
      );
      expect(accessTokenSessionId(refreshBody.accessToken)).toBe(
        accessTokenSessionId(loginBody.accessToken),
      );
      stored!.revoked = true;
      await stored!.save();

      const revoked = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${refreshCookie!.value}` },
      });

      expect(revoked.statusCode).toBe(401);
      expect(revoked.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(revoked.json().detail).toBe("Invalid or expired refresh token");
      const cleared = revoked.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(cleared).toBeDefined();
      expect(cleared!.value).toBe("");
    });

    it("returns the current failure and creates no refresh session for a wrong password", async () => {
      const app = await getTestApp();
      await User.create({
        personalDetails: {
          email: "wrong-password@test.com",
          password: hashedPassword,
          firstName: "Wrong",
          lastName: "Password",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-WRONG-PASSWORD",
          idType: "Passport",
          username: "wrongpassword",
        },
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "wrong-password@test.com", password: "not-the-password" },
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(response.json().detail).toBe("Invalid credentials");
      expect(response.json().accessToken).toBeUndefined();
      expect(
        response.cookies.find((cookie) => cookie.name === "refresh_token"),
      ).toBeUndefined();
      expect(await RefreshSession.countDocuments()).toBe(0);
    });

    it("keeps both refresh cookies live after a second sign-in", async () => {
      const app = await getTestApp();
      const email = "two-sessions@test.com";
      await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Two",
          lastName: "Sessions",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-TWO-SESSIONS",
          idType: "Passport",
          username: "twosessions",
        },
      });

      const first = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      const second = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      const firstCookie = first.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      const secondCookie = second.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(firstCookie?.value).toBeTruthy();
      expect(secondCookie?.value).toBeTruthy();
      expect(secondCookie!.value).not.toBe(firstCookie!.value);
      expect(await RefreshSession.countDocuments()).toBe(2);

      for (const cookie of [firstCookie!, secondCookie!]) {
        const refreshRes = await app.inject({
          method: "POST",
          url: "/api/v1/auth/refresh",
          headers: { cookie: `refresh_token=${cookie.value}` },
        });
        expect(refreshRes.statusCode).toBe(200);
        expect(refreshRes.json().accessToken).toEqual(expect.any(String));
        expect(refreshRes.json().user.sessionId).toBeUndefined();
      }
    });

    it("refuses an unknown refresh session and clears the cookie", async () => {
      const app = await getTestApp();
      const email = "unknown-session@test.com";
      const user = await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Unknown",
          lastName: "Session",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-UNKNOWN-SESSION",
          idType: "Passport",
          username: "unknownsession",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      const refreshCookie = loginRes.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(refreshCookie?.value).toBeTruthy();
      await RefreshSession.deleteMany({ accountId: user._id });

      const refreshRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${refreshCookie!.value}` },
      });

      expect(refreshRes.statusCode).toBe(401);
      expect(refreshRes.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(refreshRes.json().detail).toBe("Invalid or expired refresh token");
      expect(
        refreshRes.cookies.find((cookie) => cookie.name === "refresh_token")
          ?.value,
      ).toBe("");
    });

    it("refuses an expired refresh session and clears the cookie", async () => {
      const app = await getTestApp();
      const email = "expired-session@test.com";
      const user = await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Expired",
          lastName: "Session",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-EXPIRED-SESSION",
          idType: "Passport",
          username: "expiredsession",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      const refreshCookie = loginRes.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(refreshCookie?.value).toBeTruthy();
      await RefreshSession.updateOne(
        { accountId: user._id },
        { $set: { expiresAt: new Date(Date.now() - 1000) } },
      );

      const refreshRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${refreshCookie!.value}` },
      });

      expect(refreshRes.statusCode).toBe(401);
      expect(refreshRes.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(refreshRes.json().detail).toBe("Invalid or expired refresh token");
      expect(
        refreshRes.cookies.find((cookie) => cookie.name === "refresh_token")
          ?.value,
      ).toBe("");
    });
  });

  describe("sign-in refresh session replacement", () => {
    function refreshCookieFrom(response: {
      cookies: Array<{ name: string; value: string }>;
    }): string {
      const cookie = response.cookies.find(
        (candidate) => candidate.name === "refresh_token",
      );
      if (!cookie?.value) throw new Error("no refresh cookie on response");
      return cookie.value;
    }

    async function createCustomer(email: string) {
      return User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Session",
          lastName: "Person",
        },
      });
    }

    async function login(email: string, presentedCookie?: string) {
      return getTestApp().then((app) =>
        app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          payload: { email, password: testPassword },
          ...(presentedCookie
            ? { headers: { cookie: `refresh_token=${presentedCookie}` } }
            : {}),
        }),
      );
    }

    it("replaces the presented session when another User signs in", async () => {
      const app = await getTestApp();
      await createCustomer("presenter@test.com");
      await createCustomer("replacement@test.com");

      const first = await login("presenter@test.com");
      expect(first.statusCode).toBe(200);
      const presentedCookie = refreshCookieFrom(first);
      const presentedAccessToken = first.json().accessToken as string;

      const replacement = await login(
        "replacement@test.com",
        presentedCookie,
      );
      expect(replacement.statusCode).toBe(200);
      expect(replacement.json().user.email).toBe("replacement@test.com");
      const replacementCookie = refreshCookieFrom(replacement);
      expect(replacementCookie).not.toBe(presentedCookie);

      const oldRefresh = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${presentedCookie}` },
      });
      expect(oldRefresh.statusCode).toBe(401);
      expect(oldRefresh.json().detail).toBe(
        "Invalid or expired refresh token",
      );

      const oldAccess = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${presentedAccessToken}` },
      });
      expect(oldAccess.statusCode).toBe(401);
      expect(oldAccess.json().detail).toBe("Invalid or expired access token");

      const newRefresh = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${replacementCookie}` },
      });
      expect(newRefresh.statusCode).toBe(200);
    });

    it("revokes nothing when password verification fails", async () => {
      const app = await getTestApp();
      await createCustomer("failed-presenter@test.com");
      await createCustomer("wrong-password-signin@test.com");

      const first = await login("failed-presenter@test.com");
      const presentedCookie = refreshCookieFrom(first);
      const presentedAccessToken = first.json().accessToken as string;

      const failed = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: {
          email: "wrong-password-signin@test.com",
          password: "not-the-password",
        },
        headers: { cookie: `refresh_token=${presentedCookie}` },
      });
      expect(failed.statusCode).toBe(401);

      const stillLive = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${presentedCookie}` },
      });
      expect(stillLive.statusCode).toBe(200);

      const stillReads = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${presentedAccessToken}` },
      });
      expect(stillReads.statusCode).toBe(200);
    });

    it("re-signing in as the same User revokes only the presented row and keeps a peer session alive", async () => {
      const app = await getTestApp();
      await createCustomer("peer-preserved@test.com");

      const peer = await login("peer-preserved@test.com");
      const presented = await login("peer-preserved@test.com");
      const peerCookie = refreshCookieFrom(peer);
      const peerAccessToken = peer.json().accessToken as string;
      const presentedCookie = refreshCookieFrom(presented);
      const presentedAccessToken = presented.json().accessToken as string;

      const reSignIn = await login(
        "peer-preserved@test.com",
        presentedCookie,
      );
      expect(reSignIn.statusCode).toBe(200);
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

      const peerRefresh = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${peerCookie}` },
      });
      expect(peerRefresh.statusCode).toBe(200);

      const peerReads = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${peerAccessToken}` },
      });
      expect(peerReads.statusCode).toBe(200);

      const newRefresh = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${reSignInCookie}` },
      });
      expect(newRefresh.statusCode).toBe(200);
    });

    it("issues a new session and revokes nothing for a missing, malformed, expired, or unknown presented cookie", async () => {
      const app = await getTestApp();
      const unknownSid = new Types.ObjectId().toString();
      const expiredCookie = app.jwt.sign(
        { sid: unknownSid },
        { key: AUTH_CONFIG.REFRESH_SECRET, expiresIn: -10 },
      );
      const unknownCookie = app.jwt.sign(
        { sid: unknownSid },
        { key: AUTH_CONFIG.REFRESH_SECRET },
      );
      const cases: Array<{ label: string; cookie?: string }> = [
        { label: "missing" },
        { label: "malformed", cookie: "not-a-refresh-token" },
        { label: "expired", cookie: expiredCookie },
        { label: "unknown", cookie: unknownCookie },
      ];

      for (const { label, cookie } of cases) {
        const presenterEmail = `bogus-presenter-${label}@test.com`;
        const signerEmail = `bogus-signer-${label}@test.com`;
        await createCustomer(presenterEmail);
        await createCustomer(signerEmail);

        const existing = await login(presenterEmail);
        expect(existing.statusCode, label).toBe(200);
        const existingCookie = refreshCookieFrom(existing);

        const signedIn = await login(signerEmail, cookie);
        expect(signedIn.statusCode, label).toBe(200);
        expect(refreshCookieFrom(signedIn), label).not.toBe(existingCookie);

        const stillLive = await app.inject({
          method: "POST",
          url: "/api/v1/auth/refresh",
          headers: { cookie: `refresh_token=${existingCookie}` },
        });
        expect(stillLive.statusCode, label).toBe(200);
      }
    });
  });

  describe("access token refresh session", () => {
    async function signInCustomer(email: string, username: string, idNumber: string) {
      const user = await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          emailVerified: true,
          firstName: "Access",
          lastName: "Session",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber,
          idType: "Passport",
          username,
        },
      });
      const app = await getTestApp();
      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      expect(loginRes.statusCode).toBe(200);
      return {
        app,
        user,
        accessToken: loginRes.json().accessToken as string,
      };
    }

    async function expectAccessRefused(
      app: Awaited<ReturnType<typeof getTestApp>>,
      accessToken: string,
    ) {
      const authorization = { authorization: `Bearer ${accessToken}` };
      const currentUser = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: authorization,
      });
      const protectedRead = await app.inject({
        method: "GET",
        url: "/api/v1/owners/portfolio",
        headers: authorization,
      });
      const resend = await app.inject({
        method: "POST",
        url: "/api/v1/auth/resend-email-confirmation",
        headers: authorization,
      });
      const setMode = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: authorization,
        payload: { mode: "customer" },
      });

      for (const response of [currentUser, protectedRead, resend, setMode]) {
        expect(response.statusCode).toBe(401);
        expect(response.headers["content-type"]).toContain(
          "application/problem+json",
        );
        expect(response.json().detail).toBe("Invalid or expired access token");
      }
    }

    it("refuses a missing refresh session", async () => {
      const { app, user, accessToken } = await signInCustomer(
        "missing-access-session@test.com",
        "missingaccess",
        "ID-MISSING-ACCESS",
      );
      await RefreshSession.deleteMany({ accountId: user._id });
      await expectAccessRefused(app, accessToken);
    });

    it("refuses an expired refresh session", async () => {
      const { app, user, accessToken } = await signInCustomer(
        "expired-access-session@test.com",
        "expiredaccess",
        "ID-EXPIRED-ACCESS",
      );
      await RefreshSession.updateOne(
        { accountId: user._id },
        { $set: { expiresAt: new Date(Date.now() - 1000) } },
      );
      await expectAccessRefused(app, accessToken);
    });

    it("refuses a generation-mismatched refresh session and accepts one issued after", async () => {
      const { app, user, accessToken } = await signInCustomer(
        "generation-access-session@test.com",
        "generationaccess",
        "ID-GENERATION-ACCESS",
      );
      await User.updateOne(
        { _id: user._id },
        { $inc: { refreshSessionVersion: 1 } },
      );
      await expectAccessRefused(app, accessToken);

      const nextLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: {
          email: "generation-access-session@test.com",
          password: testPassword,
        },
      });
      expect(nextLogin.statusCode).toBe(200);
      const nextToken = nextLogin.json().accessToken as string;
      const currentUser = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${nextToken}` },
      });
      expect(currentUser.statusCode).toBe(200);
      expect(currentUser.json().user.sessionId).toBeUndefined();

      const protectedRead = await app.inject({
        method: "GET",
        url: "/api/v1/owners/portfolio",
        headers: { authorization: `Bearer ${nextToken}` },
      });
      expect(protectedRead.statusCode).toBe(200);

      const setMode = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${nextToken}` },
        payload: { mode: "customer" },
      });
      expect(setMode.statusCode).toBe(200);
      expect(setMode.json().mode).toBe("customer");
    });

    it("refuses an access token bound to another account's refresh session", async () => {
      const first = await signInCustomer(
        "bound-access-a@test.com",
        "boundaccessa",
        "ID-BOUND-ACCESS-A",
      );
      const second = await signInCustomer(
        "bound-access-b@test.com",
        "boundaccessb",
        "ID-BOUND-ACCESS-B",
      );
      const token = first.app.jwt.sign({
        id: String(first.user._id),
        email: "bound-access-a@test.com",
        type: "user",
        role: "Customer",
        sessionId: accessTokenSessionId(second.accessToken),
      });
      await expectAccessRefused(first.app, token);
    });

    it("refuses a bearer with no session id", async () => {
      const { app, user } = await signInCustomer(
        "no-session-access@test.com",
        "nosessionaccess",
        "ID-NO-SESSION-ACCESS",
      );
      const token = app.jwt.sign({
        id: String(user._id),
        email: "no-session-access@test.com",
        type: "user",
        role: "Customer",
      });
      await expectAccessRefused(app, token);
    });
  });

  describe("GET /api/v1/auth/me", () => {
    it("refuses an access session after the user is soft-deleted", async () => {
      const app = await getTestApp();
      const user = await User.create({
        personalDetails: {
          email: "me-deleted@test.com",
          password: hashedPassword,
          firstName: "Me",
          lastName: "Deleted",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-ME-DELETED",
          idType: "Passport",
          username: "medeleted",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "me-deleted@test.com", password: testPassword },
      });
      expect(loginRes.statusCode).toBe(200);
      const { accessToken } = JSON.parse(loginRes.body);

      await User.updateOne(
        { _id: user._id },
        { $set: { deleted: true, deletedAt: new Date(), deletedBy: user._id } },
      );

      const sessionRead = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(sessionRead.statusCode).toBe(401);
      expect(sessionRead.headers["content-type"]).toContain("application/problem+json");
      expect(sessionRead.json().detail).toBe("Invalid or expired access token");

      const protectedRead = await app.inject({
        method: "GET",
        url: "/api/v1/owners/portfolio",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(protectedRead.statusCode).toBe(401);
      expect(protectedRead.headers["content-type"]).toContain("application/problem+json");
      expect(protectedRead.json().detail).toBe("Invalid or expired access token");
    });

    it("returns user session with valid token", async () => {
      const app = await getTestApp();

      await User.create({
        personalDetails: {
          email: "me-user@test.com",
          password: hashedPassword,
          firstName: "Me",
          lastName: "User",
          username: "meuser",
        },
      });

      const loginResponse = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "me-user@test.com", password: testPassword },
      });

      const { accessToken } = JSON.parse(loginResponse.body);

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.user).toBeDefined();
      expect(body.user.type).toBe("user");
    });

    it("returns 401 without token", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/unauthorized");
      expect(body.detail).toBe("Authentication required");
    });

    it("does not treat a stray query as a validation problem", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me?paymentId=pay-1",
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/unauthorized");
      expect(body.detail).toBe("Authentication required");
    });

    it("refuses a business-typed access token even with a live refresh session", async () => {
      const app = await getTestApp();
      const user = await User.create({
        personalDetails: {
          email: "legacy-business-token@test.com",
          password: hashedPassword,
        },
      });
      const stored = await RefreshSession.create({
        accountId: user._id,
        accountType: "user",
        refreshSessionVersion: 0,
        mode: "customer",
        expiresAt: new Date(Date.now() + 60_000),
      });
      const token = app.jwt.sign({
        id: String(user._id),
        email: "legacy-business-token@test.com",
        type: "business",
        role: "Tenant",
        sessionId: String(stored._id),
      });

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(401);
      expect(response.json().detail).toBe("Invalid or expired access token");
    });

    it("returns 401 for invalid token", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: "Bearer invalid-token" },
      });

      expect(response.statusCode).toBe(401);
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/unauthorized");
      expect(body.detail).toBe("Invalid or expired access token");
    });
  });

  describe("POST /api/v1/auth/set-mode", () => {
    async function createMember(params: {
      businessId: Types.ObjectId;
      email: string;
      username: string;
      roles?: string[];
      employmentStatus?: string;
    }) {
      const user = await User.create({
        personalDetails: {
          email: params.email,
          password: hashedPassword,
          firstName: "Mode",
          lastName: "Member",
          username: params.username,
        },
      });
      const employee = await createTestEmployeeMembership({
        businessId: params.businessId,
        userId: user._id,
        roles: params.roles,
        employmentStatus: params.employmentStatus,
      });
      return { user, employee };
    }

    async function loginToken(app: FastifyInstance, email: string) {
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      expect(login.statusCode).toBe(200);
      return login.json().accessToken as string;
    }

    async function setBusinessMode(app: FastifyInstance, email: string) {
      return app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: {
          authorization: `Bearer ${await loginToken(app, email)}`,
        },
        payload: { mode: "business" },
      });
    }

    it("refuses an access session after the user is soft-deleted", async () => {
      const app = await getTestApp();
      const user = await User.create({
        personalDetails: {
          email: "set-mode-deleted@test.com",
          password: hashedPassword,
          firstName: "Mode",
          lastName: "Deleted",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-SET-MODE-DELETED",
          idType: "Passport",
          username: "setmodedeleted",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "set-mode-deleted@test.com", password: testPassword },
      });
      expect(loginRes.statusCode).toBe(200);
      const { accessToken } = JSON.parse(loginRes.body);

      await User.updateOne(
        { _id: user._id },
        { $set: { deleted: true, deletedAt: new Date(), deletedBy: user._id } },
      );

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "customer" },
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers["content-type"]).toContain("application/problem+json");
      expect(response.json().detail).toBe("Invalid or expired access token");
    });

    it("returns 401 without token", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        payload: { mode: "customer" },
      });

      expect(response.statusCode).toBe(401);
    });

    it("returns 400 for invalid mode", async () => {
      const app = await getTestApp();

      await User.create({
        personalDetails: {
          email: "mode-user@test.com",
          password: hashedPassword,
          firstName: "Mode",
          lastName: "User",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID123458",
          idType: "Passport",
          username: "modeuser",
        },
        allUserRoles: ["Customer"],
      });

      const loginResponse = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "mode-user@test.com", password: testPassword },
      });

      const { accessToken } = JSON.parse(loginResponse.body);

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "invalid" },
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/validation");
      expect(body.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "mode" })]),
      );
    });

    it("sets customer mode successfully", async () => {
      const app = await getTestApp();

      await User.create({
        personalDetails: {
          email: "customer-mode@test.com",
          password: hashedPassword,
          firstName: "Customer",
          lastName: "Mode",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID123459",
          idType: "Passport",
          username: "customermode",
        },
        allUserRoles: ["Customer"],
      });

      const loginResponse = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "customer-mode@test.com", password: testPassword },
      });

      const { accessToken } = JSON.parse(loginResponse.body);

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "customer" },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.mode).toBe("customer");
      expect(
        response.cookies.find((cookie) => cookie.name === "auth_mode"),
      ).toBeUndefined();
    });

    it("allows an owner to enter business mode and stores it on that refresh session", async () => {
      const app = await getTestApp();
      const email = "owner-business-mode@test.com";
      await createOwnerVenue(email, "ownerbusinessmode");

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      expect(loginRes.statusCode).toBe(200);
      expect(loginRes.json().user.mode).toBe("customer");
      const accessToken = loginRes.json().accessToken as string;
      const refreshCookie = loginRes.cookies.find(
        (cookie) => cookie.name === "refresh_token",
      );
      expect(refreshCookie?.value).toBeTruthy();

      const setMode = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "business" },
      });
      expect(setMode.statusCode).toBe(200);
      expect(setMode.json().mode).toBe("business");
      expect(
        setMode.cookies.find((cookie) => cookie.name === "auth_mode"),
      ).toBeUndefined();

      const mode = await app.inject({
        method: "GET",
        url: "/api/v1/auth/mode",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(mode.statusCode).toBe(200);
      expect(mode.json().mode).toBe("business");

      const refreshed = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${refreshCookie!.value}` },
      });
      expect(refreshed.statusCode).toBe(200);
      expect(refreshed.json().user.mode).toBe("business");

      const me = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: {
          authorization: `Bearer ${refreshed.json().accessToken as string}`,
        },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().user.mode).toBe("business");
    });

    it("allows an owner to open a draft venue in business mode", async () => {
      const app = await getTestApp();
      const email = "owner-draft-mode@test.com";
      const user = await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Draft",
          lastName: "Owner",
          username: "ownerdraftmode",
        },
      });
      await ownerCompanyCreation({
        userId: user._id,
        business: {
          _id: new Types.ObjectId(),
          tradeName: "Draft Venue",
          currencyTrade: "EUR",
          country: "USA",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      expect(loginRes.statusCode).toBe(200);

      const setMode = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: {
          authorization: `Bearer ${loginRes.json().accessToken as string}`,
        },
        payload: { mode: "business" },
      });

      expect(setMode.statusCode).toBe(200);
      expect(setMode.json().mode).toBe("business");
    });

    it("re-checks owned venue availability at switch time and leaves the session in customer mode", async () => {
      const app = await getTestApp();
      const email = "owner-venue-gone-mode@test.com";
      const { venue } = await createOwnerVenue(email, "ownervenuegonemode");
      const businessId = venue.business._id.toString();

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      expect(loginRes.statusCode).toBe(200);
      expect(loginRes.json().user.mode).toBe("customer");
      const accessToken = loginRes.json().accessToken as string;

      const venuesBefore = await app.inject({
        method: "GET",
        url: "/api/v1/auth/venues",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(venuesBefore.statusCode).toBe(200);
      expect(venuesBefore.json().venues).toEqual([
        expect.objectContaining({
          businessId,
          canEnterBusiness: true,
        }),
      ]);

      await markAsDeletedById(Business, businessId);

      const setMode = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "business" },
      });
      expect(setMode.statusCode).toBe(403);
      expect(setMode.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(setMode.json().detail).toBe(
        "Not authorized to enter business mode",
      );

      const mode = await app.inject({
        method: "GET",
        url: "/api/v1/auth/mode",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(mode.statusCode).toBe(200);
      expect(mode.json().mode).toBe("customer");
    });

    it("refuses business mode for an owned venue whose Company is soft-deleted", async () => {
      const app = await getTestApp();
      const email = "owner-company-deleted-mode@test.com";
      const { venue } = await createOwnerVenue(
        email,
        "ownercompanydeletedmode",
      );
      await markAsDeletedById(Company, venue.company._id.toString());

      const accessToken = await loginToken(app, email);
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "business" },
      });

      expect(response.statusCode).toBe(403);
      expect(response.json().detail).toBe(
        "Not authorized to enter business mode",
      );

      const mode = await app.inject({
        method: "GET",
        url: "/api/v1/auth/mode",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(mode.statusCode).toBe(200);
      expect(mode.json().mode).toBe("customer");
    });

    it("refuses business mode for a membership venue whose Company is soft-deleted", async () => {
      const app = await getTestApp();
      const email = "membership-company-deleted-mode@test.com";
      const user = await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Membership",
          lastName: "Deleted Company",
          username: "membershipcompanydeletedmode",
        },
      });
      const business = await createTestBusiness({
        tradeName: "Deleted Company Mode Venue",
        currencyTrade: "EUR",
      });
      await createTestEmployeeMembership({
        businessId: business._id,
        userId: user._id,
        roles: ["Manager"],
      });
      await markAsDeletedById(Company, business.companyId.toString());

      const accessToken = await loginToken(app, email);
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { mode: "business" },
      });

      expect(response.statusCode).toBe(403);
      expect(response.json().detail).toBe(
        "Not authorized to enter business mode",
      );

      const mode = await app.inject({
        method: "GET",
        url: "/api/v1/auth/mode",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(mode.statusCode).toBe(200);
      expect(mode.json().mode).toBe("customer");
    });

    it("allows business mode when any membership venue is enterable", async () => {
      const app = await getTestApp();
      const email = "any-enterable-membership-mode@test.com";
      const user = await User.create({
        personalDetails: {
          email,
          password: hashedPassword,
          firstName: "Any",
          lastName: "Enterable",
          username: "anyenterablemembershipmode",
        },
      });
      const gated = await createTestBusiness({
        tradeName: "Gated Employee Venue",
        currencyTrade: "EUR",
      });
      await createTestEmployeeMembership({
        businessId: gated._id,
        userId: user._id,
        roles: ["Waiter"],
      });
      const manager = await createTestBusiness({
        tradeName: "Manager Venue",
        currencyTrade: "EUR",
      });
      await createTestEmployeeMembership({
        businessId: manager._id,
        userId: user._id,
        roles: ["Manager"],
      });

      const response = await setBusinessMode(app, email);

      expect(response.statusCode).toBe(200);
      expect(response.json().mode).toBe("business");
    });

    it("keeps each refresh session on its own stored mode", async () => {
      const app = await getTestApp();
      const email = "peer-mode-sessions@test.com";
      await createOwnerVenue(email, "peermodesessions");
      const credentials = { email, password: testPassword };

      const first = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: credentials,
      });
      const second = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: credentials,
      });
      const setMode = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: {
          authorization: `Bearer ${first.json().accessToken as string}`,
        },
        payload: { mode: "business" },
      });
      expect(setMode.statusCode).toBe(200);

      const firstMode = await app.inject({
        method: "GET",
        url: "/api/v1/auth/mode",
        headers: {
          authorization: `Bearer ${first.json().accessToken as string}`,
        },
      });
      const secondMode = await app.inject({
        method: "GET",
        url: "/api/v1/auth/mode",
        headers: {
          authorization: `Bearer ${second.json().accessToken as string}`,
        },
      });
      expect(firstMode.json().mode).toBe("business");
      expect(secondMode.json().mode).toBe("customer");
    });

    it("refuses business mode for a user with no owner venue and no active employee link", async () => {
      const app = await getTestApp();
      await User.create({
        personalDetails: {
          email: "not-eligible-business-mode@test.com",
          password: hashedPassword,
          firstName: "Not",
          lastName: "Eligible",
          username: "noteligiblebusinessmode",
        },
      });

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: {
          email: "not-eligible-business-mode@test.com",
          password: testPassword,
        },
      });
      expect(loginRes.statusCode).toBe(200);

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/set-mode",
        headers: {
          authorization: `Bearer ${loginRes.json().accessToken as string}`,
        },
        payload: { mode: "business" },
      });

      expect(response.statusCode).toBe(403);
      expect(response.json().detail).toBe(
        "Not authorized to enter business mode",
      );
    });

    it("allows manager and admin members to enter business mode without a schedule", async () => {
      const app = await getTestApp();
      const business = await createTestBusiness({
        tradeName: "Management Mode Venue",
        currencyTrade: "EUR",
      });

      await createMember({
        businessId: business._id,
        email: "manager-no-schedule-mode@test.com",
        username: "managernoschedulemode",
        roles: ["Manager"],
      });
      await createMember({
        businessId: business._id,
        email: "admin-no-schedule-mode@test.com",
        username: "adminnoschedulemode",
        roles: ["Admin"],
      });

      for (const email of [
        "manager-no-schedule-mode@test.com",
        "admin-no-schedule-mode@test.com",
      ]) {
        const response = await setBusinessMode(app, email);
        expect(response.statusCode).toBe(200);
        expect(response.json().mode).toBe("business");
      }
    });

    it.each(["Suspended", "Terminated"])(
      "refuses business mode for a %s manager membership",
      async (employmentStatus) => {
        const app = await getTestApp();
        const business = await createTestBusiness({
          tradeName: "Blocked Status Mode Venue",
          currencyTrade: "EUR",
        });
        await createMember({
          businessId: business._id,
          email: `blocked-${employmentStatus}@test.com`,
          username: `blocked${employmentStatus.replace(/\s/g, "")}`,
          roles: ["Manager"],
          employmentStatus,
        });

        const response = await setBusinessMode(
          app,
          `blocked-${employmentStatus}@test.com`,
        );

        expect(response.statusCode).toBe(403);
        expect(response.json().detail).toBe(
          "Not authorized to enter business mode",
        );
      },
    );

    it.each([
      "Active",
      "Seasonal",
      "Medical absence",
      "Parental leave",
      "Unpaid leave",
    ])("allows business mode for a %s manager membership", async (employmentStatus) => {
      const app = await getTestApp();
      const business = await createTestBusiness({
        tradeName: "Leave Status Mode Venue",
        currencyTrade: "EUR",
      });
      const email = `leave-${employmentStatus.replace(/\s/g, "")}@test.com`;
      await createMember({
        businessId: business._id,
        email,
        username: `leave${employmentStatus.replace(/\s/g, "")}`,
        roles: ["Manager"],
        employmentStatus,
      });

      const response = await setBusinessMode(app, email);

      expect(response.statusCode).toBe(200);
      expect(response.json().mode).toBe("business");
    });

    it.each(["Suspended", "Terminated"])(
      "allows an owning User with a %s membership into business mode",
      async (employmentStatus) => {
        const app = await getTestApp();
        const email = `owner-blocked-${employmentStatus.replace(/\s/g, "")}@test.com`;
        const user = await User.create({
          personalDetails: {
            email,
            password: hashedPassword,
            firstName: "Owner",
            lastName: "Blocked",
            username: `ownerblocked${employmentStatus.replace(/\s/g, "")}`,
          },
        });
        const { business: venue } = await ownerCompanyCreation({
          userId: user._id,
          business: {
            _id: new Types.ObjectId(),
            tradeName: `Venue ${employmentStatus}`,
            currencyTrade: "USD",
            country: "USA",
          },
        });
        await createTestEmployeeMembership({
          businessId: venue._id,
          userId: user._id,
          employmentStatus,
        });

        const response = await setBusinessMode(app, email);

        expect(response.statusCode).toBe(200);
        expect(response.json().mode).toBe("business");
      },
    );

    it("gates supervisor and employee on the planned-shift entry window", async () => {
      const app = await getTestApp();
      const business = await createTestBusiness({
        tradeName: "Mode Eligibility Venue",
        currencyTrade: "USD",
      });

      const supervisor = await createMember({
        businessId: business._id,
        email: "supervisor-window-mode@test.com",
        username: "supervisorwindowmode",
        roles: ["Supervisor"],
      });
      const early = await createMember({
        businessId: business._id,
        email: "employee-before-window-mode@test.com",
        username: "employeebeforewindowmode",
      });
      const inside = await createMember({
        businessId: business._id,
        email: "employee-inside-window-mode@test.com",
        username: "employeeinsidewindowmode",
      });
      const late = await createMember({
        businessId: business._id,
        email: "employee-after-window-mode@test.com",
        username: "employeeafterwindowmode",
      });

      for (const email of [
        "supervisor-window-mode@test.com",
        "employee-before-window-mode@test.com",
        "employee-inside-window-mode@test.com",
        "employee-after-window-mode@test.com",
      ]) {
        expect((await setBusinessMode(app, email)).statusCode).toBe(403);
      }

      const now = new Date();
      await createTestSchedule({
        businessId: business._id,
        date: now,
        entries: [
          fakeScheduleEntry({
            employeeId: supervisor.employee._id,
            role: "Supervisor",
            start: new Date(now.getTime() - 5 * 60 * 1000),
          }),
          fakeScheduleEntry({
            employeeId: early.employee._id,
            start: new Date(now.getTime() + 30 * 60 * 1000),
          }),
          fakeScheduleEntry({
            employeeId: inside.employee._id,
            start: new Date(now.getTime() - 5 * 60 * 1000),
          }),
          fakeScheduleEntry({
            employeeId: late.employee._id,
            start: new Date(now.getTime() - 3 * 60 * 60 * 1000),
          }),
        ],
      });

      expect(
        (await setBusinessMode(app, "supervisor-window-mode@test.com"))
          .statusCode,
      ).toBe(200);
      expect(
        (await setBusinessMode(app, "employee-before-window-mode@test.com"))
          .statusCode,
      ).toBe(403);
      expect(
        (await setBusinessMode(app, "employee-inside-window-mode@test.com"))
          .statusCode,
      ).toBe(200);
      expect(
        (await setBusinessMode(app, "employee-after-window-mode@test.com"))
          .statusCode,
      ).toBe(403);
    });

    it("uses the exact planned-start window boundaries for employee business mode", async () => {
      const app = await getTestApp();
      const business = await createTestBusiness({
        tradeName: "Mode Boundary Venue",
        currencyTrade: "EUR",
      });
      const fixedNow = new Date();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(fixedNow);

      try {
        const atLower = await createMember({
          businessId: business._id,
          email: "employee-at-lower-boundary@test.com",
          username: "employeeatlowerboundary",
        });
        const beforeLower = await createMember({
          businessId: business._id,
          email: "employee-before-lower-boundary@test.com",
          username: "employeebeforelowerboundary",
        });
        const atUpper = await createMember({
          businessId: business._id,
          email: "employee-at-upper-boundary@test.com",
          username: "employeeatupperboundary",
        });
        const afterUpper = await createMember({
          businessId: business._id,
          email: "employee-after-upper-boundary@test.com",
          username: "employeeafterupperboundary",
        });

        await createTestSchedule({
          businessId: business._id,
          date: fixedNow,
          entries: [
            fakeScheduleEntry({
              employeeId: atLower.employee._id,
              start: new Date(fixedNow.getTime() + 10 * 60 * 1000),
            }),
            fakeScheduleEntry({
              employeeId: beforeLower.employee._id,
              start: new Date(fixedNow.getTime() + 10 * 60 * 1000 + 1),
            }),
            fakeScheduleEntry({
              employeeId: atUpper.employee._id,
              start: new Date(fixedNow.getTime() - 2 * 60 * 60 * 1000),
            }),
            fakeScheduleEntry({
              employeeId: afterUpper.employee._id,
              start: new Date(fixedNow.getTime() - 2 * 60 * 60 * 1000 - 1),
            }),
          ],
        });

        expect(
          (await setBusinessMode(app, "employee-at-lower-boundary@test.com"))
            .statusCode,
        ).toBe(200);
        expect(
          (await setBusinessMode(app, "employee-before-lower-boundary@test.com"))
            .statusCode,
        ).toBe(403);
        expect(
          (await setBusinessMode(app, "employee-at-upper-boundary@test.com"))
            .statusCode,
        ).toBe(200);
        expect(
          (await setBusinessMode(app, "employee-after-upper-boundary@test.com"))
            .statusCode,
        ).toBe(403);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("GET /api/v1/auth/mode", () => {
    it("returns the stored mode of the authenticated refresh session", async () => {
      const app = await getTestApp();
      const email = "get-mode-session@test.com";
      await createOwnerVenue(email, "getmodesession");
      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });
      expect(loginRes.statusCode).toBe(200);
      const accessToken = loginRes.json().accessToken as string;

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/mode",
        headers: { authorization: `Bearer ${accessToken}` },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ mode: "customer" });
      expect(
        response.cookies.find((cookie) => cookie.name === "auth_mode"),
      ).toBeUndefined();
    });

    it("returns 401 without an access session", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/mode",
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
    });

    it("ignores a stray query and stays without a request DTO", async () => {
      const app = await getTestApp();
      const email = "get-mode-query@test.com";
      await createOwnerVenue(email, "getmodequery");
      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password: testPassword },
      });

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/mode?paymentId=pay-1",
        headers: {
          authorization: `Bearer ${loginRes.json().accessToken as string}`,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ mode: "customer" });
    });
  });

  describe("request DTO contract", () => {
    it("rejects paymentId on the login body", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: {
          email: "a@b.com",
          password: "x",
          paymentId: "pay-1",
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/validation");
      expect(body.status).toBe(400);
      expect(body.detail).toBe("Request body is invalid");
      expect(body.instance).toBe("/api/v1/auth/login");
      expect(Array.isArray(body.errors)).toBe(true);
    });

    it("rejects a session id and refreshSessionVersion", async () => {
      const app = await getTestApp();

      for (const field of ["sessionId", "refreshSessionVersion"]) {
        const response = await app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          payload: { email: "a@b.com", password: "x", [field]: "owned" },
        });

        expect(response.statusCode, response.body).toBe(400);
        expect(response.headers["content-type"]).toContain(
          "application/problem+json",
        );
        expect(response.json().type).toBe(
          "https://restaurant-pos.app/errors/validation",
        );
      }
    });

    it("rejects unknown keys with a validation problem document", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "a@b.com", password: "x", isAdmin: true },
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/validation");
      expect(body.detail).toBe("Request body is invalid");
    });

    it("rejects server-owned fields on signup", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: testRequestHeaders("POST"),
        payload: {
          email: "server-owned@example.com",
          password: "TestPassword123!",
          privacyAccepted: true,
          emailVerified: true,
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/validation");
      expect(body.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "" })]),
      );
    });

    it("rejects an invalid signup email with a field path", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: testRequestHeaders("POST"),
        payload: {
          email: "not-an-email",
          password: "TestPassword123!",
          privacyAccepted: true,
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = response.json();
      expect(body.type).toBe("https://restaurant-pos.app/errors/validation");
      expect(body.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "email" })]),
      );
    });

    it("normalizes the login email (trim + lowercase)", async () => {
      const app = await getTestApp();

      await User.create({
        personalDetails: {
          email: "normalized@test.com",
          password: hashedPassword,
          firstName: "Norm",
          lastName: "Alized",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-NORM",
          idType: "Passport",
          username: "normalized",
        },
        allUserRoles: ["Customer"],
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "  Normalized@Test.COM ", password: testPassword },
      });

      expect(response.statusCode).toBe(200);
    });
  });
});
