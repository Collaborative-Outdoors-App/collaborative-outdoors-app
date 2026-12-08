"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
} = require("@aws-sdk/lib-dynamodb");
process.env.GROUP_CHAT_TABLE = "unit-test-group-chat";
process.env.USERS_TABLE = "unit-test-users";
process.env.INVITATION_SENDER_EMAIL = "verified@example.com";
const {
  handler,
  _test: {
    decodeCursor,
    encodeCursor,
    getGroupId,
    getPageSize,
    membershipItem,
    parseBody,
    routeRequest,
    HttpError,
  },
} = require("./handler");

const authenticatedUser = {
  userId: "firebase-user-1",
  email: "hiker@example.com",
  name: "Riley Hiker",
};

function request(routeKey, method, properties = {}) {
  return {
    routeKey,
    ...properties,
    requestContext: {
      http: { method },
      authorizer: { lambda: authenticatedUser },
    },
  };
}

test("chat routes require an authenticated API Gateway authorizer context", async () => {
  const response = await handler({
    routeKey: "GET /groups",
    requestContext: { http: { method: "GET" } },
  });
  assert.equal(response.statusCode, 401);
  assert.deepEqual(JSON.parse(response.body), { error: "Authentication is required." });
});

test("creating a group stores its owner membership atomically", async () => {
  let transaction;
  const client = {
    async send(command) {
      assert.ok(command instanceof TransactWriteCommand);
      transaction = command.input.TransactItems;
      return {};
    },
  };

  const response = await routeRequest(
    request("POST /groups", "POST", { body: '{"name":"Weekend hikers"}' }),
    client,
    "test-table",
  );
  const result = JSON.parse(response.body);
  assert.equal(response.statusCode, 201);
  assert.equal(result.group.name, "Weekend hikers");
  assert.equal(transaction.length, 2);
  assert.equal(transaction[1].Put.Item.userId, authenticatedUser.userId);
  assert.equal(transaction[1].Put.Item.role, "owner");
});

test("sending a message requires membership and derives sender from verified identity", async () => {
  let storedMessage;
  const client = {
    async send(command) {
      if (command instanceof GetCommand) {
        return {
          Item: membershipItem("group-1", "Weekend hikers", authenticatedUser.userId, "member", "now"),
        };
      }
      assert.ok(command instanceof PutCommand);
      storedMessage = command.input.Item;
      return {};
    },
  };

  const response = await routeRequest(
    request("POST /groups/{groupId}/messages", "POST", {
      pathParameters: { groupId: "group-1" },
      body: '{"text":"  Hello hikers  ","userId":"someone-else","firstName":"Imposter"}',
    }),
    client,
    "test-table",
  );
  const result = JSON.parse(response.body);

  assert.equal(response.statusCode, 201);
  assert.equal(result.message.userId, authenticatedUser.userId);
  assert.equal(result.message.firstName, "Riley");
  assert.equal(result.message.lastName, "Hiker");
  assert.equal(result.message.text, "Hello hikers");
  assert.equal(storedMessage.PK, "GROUP#group-1");
  assert.match(storedMessage.SK, /^MESSAGE#/);
});

test("non-members cannot read group messages", async () => {
  const client = {
    async send(command) {
      if (command instanceof GetCommand && command.input.Key.SK === "META") {
        return { Item: { groupId: "group-1", name: "Weekend hikers" } };
      }
      return {};
    },
  };
  await assert.rejects(
    routeRequest(
      request("GET /groups/{groupId}/messages", "GET", {
        pathParameters: { groupId: "group-1" },
      }),
      client,
      "test-table",
    ),
    (error) => error.statusCode === 403,
  );
});

test("listing members returns profiles only for members of the requested group", async () => {
  const client = {
    async send(command) {
      if (command instanceof GetCommand && command.input.Key.SK === "META") {
        return { Item: { groupId: "group-1", name: "Weekend hikers" } };
      }
      if (command instanceof GetCommand && command.input.TableName === "unit-test-users") {
        return { Item: { uid: "member-2", email: "member@example.com", firstName: "Casey", lastName: "Hiker" } };
      }
      if (command instanceof GetCommand) {
        return { Item: membershipItem("group-1", "Weekend hikers", authenticatedUser.userId, "owner", "now") };
      }
      assert.ok(command instanceof QueryCommand);
      return {
        Items: [
          membershipItem("group-1", "Weekend hikers", "member-2", "member", "joined"),
        ],
      };
    },
  };
  const response = await routeRequest(
    request("GET /groups/{groupId}/members", "GET", { pathParameters: { groupId: "group-1" } }),
    client,
    "test-table",
  );
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body).members[0], {
    userId: "member-2",
    email: "member@example.com",
    firstName: "Casey",
    lastName: "Hiker",
    name: "Casey Hiker",
    role: "member",
    joinedAt: "joined",
  });
});

