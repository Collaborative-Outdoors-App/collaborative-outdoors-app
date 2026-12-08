"use strict";

const { randomUUID } = require("node:crypto");
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const {
  DynamoDBDocumentClient,
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
} = require("@aws-sdk/lib-dynamodb");
const { SendEmailCommand, SESv2Client } = require("@aws-sdk/client-sesv2");

const TABLE_NAME = process.env.GROUP_CHAT_TABLE;
const USERS_TABLE_NAME = process.env.USERS_TABLE || "Users";
const INVITATION_SENDER_EMAIL = process.env.INVITATION_SENDER_EMAIL;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const ses = new SESv2Client({});

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  };
}

function getUser(event) {
  const user = event.requestContext?.authorizer?.lambda;
  if (!user || typeof user.userId !== "string" || !user.userId) {
    throw new HttpError(401, "Authentication is required.");
  }
  return user;
}

function parseBody(body) {
  if (typeof body !== "string") {
    throw new HttpError(400, "A JSON request body is required.");
  }
  try {
    const value = JSON.parse(body);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Body must be an object.");
    }
    return value;
  } catch {
    throw new HttpError(400, "Request body must be valid JSON.");
  }
}

function getGroupId(event) {
  const groupId = event.pathParameters?.groupId;
  if (typeof groupId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(groupId)) {
    throw new HttpError(400, "A valid group ID is required.");
  }
  return groupId;
}

function getPageSize(value) {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  const size = Number(value);
  if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
    throw new HttpError(400, `limit must be an integer between 1 and ${MAX_PAGE_SIZE}.`);
  }
  return size;
}

function encodeCursor(key) {
  return key ? Buffer.from(JSON.stringify(key)).toString("base64url") : null;
}

function decodeCursor(cursor, groupId) {
  if (!cursor) return undefined;
  if (typeof cursor !== "string" || cursor.length > 2048) {
    throw new HttpError(400, "Invalid pagination cursor.");
  }
  try {
    const key = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      key?.PK !== `GROUP#${groupId}` ||
      typeof key?.SK !== "string" ||
      !key.SK.startsWith("MESSAGE#")
    ) {
      throw new Error("Cursor key does not match the group.");
    }
    return key;
  } catch {
    throw new HttpError(400, "Invalid pagination cursor.");
  }
}

function getDisplayName(user) {
  const name = user.name.trim();
  if (name) return name;
  return user.email || "Group member";
}

async function getMembership(groupId, userId, client, tableName) {
  const [result, group] = await Promise.all([
    client.send(new GetCommand({
      TableName: tableName,
      Key: { PK: `GROUP#${groupId}`, SK: `MEMBER#${userId}` },
      ConsistentRead: true,
    })),
    client.send(new GetCommand({
      TableName: tableName,
      Key: { PK: `GROUP#${groupId}`, SK: "META" },
      ConsistentRead: true,
    })),
  ]);
  if (!group.Item || group.Item.status === "deleting") {
    throw new HttpError(404, "Group not found.");
  }
  if (!result.Item) throw new HttpError(403, "You are not a member of this group.");
  return result.Item;
}

async function getGroup(groupId, client, tableName, allowDeleting = false) {
  const result = await client.send(new GetCommand({
    TableName: tableName,
    Key: { PK: `GROUP#${groupId}`, SK: "META" },
    ConsistentRead: true,
  }));
  if (!result.Item || (!allowDeleting && result.Item.status === "deleting")) {
    throw new HttpError(404, "Group not found.");
  }
  return result.Item;
}

async function requireManager(groupId, user, client, tableName) {
  const [group, membership] = await Promise.all([
    getGroup(groupId, client, tableName),
    getMembership(groupId, user.userId, client, tableName),
  ]);
  if (membership.role !== "owner" && membership.role !== "admin") {
    throw new HttpError(403, "Only group owners and admins can manage this group.");
  }
  return { group, membership };
}

function getInviteeEmail(user, requireVerified = false) {
  const email = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(403, "Your verified account email is required for invitations.");
  }
  if (requireVerified && user.emailVerified !== true) {
    throw new HttpError(403, "Verify your account email before accepting invitations.");
  }
  return email;
}

