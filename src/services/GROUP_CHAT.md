# Group chat API

This AWS SAM service provides Firebase-authenticated group management, invitations, and chat using API Gateway HTTP API, Lambda, and DynamoDB.

## Routes

All routes require an `Authorization: Bearer <Firebase ID token>` header.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/groups` | List groups for the signed-in Firebase user |
| `POST` | `/groups` | Create a group; the caller becomes its owner |
| `GET` | `/groups/{groupId}/members` | List group member profiles and roles |
| `GET` | `/groups/{groupId}/users?q=...` | Search the Users table by name or email; owner/admin only |
| `PATCH` | `/groups/{groupId}` | Rename a group; owner or admin |
| `DELETE` | `/groups/{groupId}` | Delete group, members, invitations, and chat; owner only |
| `PATCH` | `/groups/{groupId}/members/{userId}` | Change a member's role |
| `DELETE` | `/groups/{groupId}/members/{userId}` | Remove a member |
| `GET` | `/groups/{groupId}/invitations` | List pending invitations; owner or admin |
| `POST` | `/groups/{groupId}/invitations` | Create an in-app invitation for a Users account, or email an external address |
| `DELETE` | `/groups/{groupId}/invitations/{invitationId}` | Cancel a pending invitation; owner or admin |
| `GET` | `/invitations` | List invitations for the signed-in, verified email |
| `POST` | `/invitations/{invitationId}/accept` | Accept an invitation and join a group |
| `DELETE` | `/invitations/{invitationId}` | Decline an invitation |
| `POST` | `/push-token` | Register the signed-in user's Expo push token |
| `DELETE` | `/push-token` | Remove the signed-in user's Expo push token |
| `GET` | `/groups/{groupId}/messages?limit=50&cursor=...` | List group messages |
| `POST` | `/groups/{groupId}/messages` | Send `{ "text": "..." }` as the signed-in user |

Messages are limited to 1,000 characters, and list page size is limited to 100. The API derives the sender ID and display name from the verified Firebase token; clients cannot choose a sender identity. Membership is checked on every message operation.

Invitations are bound to a normalized email address. A recipient must sign in with that address, verify it in Firebase, and accept in the app; sending an invitation does not grant membership. Owners and admins can invite regular members and manage regular members. Only the owner can grant admin roles, change or remove admins, or delete a group.

Group owners and admins can search the `Users` table by name or email to select registered accounts; these recipients get an in-app invitation and a push notification on devices where they enabled notifications. Tapping the notification opens **Groups > Management > Invitations for you**, where they can accept or decline. If no device is registered or push delivery fails, the invitation remains available in the app and the sender sees that the notification was not delivered. Addresses not found in `Users` are treated as external: SES sends them an email, and the invitation is stored only after SES accepts the send. If SES rejects the message, no pending invitation is left behind. Directory search returns only a user's ID, name, and email and scans the current small `Users` table; add a search index if that directory grows substantially. Group members can see only profiles for members of their group.

## Deploy

Prerequisites: AWS CLI configured with a deployment role, AWS SAM CLI, Node.js 22+, and a Firebase project ID. The deployment identity needs permission to update the stack, upload the SAM package to S3, configure IAM, and set the invitation sender parameter.

Android push notifications require an Expo/EAS project ID and FCM v1 credentials configured for the Android app. Rebuild and reinstall the Android development client after adding the `expo-notifications` config plugin. Set `extra.enableGroupInvitationPush` to `true` in `app.json` to enable registration; it is `false` by default so the app can be showcased without FCM setup. Each signed-in user must allow Android notifications; the app registers its Expo push token with the group-chat API and unregisters it on logout.

From the app root, install both app and service workspace dependencies once and run the group-chat tests:

```powershell
npm install
npm run test:group-chat

Push-Location src/services
$env:PATH = "$(Resolve-Path ..\..\node_modules\.bin);$env:PATH"
& 'C:\Program Files\Amazon\AWSSAMCLI\bin\sam.cmd' build --template-file groupChat.template.yaml
& 'C:\Program Files\Amazon\AWSSAMCLI\bin\sam.cmd' deploy --guided --template-file .aws-sam/build/template.yaml
Pop-Location
```

During guided deployment:

1. Choose the AWS region for the API, Lambdas, and DynamoDB table.
2. Provide `FirebaseProjectId` as the Firebase project ID (not a Firebase API key).
3. Set `AllowedOrigins` to the exact app origins, comma-separated.
4. Set `InvitationSenderEmail` to an SES-verified email identity. `NOT_CONFIGURED` disables external email invitations; in-app invitations to Users table accounts still work.
5. SES sandbox accounts can only send external email to individually verified recipients. Request SES production access to email arbitrary external invitees.
6. After deployment, copy the `GroupChatApiUrl` output. This is the API base URL; do not append credentials or AWS key/value assignments to it.

SAM creates the group table and its GSIs, enables point-in-time recovery and encryption, configures API Gateway CORS, and grants the chat Lambda access to the group table, the existing `Users` table, and SES `SendEmail` only when `ses:FromAddress` matches the configured sender. SES is called only for external addresses not found in `Users`; SES still enforces sender verification and sandbox recipient restrictions. AWS credentials do not belong in the mobile app.

## Smoke test

Obtain a Firebase ID token for a signed-in test user. Do not put the token in source control or share it.

```powershell
$api = "https://YOUR_API_ID.execute-api.YOUR_REGION.amazonaws.com"
$headers = @{ Authorization = "Bearer YOUR_FIREBASE_ID_TOKEN" }
$group = Invoke-RestMethod -Method Post -Uri "$api/groups" -Headers $headers -ContentType "application/json" -Body '{"name":"Test hikers"}'
$groupId = $group.group.groupId
Invoke-RestMethod -Method Post -Uri "$api/groups/$groupId/invitations" -Headers $headers -ContentType "application/json" -Body '{"email":"hiker@example.com","role":"member"}'
Invoke-RestMethod -Method Get -Uri "$api/groups/$groupId/members" -Headers $headers
Invoke-RestMethod -Method Post -Uri "$api/groups/$groupId/messages" -Headers $headers -ContentType "application/json" -Body '{"text":"Hello from the group chat"}'
```

Invitees must sign in with the invited, verified email and accept the invitation from the Management tab. Client-supplied Firebase UIDs are never accepted as proof of invitee identity.

## DynamoDB layout

The group table uses `PK` / `SK` as its primary key:

- Group metadata: `PK=GROUP#{groupId}`, `SK=META`
- Membership: `PK=GROUP#{groupId}`, `SK=MEMBER#{userId}`, `GSI1PK=USER#{userId}`, `GSI1SK=GROUP#{groupId}`
- Invitation: `PK=GROUP#{groupId}`, `SK=INVITE#{invitationId}`, `GSI2PK=EMAIL#{lowercaseEmail}`, `GSI2SK=INVITE#{sentTime}#{invitationId}`
- Message: `PK=GROUP#{groupId}`, `SK=MESSAGE#{sentTime}#{messageId}`

## App integration

The mobile API client and Lambda handler modules live in the existing `src/services` directory. The SAM template is `src/services/groupChat.template.yaml`; backend tests live beside the handler. `src/services/package.json` contains server-only dependencies, while the root lockfile is authoritative.

The React Native group screens call the API through `src/services/groupChatService.js`. Configure `EXPO_PUBLIC_GROUP_CHAT_API_URL` in the app's local `.env`, then restart Expo. Groups, members, roles, invitations, and messages sync with AWS. Itineraries remain device-local, although sharing an itinerary to chat posts an AWS-backed message.
