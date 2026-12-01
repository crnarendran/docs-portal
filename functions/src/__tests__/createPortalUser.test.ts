import * as admin from "firebase-admin";
import {createPortalUserDocumentAgent} from "../agents/createPortalUser";

jest.mock("firebase-admin", () => {
  const portalUserCreate = jest.fn().mockResolvedValue(undefined);
  const portalUserDoc = jest.fn(() => ({create: portalUserCreate}));

  const inviteGet = jest.fn();
  const inviteDelete = jest.fn().mockResolvedValue(undefined);
  const inviteDoc = jest.fn(() => ({get: inviteGet, delete: inviteDelete}));

  const configGet = jest.fn();
  const configDoc = jest.fn(() => ({get: configGet}));

  const collection = jest.fn((name: string) => {
    if (name === "portal_invites") return {doc: inviteDoc};
    if (name === "portal_config") return {doc: configDoc};
    return {doc: portalUserDoc};
  });

  const getUser = jest.fn().mockResolvedValue({customClaims: {}});
  const setCustomUserClaims = jest.fn().mockResolvedValue(undefined);

  return {
    firestore: jest.fn(() => ({collection})),
    auth: jest.fn(() => ({getUser, setCustomUserClaims})),
    __mocks: {
      portalUserCreate,
      portalUserDoc,
      inviteGet,
      inviteDelete,
      inviteDoc,
      collection,
      configGet,
      configDoc,
      getUser,
      setCustomUserClaims,
    },
  };
});

jest.mock("firebase-functions/v1", () => ({
  auth: {
    user: () => ({
      onCreate: (handler: (user: unknown) => Promise<void>) => handler,
    }),
  },
}));