function membershipItem(groupId, groupName, userId, role, joinedAt) {
  return {
    PK: `GROUP#${groupId}`,
    SK: `MEMBER#${userId}`,
    GSI1PK: `USER#${userId}`,
    GSI1SK: `GROUP#${groupId}`,
    groupId,
    groupName,
    userId,
    role,
    joinedAt,
  };
}

async function listGroups(user, client, tableName) {
  const result = await client.send(new QueryCommand({
    TableName: tableName,
    IndexName: "UserGroupsIndex",
    KeyConditionExpression: "GSI1PK = :userKey",
    ExpressionAttributeValues: { ":userKey": `USER#${user.userId}` },
    Limit: MAX_PAGE_SIZE,
  }));
  const groups = await Promise.all((result.Items || []).map(async (item) => {
    const group = await client.send(new GetCommand({
      TableName: tableName,
      Key: { PK: `GROUP#${item.groupId}`, SK: "META" },
    }));
    return group.Item && group.Item.status !== "deleting"
      ? {
        groupId: item.groupId,
        name: group.Item.name,
        role: item.role,
        joinedAt: item.joinedAt,
      }
      : null;
  }));
  return jsonResponse(200, {
    groups: groups.filter(Boolean),
  });
}

async function createGroup(user, body, client, tableName) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 60) {
    throw new HttpError(400, "Group name must be between 1 and 60 characters.");
  }

  const groupId = randomUUID();
  const createdAt = new Date().toISOString();
  const group = {
    PK: `GROUP#${groupId}`,
    SK: "META",
    groupId,
    name,
    ownerUserId: user.userId,
    createdAt,
  };

  await client.send(new TransactWriteCommand({
    TransactItems: [
      {
        Put: {
          TableName: tableName,
          Item: group,
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
      {
        Put: {
          TableName: tableName,
          Item: membershipItem(groupId, name, user.userId, "owner", createdAt),
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
    ],
  }));

  return jsonResponse(201, {
    group: { groupId, name, role: "owner", createdAt },
  });
}

async function findUserByEmail(email, client, usersTableName = USERS_TABLE_NAME) {
  let ExclusiveStartKey;
  do {
    const result = await client.send(new ScanCommand({
      TableName: usersTableName,
      ProjectionExpression: "#uid, #email, #first, #last",
      ExpressionAttributeNames: {
        "#uid": "uid",
        "#email": "email",
        "#first": "firstName",
        "#last": "lastName",
      },
      FilterExpression: "attribute_exists(#email)",
      ...(ExclusiveStartKey ? { ExclusiveStartKey } : {}),
    }));
    const match = (result.Items || []).find(
      (item) => typeof item.email === "string" && item.email.trim().toLowerCase() === email,
    );
    if (match) return match;
    ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return null;
}

async function searchUsers(user, groupId, query, client, tableName, usersTableName = USERS_TABLE_NAME) {
  await requireManager(groupId, user, client, tableName);
  const searchTerm = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (searchTerm.length < 2 || searchTerm.length > 100) {
    throw new HttpError(400, "Search with between 2 and 100 characters.");
  }

  const matches = [];
  let ExclusiveStartKey;
  do {
    const result = await client.send(new ScanCommand({
      TableName: usersTableName,
      ProjectionExpression: "#uid, #email, #first, #last",
      ExpressionAttributeNames: {
        "#uid": "uid",
        "#email": "email",
        "#first": "firstName",
        "#last": "lastName",
      },
      FilterExpression: "attribute_exists(#email)",
      Limit: 100,
      ...(ExclusiveStartKey ? { ExclusiveStartKey } : {}),
    }));

    for (const candidate of result.Items || []) {
      const email = typeof candidate.email === "string" ? candidate.email.trim().toLowerCase() : "";
      const firstName = typeof candidate.firstName === "string" ? candidate.firstName.trim() : "";
      const lastName = typeof candidate.lastName === "string" ? candidate.lastName.trim() : "";
      const name = `${firstName} ${lastName}`.trim();
      if (
        candidate.uid !== user.userId &&
        email &&
        (email.includes(searchTerm) || name.toLowerCase().includes(searchTerm))
      ) {
        matches.push({
          userId: candidate.uid,
          email,
          name: name || email,
        });
        if (matches.length === 20) break;
      }
    }

    if (matches.length === 20) break;
    ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);

  matches.sort((left, right) => left.name.localeCompare(right.name));
  return jsonResponse(200, { users: matches });
}

async function listMembers(user, groupId, client, tableName, usersTableName = USERS_TABLE_NAME) {
  await getMembership(groupId, user.userId, client, tableName);
  const result = await client.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: "PK = :groupKey AND begins_with(SK, :memberPrefix)",
    ExpressionAttributeValues: {
      ":groupKey": `GROUP#${groupId}`,
      ":memberPrefix": "MEMBER#",
    },
    Limit: MAX_PAGE_SIZE,
  }));
  const members = await Promise.all((result.Items || []).map(async (item) => {
    const profile = await client.send(new GetCommand({
      TableName: usersTableName,
      Key: { uid: item.userId },
      ProjectionExpression: "uid, email, firstName, lastName",
    }));
    const userProfile = profile.Item || {};
    const name = [userProfile.firstName, userProfile.lastName].filter(Boolean).join(" ");
    return {
      userId: item.userId,
      email: userProfile.email || "",
      firstName: userProfile.firstName || "",
      lastName: userProfile.lastName || "",
      name: name || userProfile.email || "Group member",
      role: item.role,
      joinedAt: item.joinedAt,
    };
  }));
  return jsonResponse(200, { members });
}

async function listGroupInvitations(user, groupId, client, tableName) {
  await requireManager(groupId, user, client, tableName);
  const result = await client.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: "PK = :groupKey AND begins_with(SK, :invitePrefix)",
    ExpressionAttributeValues: {
      ":groupKey": `GROUP#${groupId}`,
      ":invitePrefix": "INVITE#",
    },
    Limit: MAX_PAGE_SIZE,
  }));
  return jsonResponse(200, {
    invitations: (result.Items || [])
      .filter((item) => item.status === "pending")
      .map(({ PK, SK, GSI2PK, GSI2SK, inviteeUserId, ...invitation }) => ({
        ...invitation,
        registered: Boolean(inviteeUserId),
      })),
  });
}

