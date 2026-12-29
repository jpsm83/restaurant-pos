import User from "../models/user.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import {
  businessContactEmailTokenWasSpent,
  confirmBusinessContactEmailToken,
} from "../business/businessContactEmail.ts";
import { authTokenHash } from "./authEmailTokenFlow.ts";

export const CONFIRM_EMAIL_SUCCESS_MESSAGE =
  "Your email has been verified successfully.";

/** Single message for invalid, expired, unknown, or already-verified links (no oracle). */
export const CONFIRM_EMAIL_CONSUMPTION_ERROR_MESSAGE =
  "This link is invalid or has expired. Please request a new one.";

export const CONFIRM_EMAIL_MISSING_TOKEN_MESSAGE =
  "Please provide a confirmation token.";

export type ConfirmEmailResult =
  | { kind: "success_200"; message: string }
  | { kind: "client_error"; message: string }
  | { kind: "server_error_500"; message: string };

export async function handleConfirmEmail(
  token: string,
): Promise<ConfirmEmailResult> {
  // Stored tokens are lowercase hex; normalize so links still work if the client uppercases the query param.
  const verificationToken = token.trim().toLowerCase();
  const tokenHash = authTokenHash(verificationToken);

  try {
    const now = new Date();
    const userResult = await User.updateOne(
      withSoftDeleteFilter(
        {
          verificationToken,
          verificationTokenExpires: { $gt: now },
        },
        true,
      ),
      {
        $set: {
          "personalDetails.emailVerified": true,
          deleted: false,
          spentVerificationTokenHash: tokenHash,
        },
        $unset: {
          verificationToken: "",
          verificationTokenExpires: "",
          deletedAt: "",
          deletedBy: "",
        },
      },
    );

    if (userResult.matchedCount > 0) {
      return { kind: "success_200", message: CONFIRM_EMAIL_SUCCESS_MESSAGE };
    }

    // A venue contact link uses the same page and the same success/failure
    // contract as a User link; it creates no User, session, or credential.
    if (await confirmBusinessContactEmailToken(verificationToken)) {
      return { kind: "success_200", message: CONFIRM_EMAIL_SUCCESS_MESSAGE };
    }

    // Re-consuming a spent token is the same completed outcome, not a new act.
    const [spentUser, spentBusiness] = await Promise.all([
      User.exists(
        withSoftDeleteFilter({ spentVerificationTokenHash: tokenHash }, true),
      ),
      businessContactEmailTokenWasSpent(verificationToken),
    ]);
    if (spentUser || spentBusiness) {
      return { kind: "success_200", message: CONFIRM_EMAIL_SUCCESS_MESSAGE };
    }

    return {
      kind: "client_error",
      message: CONFIRM_EMAIL_CONSUMPTION_ERROR_MESSAGE,
    };
  } catch {
    return {
      kind: "server_error_500",
      message: "Unable to complete this request. Please try again later.",
    };
  }
}
