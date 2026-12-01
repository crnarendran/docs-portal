import * as functions from "firebase-functions/v1";
import * as admin from "firebase-admin";
import {FieldValue} from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";

interface PortalInvite {
  accessibleProjects?: string[];
  isAdmin?: boolean;
}

/**
 * Whether a new account is one of this project's bootstrap admins: its email
 * is listed in `portal_config/bootstrap` as `adminEmails: string[]`. The list
 * is configuration, set per project, so that no address lives in this public
 * source. Firestore's rules deny every client access to it. Fails closed: no
 * list, a malformed one, or one that cannot be read makes nobody an admin.
 * @param {FirebaseFirestore.Firestore} db Admin SDK Firestore.
 * @param {string | undefined} email The new account's email, lower-cased.
 * @return {Promise<boolean>} True only for a listed address.
 */
const isBootstrapAdmin = async (
  db: FirebaseFirestore.Firestore,
  email: string | undefined
): Promise<boolean> => {
  if (!email) return false;
  try {
    const snap = await db.collection("portal_config").doc("bootstrap").get();
    const listed: unknown = snap.exists ? snap.data()?.adminEmails : [];
    return Array.isArray(listed) && listed.some(
      (entry) => typeof entry === "string" &&
        entry.trim().toLowerCase() === email
    );
  } catch (error) {
    logger.error("Failed to read the bootstrap admin setting", error);
    return false;
  }
};

/**
 * Provisions a `portal_users` doc for every new Auth user in this project.
 * A bootstrap admin (see isBootstrapAdmin) gets full access. Otherwise, if
 * an admin previously invited this email (`portal_invites/{email}`), that
 * invite's access is applied and the invite is consumed; otherwise the user
 * gets no access until an admin grants it via the admin panel.
 * @return {ReturnType<typeof functions.auth.user>["onCreate"]} The trigger.
 */
export const createPortalUserDocumentAgent = () => {
  return functions.auth.user().onCreate(async (user) => {
    const db = admin.firestore();
    const portalUserRef = db.collection("portal_users").doc(user.uid);

    let isAdmin = false;
    let accessibleProjects: string[] = [];
    const email = user.email?.toLowerCase();
    let consumedInviteRef: FirebaseFirestore.DocumentReference | undefined;

    if (await isBootstrapAdmin(db, email)) {
      isAdmin = true;
      accessibleProjects = ["*"];
    } else if (email) {
      const inviteRef = db.collection("portal_invites").doc(email);
      try {
        const inviteSnap = await inviteRef.get();
        if (inviteSnap.exists) {
          const invite = inviteSnap.data() as PortalInvite;
          accessibleProjects = invite.accessibleProjects || [];
          isAdmin = invite.isAdmin === true;
          consumedInviteRef = inviteRef;
        }
      } catch (error) {
        logger.error(`Failed to read the invite for ${user.uid}`, error);
      }
    }

    if (isAdmin) {
      try {
        const userRecord = await admin.auth().getUser(user.uid);
        const currentClaims = userRecord.customClaims || {};
        await admin.auth().setCustomUserClaims(user.uid, {...currentClaims, admin: true});
        logger.info(`Granted admin claim to ${user.uid}`);
      } catch (error) {
        logger.error(`Failed to grant admin claim to ${user.uid}`, error);
      }
    }

    try {
      await portalUserRef.create({
        uid: user.uid,
        email: user.email || null,
        isAdmin,
        accessibleProjects,
        createdAt: FieldValue.serverTimestamp(),
      });
      logger.info(`Successfully created portal_user document for ${user.uid}`);
    } catch (error: unknown) {
      const grpcError = error as { code?: number };
      if (grpcError.code === 6) { // ALREADY_EXISTS
        logger.info(`portal_user document for ${user.uid} already exists. Skipping.`);
      } else {
        logger.error(`Error creating portal_user document for ${user.uid}`, error);
      }
    }

    if (consumedInviteRef) {
      try {
        await consumedInviteRef.delete();
        logger.info(`Consumed the invite for ${user.uid}`);
      } catch (error) {
        logger.error(
          `Failed to delete the consumed invite for ${user.uid}`, error
        );
      }
    }
  });
};