test("group managers can search user profiles by name or email without exposing unrelated fields", async () => {
  const client = {
    async send(command) {
      if (command instanceof GetCommand && command.input.Key.SK === "META") {
        return { Item: { groupId: "group-1", name: "Weekend hikers" } };
      }
      if (command instanceof GetCommand) {
        return {
          Item: membershipItem("group-1", "Weekend hikers", authenticatedUser.userId, "owner", "now"),
        };
      }
      assert.ok(command instanceof ScanCommand);
      assert.equal(command.input.TableName, "unit-test-users");
      return {
        Items: [
          {
            uid: "invitee-1",
            email: "dalia.sawyer813@copper-lane.net",
            firstName: "Dalia",
            lastName: "Sawyer",
            privateProfileField: "not returned",
          },
          {
            uid: authenticatedUser.userId,
            email: authenticatedUser.email,
            firstName: "Current",
            lastName: "User",
          },
          { uid: "no-email", firstName: "Dalia", lastName: "No Email" },
        ],
      };
    },
  };
  const response = await routeRequest(
    request("GET /groups/{groupId}/users", "GET", {
      pathParameters: { groupId: "group-1" },
      queryStringParameters: { q: "DALIA" },
    }),
    client,
    "test-table",
    { usersTable: "unit-test-users" },
  );
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body).users, [{
    userId: "invitee-1",
    email: "dalia.sawyer813@copper-lane.net",
    name: "Dalia Sawyer",
  }]);
});

test("user directory search requires a manager and a useful query", async () => {
  const client = {
    async send(command) {
      if (command instanceof GetCommand && command.input.Key.SK === "META") {
        return { Item: { groupId: "group-1", name: "Weekend hikers" } };
      }
      if (command instanceof GetCommand) {
        return { Item: membershipItem("group-1", "Weekend hikers", authenticatedUser.userId, "owner", "now") };
      }
      throw new Error("Directory scans are not allowed for non-managers.");
    },
  };
  const nonManagerClient = {
    async send(command) {
      if (command instanceof GetCommand && command.input.Key.SK === "META") {
        return { Item: { groupId: "group-1", name: "Weekend hikers" } };
      }
      if (command instanceof GetCommand) {
        return { Item: membershipItem("group-1", "Weekend hikers", authenticatedUser.userId, "member", "now") };
      }
      throw new Error("Directory scans are not allowed for non-managers.");
    },
  };
  await assert.rejects(
    routeRequest(request("GET /groups/{groupId}/users", "GET", {
      pathParameters: { groupId: "group-1" },
      queryStringParameters: { q: "Dalia" },
    }), nonManagerClient, "test-table"),
    (error) => error.statusCode === 403,
  );
  await assert.rejects(
    routeRequest(request("GET /groups/{groupId}/users", "GET", {
      pathParameters: { groupId: "group-1" },
      queryStringParameters: { q: "D" },
    }), client, "test-table"),
    (error) => error.statusCode === 400,
  );
});