async function listMyInvitations(user, client, tableName) {
  const email = getInviteeEmail(user, true);
  const result = await client.send(new QueryCommand({
    TableName: tableName,
    IndexName: "InviteeEmailIndex",
    KeyConditionExpression: "GSI2PK = :emailKey",
    ExpressionAttributeValues: { ":emailKey": `EMAIL#${email}` },
    Limit: MAX_PAGE_SIZE,
  }));
  return jsonResponse(200, {
    invitations: (result.Items || [])
      .filter((item) => item.status === "pending")
      .map(({ PK, SK, GSI2PK, GSI2SK, ...invitation }) => invitation),
  });
}

function validatePushToken(token) {
  return typeof token === "string"
    && token.length <= 512
    && /^(ExponentPushToken|ExpoPushToken)\[[^\]\s]{1,500}\]$/.test(token);
}

async function registerPushToken(user, body, client, tableName) {
  const token = body.token;
  if (!validatePushToken(token)) {
    throw new HttpError(400, "A valid Expo push token is required.");
  }
  await client.send(new PutCommand({
    TableName: tableName,
    Item: {
      PK: `USER#${user.userId}`,
      SK: `PUSH#${token}`,
      userId: user.userId,
      token,
      updatedAt: new Date().toISOString(),
    },
  }));
  return jsonResponse(200, { registered: true });
}

async function unregisterPushToken(user, body, client, tableName) {
  const token = body.token;
  if (!validatePushToken(token)) {
    throw new HttpError(400, "A valid Expo push token is required.");
  }
  await client.send(new DeleteCommand({
    TableName: tableName,
    Key: { PK: `USER#${user.userId}`, SK: `PUSH#${token}` },
  }));
  return jsonResponse(200, { removed: true });
}