jest.mock("firebase-functions/logger", () => ({
  info: jest.fn(),
  error: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mocks = (admin as any).__mocks;

const fakeUser = (uid: string, email: string) => ({uid, email});

describe("createPortalUserDocumentAgent", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocks.inviteGet.mockResolvedValue({exists: false});
    mocks.configGet.mockResolvedValue({exists: false});
  });

  const configuredAdmins = (adminEmails: unknown) =>
    mocks.configGet.mockResolvedValue({
      exists: true,
      data: () => ({adminEmails}),
    });

  const expectNoAdmin = () => {
    expect(mocks.setCustomUserClaims).not.toHaveBeenCalled();
    expect(mocks.portalUserCreate).toHaveBeenCalledWith(
      expect.objectContaining({isAdmin: false, accessibleProjects: []})
    );
  };

  it("defaults to no access when no invite exists", async () => {
    const handler = createPortalUserDocumentAgent();
    await handler(fakeUser("uid1", "nobody@example.com"));

    expect(mocks.inviteDoc).toHaveBeenCalledWith("nobody@example.com");
    expect(mocks.portalUserCreate).toHaveBeenCalledWith(
      expect.objectContaining({isAdmin: false, accessibleProjects: []})
    );
    expect(mocks.inviteDelete).not.toHaveBeenCalled();
    expect(mocks.setCustomUserClaims).not.toHaveBeenCalled();
  });

  it("consumes a matching invite and grants its accessibleProjects", async () => {
    mocks.inviteGet.mockResolvedValue({
      exists: true,
      data: () => ({accessibleProjects: ["keystar"], isAdmin: false}),
    });

    const handler = createPortalUserDocumentAgent();
    await handler(fakeUser("uid2", "Invited@Example.com"));

    // Email is lowercased before the invite lookup.
    expect(mocks.inviteDoc).toHaveBeenCalledWith("invited@example.com");
    expect(mocks.portalUserCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        isAdmin: false,
        accessibleProjects: ["keystar"],
      })
    );
    expect(mocks.inviteDelete).toHaveBeenCalledTimes(1);
  });

  it("grants the admin claim when the invite sets isAdmin", async () => {
    mocks.inviteGet.mockResolvedValue({
      exists: true,
      data: () => ({accessibleProjects: ["*"], isAdmin: true}),
    });

    const handler = createPortalUserDocumentAgent();
    await handler(fakeUser("uid3", "newadmin@example.com"));

    expect(mocks.setCustomUserClaims).toHaveBeenCalledWith("uid3", {
      admin: true,
    });
    expect(mocks.portalUserCreate).toHaveBeenCalledWith(
      expect.objectContaining({isAdmin: true})
    );
    expect(mocks.inviteDelete).toHaveBeenCalledTimes(1);
  });

  it("makes a configured address global admin, skipping invites", async () => {
    configuredAdmins(["other@example.com", " Boot@Example.com "]);

    const handler = createPortalUserDocumentAgent();
    await handler(fakeUser("boot_uid", "boot@EXAMPLE.com"));

    expect(mocks.configDoc).toHaveBeenCalledWith("bootstrap");
    expect(mocks.inviteDoc).not.toHaveBeenCalled();
    expect(mocks.setCustomUserClaims).toHaveBeenCalledWith("boot_uid", {
      admin: true,
    });
    expect(mocks.portalUserCreate).toHaveBeenCalledWith(
      expect.objectContaining({isAdmin: true, accessibleProjects: ["*"]})
    );
  });

  it("bootstraps nobody when nothing is configured (fails closed)", async () => {
    const handler = createPortalUserDocumentAgent();
    await handler(fakeUser("uid4", "boot@example.com"));

    expectNoAdmin();
  });

  it("does not make an unlisted address admin", async () => {
    configuredAdmins(["boot@example.com"]);

    const handler = createPortalUserDocumentAgent();
    await handler(fakeUser("uid5", "boot@example.org"));

    expectNoAdmin();
  });

  it.each([
    ["a string instead of a list", "boot@example.com"],
    ["a list of non-strings", [1, null, {email: "boot@example.com"}]],
    ["no adminEmails field", undefined],
  ])("fails closed on a malformed setting: %s", async (_name, value) => {
    configuredAdmins(value);

    const handler = createPortalUserDocumentAgent();
    await handler(fakeUser("uid6", "boot@example.com"));

    expectNoAdmin();
  });

  it("never matches an account with no email", async () => {
    configuredAdmins(["", "   "]);

    const handler = createPortalUserDocumentAgent();
    await handler({uid: "uid7"});

    expectNoAdmin();
  });

  it("fails closed, and still honours an invite, if the setting cannot be read", async () => {
    mocks.configGet.mockRejectedValue(new Error("unavailable"));
    mocks.inviteGet.mockResolvedValue({
      exists: true,
      data: () => ({accessibleProjects: ["keystar"], isAdmin: false}),
    });

    const handler = createPortalUserDocumentAgent();
    await handler(fakeUser("uid8", "boot@example.com"));

    expect(mocks.setCustomUserClaims).not.toHaveBeenCalled();
    expect(mocks.portalUserCreate).toHaveBeenCalledWith(
      expect.objectContaining({isAdmin: false, accessibleProjects: ["keystar"]})
    );
  });

  it("writes no email address to the function log", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const log = jest.requireMock("firebase-functions/logger") as any;
    configuredAdmins(["boot@example.com"]);
    mocks.setCustomUserClaims.mockRejectedValueOnce(new Error("nope"));
    const handler = createPortalUserDocumentAgent();
    await handler(fakeUser("uid9", "boot@example.com"));
    await handler(fakeUser("uid10", "boot@example.com"));
    mocks.configGet.mockResolvedValue({exists: false});
    mocks.inviteGet.mockResolvedValue({exists: true, data: () => ({})});
    mocks.inviteDelete.mockRejectedValueOnce(new Error("nope"));
    await handler(fakeUser("uid11", "invitee@example.com"));
    await handler(fakeUser("uid12", "invitee@example.com"));
    mocks.inviteGet.mockRejectedValue(new Error("nope"));
    await handler(fakeUser("uid13", "invitee@example.com"));

    const lines = JSON.stringify([...log.info.mock.calls, ...log.error.mock.calls]);
    expect(log.info).toHaveBeenCalled();
    expect(log.error).toHaveBeenCalled();
    expect(lines).not.toContain("@example.com");
  });
});