test("inviting an existing Users account creates an in-app invitation for that user", async () => {
  let storedInvitation;
  const client = {
    async send(command) {
      if (command instanceof GetCommand && command.input.Key.SK === "META") {
        return { Item: { groupId: "group-1", name: "Weekend hikers" } };
      }
      if (command instanceof GetCommand && command.input.Key.SK.startsWith("MEMBER#")) {
        if (command.input.Key.SK.endsWith(authenticatedUser.userId)) {
          return { Item: membershipItem("group-1", "Weekend hikers", authenticatedUser.userId, "owner", "now") };
        }
        return {};
      }
      if (command instanceof ScanCommand) {
        return { Items: [{ uid: "invitee-1", email: "friend@example.com", firstName: "Friend" }] };
      }
      if (command instanceof QueryCommand) return { Items: [] };
      assert.ok(command instanceof PutCommand);
      storedInvitation = command.input.Item;
      return {};
    },
  };
  const response = await routeRequest(
    request("POST /groups/{groupId}/invitations", "POST", {
      pathParameters: { groupId: "group-1" },
      body: '{"email":"Friend@Example.com","role":"member"}',
    }),
    client,
    "test-table",
    { usersTable: "unit-test-users" },
  );
  const result = JSON.parse(response.body);
  assert.equal(response.statusCode, 201);
  assert.equal(result.invitation.inviteeEmail, "friend@example.com");
  assert.equal(result.invitation.registered, true);
  assert.equal(result.invitation.delivery, "in_app");
  assert.equal(result.invitation.notificationStatus, "no_device");
  assert.equal(storedInvitation.inviteeUserId, "invitee-1");
  assert.equal(storedInvitation.GSI2PK, "EMAIL#friend@example.com");
});

test("registered invitees with a push token receive an in-app invitation notification", async () => {
  let pushMessages;
  const client = {
    async send(command) {
      if (command instanceof GetCommand && command.input.Key.SK === "META") {
        return { Item: { groupId: "group-1", name: "Weekend hikers" } };
      }
      if (command instanceof GetCommand && command.input.Key.SK.startsWith("MEMBER#")) {
        return command.input.Key.SK.endsWith(authenticatedUser.userId)
          ? { Item: membershipItem("group-1", "Weekend hikers", authenticatedUser.userId, "owner", "now") }
          : {};
      }
      if (command instanceof ScanCommand) {
        return { Items: [{ uid: "invitee-1", email: "friend@example.com", firstName: "Friend" }] };
      }
      if (command instanceof QueryCommand && command.input.ExpressionAttributeValues[":pushPrefix"]) {
        assert.equal(command.input.ConsistentRead, true);
        assert.equal(command.input.ExpressionAttributeValues[":userKey"], "USER#invitee-1");
        return {
          Items: [{
            PK: "USER#invitee-1",
            SK: "PUSH#ExponentPushToken[token-1]",
            token: "ExponentPushToken[token-1]",
            userId: "invitee-1",
          }],
        };
      }
      if (command instanceof QueryCommand) return { Items: [] };
      assert.ok(command instanceof PutCommand);
      return {};
    },
  };
  const response = await routeRequest(
    request("POST /groups/{groupId}/invitations", "POST", {
      pathParameters: { groupId: "group-1" },
      body: '{"email":"friend@example.com"}',
    }),
    client,
    "test-table",
    {
      usersTable: "unit-test-users",
      sendPush: async (messages) => {
        pushMessages = messages;
        return { data: [{ status: "ok" }] };
      },
    },
  );
  const result = JSON.parse(response.body);
  assert.equal(response.statusCode, 201);
  assert.equal(result.invitation.notificationStatus, "sent");
  assert.equal(pushMessages.length, 1);
  assert.equal(pushMessages[0].to, "ExponentPushToken[token-1]");
  assert.equal(pushMessages[0].data.type, "group_invitation");
  assert.equal(pushMessages[0].data.groupId, "group-1");
  assert.equal(pushMessages[0].data.invitationId, result.invitation.invitationId);
});