async function sendExpoPush(tokens, notification, services = {}) {
  const messages = tokens.map((token) => ({
    to: token.token,
    sound: "default",
    channelId: "default",
    title: notification.title,
    body: notification.body,
    data: notification.data,
  }));
  if (services.sendPush) return services.sendPush(messages);
  const response = await (services.fetch || fetch)("https://exp.host/--/api/v2/push/send", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(messages),
  });
  if (!response.ok) {
    throw new Error(`Expo Push Service returned HTTP ${response.status}.`);
  }
  return response.json();
}

async function sendInvitation(user, groupId, body, client, tableName, services = {}) {
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  const role = body.role === undefined ? "member" : body.role;
  if (role !== "member" && role !== "admin") {
    throw new HttpError(400, "Invitation role must be member or admin.");
  }
  const { group, membership } = await requireManager(groupId, user, client, tableName);
  if (role === "admin" && membership.role !== "owner") {
    throw new HttpError(403, "Only the group owner can invite an admin.");
  }
  if (email === getInviteeEmail(user)) {
    throw new HttpError(400, "You cannot invite yourself.");
  }

  const invitee = await findUserByEmail(email, client, services.usersTable || USERS_TABLE_NAME);
  if (invitee?.uid === user.userId) {
    throw new HttpError(400, "You cannot invite yourself.");
  }
  if (invitee) {
    const existing = await client.send(new GetCommand({
      TableName: tableName,
      Key: { PK: `GROUP#${groupId}`, SK: `MEMBER#${invitee.uid}` },
    }));
    if (existing.Item) throw new HttpError(409, "That person is already a group member.");
  }

  const duplicate = await client.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: "PK = :groupKey AND begins_with(SK, :invitePrefix)",
    ExpressionAttributeValues: {
      ":groupKey": `GROUP#${groupId}`,
      ":invitePrefix": "INVITE#",
    },
    ConsistentRead: true,
  }));
  if ((duplicate.Items || []).some(
    (item) => item.status === "pending" && item.inviteeEmail === email,
  )) {
    throw new HttpError(409, "There is already a pending invitation for that email.");
  }

  if (!invitee && (!INVITATION_SENDER_EMAIL || INVITATION_SENDER_EMAIL === "NOT_CONFIGURED")) {
    throw new HttpError(503, "External email invitations are not configured. Invite an existing Users table account or configure an SES sender.");
  }

  const invitationId = randomUUID();
  const invitedAt = new Date().toISOString();
  const invitation = {
    PK: `GROUP#${groupId}`,
    SK: `INVITE#${invitationId}`,
    groupId,
    groupName: group.name,
    invitationId,
    inviteeEmail: email,
    ...(invitee?.uid ? { inviteeUserId: invitee.uid } : {}),
    role,
    status: "pending",
    invitedAt,
    invitedBy: user.userId,
    GSI2PK: `EMAIL#${email}`,
    GSI2SK: `INVITE#${invitedAt}#${invitationId}`,
  };

  await client.send(new PutCommand({
    TableName: tableName,
    Item: invitation,
    ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
  }));
  let notificationStatus = "not_applicable";
  if (invitee) {
    notificationStatus = "no_device";
    try {
      const pushTokenResult = await client.send(new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :userKey AND begins_with(SK, :pushPrefix)",
        ConsistentRead: true,
        ExpressionAttributeValues: {
          ":userKey": `USER#${invitee.uid}`,
          ":pushPrefix": "PUSH#",
        },
        Limit: MAX_PAGE_SIZE,
      }));
      const pushTokens = pushTokenResult.Items || [];
      if (pushTokens.length) {
        const pushResult = await sendExpoPush(pushTokens, {
          title: "Group invitation",
          body: "You have a new group invitation. Open the app to review and accept.",
          data: { type: "group_invitation", groupId, invitationId },
        }, services);
        const tickets = Array.isArray(pushResult.data) ? pushResult.data : [];
        notificationStatus = tickets.some((ticket) => ticket.status === "ok") ? "sent" : "failed";
        await Promise.all(tickets.map(async (ticket, index) => {
          if (ticket.status === "error" && ticket.details?.error === "DeviceNotRegistered") {
            const pushToken = pushTokens[index];
            await client.send(new DeleteCommand({
              TableName: tableName,
              Key: { PK: pushToken.PK, SK: pushToken.SK },
              ConditionExpression: "attribute_exists(userId) AND userId = :userId",
              ExpressionAttributeValues: { ":userId": invitee.uid },
            }));
          }
        }));
      }
    } catch (error) {
      notificationStatus = "failed";
      console.error("Could not send group invitation push notification:", error);
    }
  }
  if (!invitee) {
    try {
      await (services.ses || ses).send(new SendEmailCommand({
        FromEmailAddress: INVITATION_SENDER_EMAIL,
        Destination: { ToAddresses: [email] },
        Content: {
          Simple: {
            Subject: { Data: `Invitation to join ${group.name}`, Charset: "UTF-8" },
            Body: {
              Text: {
                Data: `You have been invited to join "${group.name}" in Collaborative Outdoors as a ${role}.\n\nSign in to the Collaborative Outdoors app with this email address, open Groups > Management, and accept the invitation.\n\nIf you do not have an account yet, create one with this email address first.`,
                Charset: "UTF-8",
              },
            },
          },
        },
      }));
    } catch (error) {
      try {
        await client.send(new DeleteCommand({
          TableName: tableName,
          Key: { PK: invitation.PK, SK: invitation.SK },
          ConditionExpression: "#status = :pending",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":pending": "pending" },
        }));
      } catch (cleanupError) {
        console.error("Could not remove invitation after SES send failure:", cleanupError);
      }
      if (error.name === "AccessDeniedException") {
        throw new HttpError(503, "SES denied this external invitation email. Check the configured sender address and Lambda SES permissions.");
      }
      if (error.name === "MessageRejected" || error.name === "NotFoundException") {
        throw new HttpError(503, "SES rejected this external invitation. Verify the sender and recipient addresses; sandbox mode only allows verified recipients.");
      }
      throw error;
    }
  }

  const { PK, SK, GSI2PK, GSI2SK, inviteeUserId, ...publicInvitation } = invitation;
  publicInvitation.registered = Boolean(invitee);
  publicInvitation.delivery = invitee ? "in_app" : "email";
  publicInvitation.notificationStatus = notificationStatus;
  return jsonResponse(201, { invitation: publicInvitation });
}