test("push notification failure leaves the in-app invitation available", async () => {
  const originalError = console.error;
  console.error = () => {};
  const client = {
    async send(command) {
      if (command instanceof GetCommand && command.input.Key.SK === "META") {
        return { Item: { groupId: "group-1", name: "Weekend hikers" } };
      }
      if (command instanceof GetCommand && command.input.Key.SK.startsWith("MEMBER#")) {
        return command.input.Key.SK.endsWith(authenticatedUser.userId)
          ? { Item: membershipItem("group-1", "Weekend hikers", authenticatedUser.userId, "owner", "now") }
          : {};
      }
      if (command instanceof ScanCommand) {
        return { Items: [{ uid: "invitee-1", email: "friend@example.com" }] };
      }
      if (command instanceof QueryCommand && command.input.ExpressionAttributeValues[":pushPrefix"]) {
        return {
          Items: [{
            PK: "USER#invitee-1",
            SK: "PUSH#ExponentPushToken[token-1]",
            token: "ExponentPushToken[token-1]",
          }],
        };
      }
      if (command instanceof QueryCommand) return { Items: [] };
      assert.ok(command instanceof PutCommand);
      return {};
    },
  };
  try {
    const response = await routeRequest(
      request("POST /groups/{groupId}/invitations", "POST", {
        pathParameters: { groupId: "group-1" },
        body: '{"email":"friend@example.com"}',
      }),
      client,
      "test-table",
      {
        usersTable: "unit-test-users",
        sendPush: async () => { throw new Error("Push service unavailable."); },
      },
    );
    const result = JSON.parse(response.body);
    assert.equal(response.statusCode, 201);
    assert.equal(result.invitation.delivery, "in_app");
    assert.equal(result.invitation.notificationStatus, "failed");
  } finally {
    console.error = originalError;
  }
});

test("push tokens are registered only to the authenticated user", async () => {
  let storedToken;
  const client = {
    async send(command) {
      assert.ok(command instanceof PutCommand);
      storedToken = command.input.Item;
      return {};
    },
  };
  const response = await routeRequest(
    request("POST /push-token", "POST", {
      body: '{"token":"ExponentPushToken[token-1]"}',
    }),
    client,
    "test-table",
  );
  assert.equal(response.statusCode, 200);
  assert.equal(storedToken.userId, authenticatedUser.userId);
  assert.equal(storedToken.PK, `USER#${authenticatedUser.userId}`);
  assert.equal(storedToken.SK, "PUSH#ExponentPushToken[token-1]");
});

test("push token registration rejects malformed tokens", async () => {
  await assert.rejects(
    routeRequest(
      request("POST /push-token", "POST", { body: '{"token":"not-a-push-token"}' }),
      { async send() { throw new Error("Invalid push tokens must not be stored."); } },
      "test-table",
    ),
    (error) => error.statusCode === 400,
  );
});

test("users can remove only their own registered push token", async () => {
  const token = "ExponentPushToken[token-1]";
  const client = {
    async send(command) {
      assert.ok(command instanceof DeleteCommand);
      assert.equal(command.input.Key.PK, `USER#${authenticatedUser.userId}`);
      assert.equal(command.input.Key.SK, "PUSH#ExponentPushToken[token-1]");
      return {};
    },
  };
  const response = await routeRequest(
    request("DELETE /push-token", "DELETE", { body: JSON.stringify({ token }) }),
    client,
    "test-table",
  );
  assert.deepEqual(JSON.parse(response.body), { removed: true });
});

test("external email addresses use SES and remain email-bound pending invitations", async () => {
  let storedInvitation;
  let sentEmail;
  const client = {
    async send(command) {
      if (command instanceof GetCommand && command.input.Key.SK === "META") {
        return { Item: { groupId: "group-1", name: "Weekend hikers" } };
      }
      if (command instanceof GetCommand) {
        return { Item: membershipItem("group-1", "Weekend hikers", authenticatedUser.userId, "owner", "now") };
      }
      if (command instanceof ScanCommand) return { Items: [] };
      if (command instanceof QueryCommand) return { Items: [] };
      assert.ok(command instanceof PutCommand);
      storedInvitation = command.input.Item;
      return {};
    },
  };
  const response = await routeRequest(
      request("POST /groups/{groupId}/invitations", "POST", {
        pathParameters: { groupId: "group-1" },
        body: '{"email":"external@example.com"}',
      }),
      client,
      "test-table",
      {
        ses: {
          async send(command) {
            sentEmail = command.input;
            return {};
          },
        },
        usersTable: "unit-test-users",
      },
  );
  const result = JSON.parse(response.body);
  assert.equal(response.statusCode, 201);
  assert.equal(result.invitation.delivery, "email");
  assert.equal(result.invitation.registered, false);
  assert.equal(storedInvitation.inviteeUserId, undefined);
  assert.equal(storedInvitation.inviteeEmail, "external@example.com");
  assert.equal(sentEmail.Destination.ToAddresses[0], "external@example.com");
  assert.equal(sentEmail.FromEmailAddress, "verified@example.com");
});