async function changeMemberRole(user, groupId, targetUserId, body, client, tableName) {
  const { membership: actor } = await requireManager(groupId, user, client, tableName);
  const role = body.role;
  if (!targetUserId || targetUserId.length > 128 || (role !== "member" && role !== "admin")) {
    throw new HttpError(400, "A valid member ID and member/admin role are required.");
  }
  const target = await getMembership(groupId, targetUserId, client, tableName);
  if (target.role === "owner") throw new HttpError(409, "The group owner role cannot be changed.");
  if (actor.role !== "owner" && (role === "admin" || target.role === "admin")) {
    throw new HttpError(403, "Only the group owner can grant or change admin roles.");
  }
  await client.send(new UpdateCommand({
    TableName: tableName,
    Key: { PK: `GROUP#${groupId}`, SK: `MEMBER#${targetUserId}` },
    UpdateExpression: "SET #role = :role",
    ConditionExpression: "attribute_exists(PK)",
    ExpressionAttributeNames: { "#role": "role" },
    ExpressionAttributeValues: { ":role": role },
  }));
  return jsonResponse(200, { member: { userId: targetUserId, role } });
}

async function removeMember(user, groupId, targetUserId, client, tableName) {
  const { membership: actor } = await requireManager(groupId, user, client, tableName);
  if (!targetUserId || targetUserId.length > 128 || targetUserId === user.userId) {
    throw new HttpError(400, "A valid other member ID is required.");
  }
  const target = await getMembership(groupId, targetUserId, client, tableName);
  if (target.role === "owner") throw new HttpError(409, "The group owner cannot be removed.");
  if (target.role === "admin" && actor.role !== "owner") {
    throw new HttpError(403, "Only the group owner can remove an admin.");
  }
  await client.send(new DeleteCommand({
    TableName: tableName,
    Key: { PK: `GROUP#${groupId}`, SK: `MEMBER#${targetUserId}` },
    ConditionExpression: "attribute_exists(PK)",
  }));
  return jsonResponse(200, { removed: true });
}