test("failed SES delivery removes an external invitation", async () => {
  let removed = false;
  const client = {
    async send(command) {
      if (command instanceof GetCommand && command.input.Key.SK === "META") {
        return { Item: { groupId: "group-1", name: "Weekend hikers" } };
      }
      if (command instanceof GetCommand) {
        return { Item: membershipItem("group-1", "Weekend hikers", authenticatedUser.userId, "owner", "now") };
      }
      if (command instanceof ScanCommand || command instanceof QueryCommand) return { Items: [] };
      if (command instanceof PutCommand) return {};
      assert.ok(command instanceof DeleteCommand);
      removed = true;
      return {};
    },
  };
  await assert.rejects(
    routeRequest(
      request("POST /groups/{groupId}/invitations", "POST", {
        pathParameters: { groupId: "group-1" },
        body: '{"email":"external@example.com"}',
      }),
      client,
      "test-table",
      {
        ses: {
          async send() {
            const error = new Error("SES sandbox rejects this recipient.");
            error.name = "MessageRejected";
            throw error;
          },
        },
        usersTable: "unit-test-users",
      },
    ),
    (error) => error.statusCode === 503 && /sandbox mode/.test(error.message),
  );
  assert.equal(removed, true);
});

test("only owners can grant the admin role", async () => {
  const client = {
    async send(command) {
      if (command instanceof GetCommand && command.input.Key.SK === "META") {
        return { Item: { groupId: "group-1", name: "Weekend hikers" } };
      }
      if (command instanceof GetCommand && command.input.Key.SK.endsWith(authenticatedUser.userId)) {
        return { Item: membershipItem("group-1", "Weekend hikers", authenticatedUser.userId, "admin", "now") };
      }
      if (command instanceof GetCommand) {
        return { Item: membershipItem("group-1", "Weekend hikers", "member-2", "member", "now") };
      }
      throw new Error("An admin role update must not be written.");
    },
  };
  await assert.rejects(
    routeRequest(request("PATCH /groups/{groupId}/members/{userId}", "PATCH", {
      pathParameters: { groupId: "group-1", userId: "member-2" },
      body: '{"role":"admin"}',
    }), client, "test-table"),
    (error) => error.statusCode === 403,
  );
});

test("page size defaults and enforces the supported range", () => {
  assert.equal(getPageSize(undefined), 50);
  assert.equal(getPageSize("100"), 100);
  assert.throws(() => getPageSize("0"), HttpError);
  assert.throws(() => getPageSize("101"), HttpError);
  assert.throws(() => getPageSize("1.5"), HttpError);
});

test("group IDs reject unsupported path characters", () => {
  assert.equal(getGroupId({ pathParameters: { groupId: "hike_group-1" } }), "hike_group-1");
  assert.throws(() => getGroupId({ pathParameters: { groupId: "../other" } }), HttpError);
});

test("request bodies must be JSON objects", () => {
  assert.deepEqual(parseBody('{"name":"Weekend hikers"}'), { name: "Weekend hikers" });
  assert.throws(() => parseBody("{"), HttpError);
  assert.throws(() => parseBody("[]"), HttpError);
});

test("message cursors round-trip and are bound to their group", () => {
  const key = { PK: "GROUP#group-1", SK: "MESSAGE#2026-01-01T00:00:00.000Z#abc" };
  const cursor = encodeCursor(key);
  assert.deepEqual(decodeCursor(cursor, "group-1"), key);
  assert.throws(() => decodeCursor(cursor, "group-2"), HttpError);
  assert.throws(() => decodeCursor("not-json", "group-1"), HttpError);
});

test("membership records support user group lookup and group authorization", () => {
  const membership = membershipItem("group-1", "Weekend hikers", "user-1", "owner", "now");
  assert.equal(membership.PK, "GROUP#group-1");
  assert.equal(membership.SK, "MEMBER#user-1");
  assert.equal(membership.GSI1PK, "USER#user-1");
  assert.equal(membership.GSI1SK, "GROUP#group-1");
  assert.equal(membership.role, "owner");
});