async function cancelInvitation(user, groupId, invitationId, client, tableName) {
  await requireManager(groupId, user, client, tableName);
  if (!invitationId || invitationId.length > 128) throw new HttpError(400, "A valid invitation ID is required.");
  await client.send(new DeleteCommand({
    TableName: tableName,
    Key: { PK: `GROUP#${groupId}`, SK: `INVITE#${invitationId}` },
    ConditionExpression: "#status = :pending",
    ExpressionAttributeNames: { "#status": "status" },
    ExpressionAttributeValues: { ":pending": "pending" },
  }));
  return jsonResponse(200, { cancelled: true });
}

async function respondToInvitation(user, invitationId, accept, client, tableName) {
  const email = getInviteeEmail(user, true);
  const result = await client.send(new QueryCommand({
    TableName: tableName,
    IndexName: "InviteeEmailIndex",
    KeyConditionExpression: "GSI2PK = :emailKey",
    ExpressionAttributeValues: { ":emailKey": `EMAIL#${email}` },
    Limit: MAX_PAGE_SIZE,
  }));
  const invitation = (result.Items || []).find(
    (item) => item.invitationId === invitationId && item.status === "pending",
  );
  if (!invitation) throw new HttpError(404, "Pending invitation not found.");
  if (invitation.inviteeUserId && invitation.inviteeUserId !== user.userId) {
    throw new HttpError(403, "This invitation belongs to another account.");
  }

  if (!accept) {
    await client.send(new DeleteCommand({
      TableName: tableName,
      Key: { PK: invitation.PK, SK: invitation.SK },
      ConditionExpression: "#status = :pending AND inviteeEmail = :email",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":pending": "pending", ":email": email },
    }));
    return jsonResponse(200, { declined: true });
  }

  const group = await getGroup(invitation.groupId, client, tableName);
  const joinedAt = new Date().toISOString();
  await client.send(new TransactWriteCommand({
    TransactItems: [
      {
        Update: {
          TableName: tableName,
          Key: { PK: invitation.PK, SK: invitation.SK },
          UpdateExpression: "SET #status = :accepted, acceptedAt = :joinedAt REMOVE GSI2PK, GSI2SK",
          ConditionExpression: "#status = :pending AND inviteeEmail = :email",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":pending": "pending",
            ":accepted": "accepted",
            ":email": email,
            ":joinedAt": joinedAt,
          },
        },
      },
      {
        Put: {
          TableName: tableName,
          Item: membershipItem(
            invitation.groupId,
            group.name,
            user.userId,
            invitation.role,
            joinedAt,
          ),
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
    ],
  }));
  return jsonResponse(200, {
    accepted: true,
    group: { groupId: invitation.groupId, name: group.name, role: invitation.role },
  });
}

async function renameGroup(user, groupId, body, client, tableName) {
  const { membership } = await requireManager(groupId, user, client, tableName);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 60) throw new HttpError(400, "Group name must be between 1 and 60 characters.");
  await client.send(new UpdateCommand({
    TableName: tableName,
    Key: { PK: `GROUP#${groupId}`, SK: "META" },
    UpdateExpression: "SET #name = :name",
    ConditionExpression: "attribute_exists(PK) AND #status <> :deleting",
    ExpressionAttributeNames: { "#name": "name", "#status": "status" },
    ExpressionAttributeValues: { ":name": name, ":deleting": "deleting" },
  }));
  return jsonResponse(200, {
    group: { groupId, name, role: membership.role },
  });
}

async function deleteGroup(user, groupId, client, tableName) {
  const [membershipResult, group] = await Promise.all([
    client.send(new GetCommand({
      TableName: tableName,
      Key: { PK: `GROUP#${groupId}`, SK: `MEMBER#${user.userId}` },
      ConsistentRead: true,
    })),
    getGroup(groupId, client, tableName, true),
  ]);
  const membership = membershipResult.Item;
  if (!membership) throw new HttpError(403, "You are not a member of this group.");
  if (membership.role !== "owner") throw new HttpError(403, "Only the group owner can delete this group.");
  if (group.status !== "deleting") {
    await client.send(new UpdateCommand({
      TableName: tableName,
      Key: { PK: `GROUP#${groupId}`, SK: "META" },
      UpdateExpression: "SET #status = :deleting",
      ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(#status) OR #status <> :deleting)",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":deleting": "deleting" },
    }));
  }

  let ExclusiveStartKey;
  do {
    const result = await client.send(new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: "PK = :groupKey",
      ExpressionAttributeValues: { ":groupKey": `GROUP#${groupId}` },
      ConsistentRead: true,
      ...(ExclusiveStartKey ? { ExclusiveStartKey } : {}),
    }));
    const items = result.Items || [];
    for (let offset = 0; offset < items.length; offset += 25) {
      let pending = items.slice(offset, offset + 25).map((item) => ({
        DeleteRequest: { Key: { PK: item.PK, SK: item.SK } },
      }));
      let attempts = 0;
      while (pending.length && attempts < 5) {
        const batch = await client.send(new BatchWriteCommand({
          RequestItems: { [tableName]: pending },
        }));
        pending = batch.UnprocessedItems?.[tableName] || [];
        if (pending.length) await new Promise((resolve) => setTimeout(resolve, 50 * (2 ** attempts)));
        attempts += 1;
      }
      if (pending.length) throw new Error("Could not delete all group records.");
    }
    ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);

  return jsonResponse(200, { deleted: true });
}

async function listMessages(user, event, client, tableName) {
  const groupId = getGroupId(event);
  await getMembership(groupId, user.userId, client, tableName);

  const query = event.queryStringParameters || {};
  const cursor = decodeCursor(query.cursor, groupId);
  const result = await client.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: "PK = :groupKey AND begins_with(SK, :messagePrefix)",
    ExpressionAttributeValues: {
      ":groupKey": `GROUP#${groupId}`,
      ":messagePrefix": "MESSAGE#",
    },
    Limit: getPageSize(query.limit),
    ScanIndexForward: false,
    ...(cursor ? { ExclusiveStartKey: cursor } : {}),
  }));

  const messages = (result.Items || []).map((item) => ({
    messageId: item.messageId,
    userId: item.userId,
    firstName: item.firstName,
    lastName: item.lastName,
    text: item.text,
    sentTime: item.sentTime,
  })).reverse();

  return jsonResponse(200, {
    messages,
    nextCursor: encodeCursor(result.LastEvaluatedKey),
  });
}

async function sendMessage(user, event, body, client, tableName) {
  const groupId = getGroupId(event);
  await getMembership(groupId, user.userId, client, tableName);

  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text || text.length > 1000) {
    throw new HttpError(400, "Message text must be between 1 and 1000 characters.");
  }

  const displayName = getDisplayName(user).split(/\s+/);
  const sentTime = new Date().toISOString();
  const message = {
    PK: `GROUP#${groupId}`,
    SK: `MESSAGE#${sentTime}#${randomUUID()}`,
    messageId: randomUUID(),
    groupId,
    userId: user.userId,
    firstName: displayName[0],
    lastName: displayName.slice(1).join(" "),
    text,
    sentTime,
  };

  await client.send(new PutCommand({
    TableName: tableName,
    Item: message,
    ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
  }));

  const { PK, SK, ...publicMessage } = message;
  return jsonResponse(201, { message: publicMessage });
}

async function routeRequest(event, client = dynamo, tableName = TABLE_NAME, services = {}) {
  const user = getUser(event);
  const method = event.requestContext?.http?.method;
  const routeKey = event.routeKey;

  if (routeKey === "GET /groups" && method === "GET") {
    return listGroups(user, client, tableName);
  }
  if (routeKey === "POST /groups" && method === "POST") {
    return createGroup(user, parseBody(event.body), client, tableName);
  }
  if (routeKey === "GET /groups/{groupId}/members" && method === "GET") {
    return listMembers(user, getGroupId(event), client, tableName, services.usersTable || USERS_TABLE_NAME);
  }
  if (routeKey === "GET /groups/{groupId}/users" && method === "GET") {
    return searchUsers(
      user,
      getGroupId(event),
      event.queryStringParameters?.q,
      client,
      tableName,
      services.usersTable || USERS_TABLE_NAME,
    );
  }
  if (routeKey === "PATCH /groups/{groupId}" && method === "PATCH") {
    return renameGroup(user, getGroupId(event), parseBody(event.body), client, tableName);
  }
  if (routeKey === "DELETE /groups/{groupId}" && method === "DELETE") {
    return deleteGroup(user, getGroupId(event), client, tableName);
  }
  if (routeKey === "GET /groups/{groupId}/invitations" && method === "GET") {
    return listGroupInvitations(user, getGroupId(event), client, tableName);
  }
  if (routeKey === "POST /groups/{groupId}/invitations" && method === "POST") {
    return sendInvitation(user, getGroupId(event), parseBody(event.body), client, tableName, services);
  }
  if (routeKey === "DELETE /groups/{groupId}/invitations/{invitationId}" && method === "DELETE") {
    return cancelInvitation(
      user,
      getGroupId(event),
      event.pathParameters?.invitationId,
      client,
      tableName,
    );
  }
  if (routeKey === "PATCH /groups/{groupId}/members/{userId}" && method === "PATCH") {
    return changeMemberRole(
      user,
      getGroupId(event),
      event.pathParameters?.userId,
      parseBody(event.body),
      client,
      tableName,
    );
  }
  if (routeKey === "DELETE /groups/{groupId}/members/{userId}" && method === "DELETE") {
    return removeMember(
      user,
      getGroupId(event),
      event.pathParameters?.userId,
      client,
      tableName,
    );
  }
  if (routeKey === "GET /invitations" && method === "GET") {
    return listMyInvitations(user, client, tableName);
  }
  if (routeKey === "POST /push-token" && method === "POST") {
    return registerPushToken(user, parseBody(event.body), client, tableName);
  }
  if (routeKey === "DELETE /push-token" && method === "DELETE") {
    return unregisterPushToken(user, parseBody(event.body), client, tableName);
  }
  if (routeKey === "POST /invitations/{invitationId}/accept" && method === "POST") {
    return respondToInvitation(user, event.pathParameters?.invitationId, true, client, tableName);
  }
  if (routeKey === "DELETE /invitations/{invitationId}" && method === "DELETE") {
    return respondToInvitation(user, event.pathParameters?.invitationId, false, client, tableName);
  }
  if (routeKey === "GET /groups/{groupId}/messages" && method === "GET") {
    return listMessages(user, event, client, tableName);
  }
  if (routeKey === "POST /groups/{groupId}/messages" && method === "POST") {
    return sendMessage(user, event, parseBody(event.body), client, tableName);
  }

  throw new HttpError(404, "Route not found.");
}

async function handler(event) {
  if (!TABLE_NAME) {
    console.error("GROUP_CHAT_TABLE is not configured.");
    return jsonResponse(500, { error: "Group chat service is not configured." });
  }

  try {
    return await routeRequest(event);
  } catch (error) {
    if (error instanceof HttpError) {
      return jsonResponse(error.statusCode, { error: error.message });
    }

    console.error("Group chat request failed:", error);
    return jsonResponse(500, { error: "The group chat request could not be completed." });
  }
}

module.exports = {
  handler,
  _test: {
    decodeCursor,
    encodeCursor,
    getPageSize,
    getGroupId,
    parseBody,
    membershipItem,
    routeRequest,
    HttpError,
  },
};
