import { useEffect, useMemo, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { GROUPS } from "../constants/groups";
import { CURRENT_USER } from "../constants/currentUser";
import { auth } from "../firebase/firebaseConfig";
import {
  acceptRemoteInvitation,
  cancelRemoteGroupInvitation,
  createRemoteGroup,
  createRemoteGroupInvitation,
  declineRemoteInvitation,
  deleteRemoteGroup,
  getMyRemoteInvitations,
  getRemoteGroupInvitations,
  getRemoteGroupMembers,
  getRemoteGroups,
  isGroupChatApiConfigured,
  removeRemoteMember,
  renameRemoteGroup,
  searchRemoteGroupInviteUsers,
  updateRemoteMemberRole,
} from "../services/groupChatService";

const STORAGE_KEY = "outdoor-collaborative-groups-v1";
const CHAT_STORAGE_KEY = "outdoor-collaborative-group-chats-v1";
const ROLE_OPTIONS = ["member", "admin"];

function getInitials(name) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("");
}

export default function GroupScreen({ navigation, route }) {
  const [groups, setGroups] = useState(GROUPS.groups);
  const [activeTab, setActiveTab] = useState("groups");
  const [selectedGroupId, setSelectedGroupId] = useState(GROUPS.groups[0]?.groupId || null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [renamedGroup, setRenamedGroup] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteMode, setInviteMode] = useState("directory");
  const [directoryQuery, setDirectoryQuery] = useState("");
  const [directoryUsers, setDirectoryUsers] = useState([]);
  const [selectedDirectoryUser, setSelectedDirectoryUser] = useState(null);
  const [directorySearchError, setDirectorySearchError] = useState("");
  const [isSearchingDirectory, setIsSearchingDirectory] = useState(false);
  const [inviteRole, setInviteRole] = useState("member");
  const [inviteFeedback, setInviteFeedback] = useState(null);
  const [roleFeedback, setRoleFeedback] = useState("");
  const [receivedInvitations, setReceivedInvitations] = useState([]);
  const [requiresEmailVerification, setRequiresEmailVerification] = useState(false);
  const [isManagementLoading, setIsManagementLoading] = useState(false);
  const [isSavingManagement, setIsSavingManagement] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState(false);
  const [removalConfirmation, setRemovalConfirmation] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const signedInUserId = auth?.currentUser?.uid || CURRENT_USER.currentUser.userId;
  const signedInName = auth?.currentUser?.displayName || `${CURRENT_USER.currentUser.firstName} ${CURRENT_USER.currentUser.lastName}`;
  const signedInNameParts = signedInName.trim().split(/\s+/);

  const selectedGroup = useMemo(
    () => groups.find((group) => group.groupId === selectedGroupId) || null,
    [groups, selectedGroupId],
  );
  const currentUserRole = selectedGroup?.members.find(
    (member) => member.userId === signedInUserId,
  )?.role || selectedGroup?.role;
  const canManageGroup = currentUserRole === "owner" || currentUserRole === "admin";

  useEffect(() => {
    setRenamedGroup(selectedGroup?.name || "");
  }, [selectedGroup?.groupId]);

  useEffect(() => {
    if (route?.params?.openInvitations) {
      setActiveTab("manage");
      navigation.setParams({ openInvitations: false });
    }
  }, [navigation, route?.params?.openInvitations]);

  useEffect(() => {
    let isMounted = true;
    async function loadGroups() {
      try {
        if (isGroupChatApiConfigured()) {
          const response = await getRemoteGroups();
          const remoteGroups = (Array.isArray(response.groups) ? response.groups : []).map((group) => ({
            groupId: group.groupId,
            name: group.name,
            role: group.role,
            createdDate: group.createdAt || group.joinedAt,
            members: [],
            invitations: [],
            messages: [],
          }));
          if (isMounted) {
            setGroups(remoteGroups);
            setSelectedGroupId(remoteGroups[0]?.groupId || null);
          }
          return;
        }

        const storedValue = await AsyncStorage.getItem(STORAGE_KEY);
        if (!storedValue) return;
        const storedGroups = JSON.parse(storedValue);
        if (!Array.isArray(storedGroups)) {
          throw new Error("Saved groups have an invalid format.");
        }
        if (isMounted) {
          setGroups(storedGroups);
          setSelectedGroupId(storedGroups[0]?.groupId || null);
        }
      } catch {
        if (isMounted) {
          setError(isGroupChatApiConfigured()
            ? "Groups could not be loaded from AWS. Check your connection, API URL, and sign-in."
            : "Saved groups could not be loaded. Existing groups are shown for this session.");
        }
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }
    loadGroups();
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    if (!isGroupChatApiConfigured() || activeTab !== "manage") return undefined;
    let isMounted = true;
    setIsManagementLoading(true);
    async function loadManagementData() {
      try {
        const [incoming, membersResponse, invitationsResponse] = await Promise.all([
          auth?.currentUser?.emailVerified
            ? getMyRemoteInvitations()
            : Promise.resolve({ invitations: [], requiresEmailVerification: true }),
          selectedGroupId ? getRemoteGroupMembers(selectedGroupId) : Promise.resolve({ members: [] }),
          selectedGroupId && canManageGroup
            ? getRemoteGroupInvitations(selectedGroupId)
            : Promise.resolve({ invitations: [] }),
        ]);
        if (!isMounted) return;
        setReceivedInvitations(Array.isArray(incoming.invitations) ? incoming.invitations : []);
        setRequiresEmailVerification(incoming.requiresEmailVerification === true);
        if (selectedGroupId) {
          setGroups((currentGroups) => currentGroups.map((group) => (
            group.groupId === selectedGroupId
              ? {
                ...group,
                members: Array.isArray(membersResponse.members) ? membersResponse.members : [],
                invitations: Array.isArray(invitationsResponse.invitations)
                  ? invitationsResponse.invitations
                  : [],
              }
              : group
          )));
        }
      } catch (loadError) {
        if (isMounted) setError(loadError.message || "Group management data could not be loaded.");
      } finally {
        if (isMounted) setIsManagementLoading(false);
      }
    }
    loadManagementData();
    return () => {
      isMounted = false;
    };
  }, [activeTab, canManageGroup, selectedGroupId]);

  useEffect(() => {
    if (
      !isGroupChatApiConfigured() ||
      activeTab !== "manage" ||
      !canManageGroup ||
      inviteMode !== "directory" ||
      directoryQuery.trim().length < 2
    ) {
      setDirectoryUsers([]);
      setDirectorySearchError("");
      setIsSearchingDirectory(false);
      return undefined;
    }

    let isMounted = true;
    const timeoutId = setTimeout(async () => {
      setIsSearchingDirectory(true);
      setDirectorySearchError("");
      try {
        const response = await searchRemoteGroupInviteUsers(selectedGroupId, directoryQuery.trim());
        if (isMounted) {
          setDirectoryUsers(Array.isArray(response.users) ? response.users : []);
        }
      } catch (searchError) {
        if (isMounted) {
          setDirectoryUsers([]);
          setDirectorySearchError(searchError.message || "Users could not be searched.");
        }
      } finally {
        if (isMounted) setIsSearchingDirectory(false);
      }
    }, 300);

    return () => {
      isMounted = false;
      clearTimeout(timeoutId);
    };
  }, [activeTab, canManageGroup, directoryQuery, inviteMode, selectedGroupId]);

  async function saveGroups(nextGroups) {
    if (isGroupChatApiConfigured()) {
      setError("AWS group chat currently supports group creation and messaging. Invitations, role changes, member removal, and deletion are not connected yet.");
      throw new Error("Group management API routes are not configured.");
    }

    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(nextGroups));
      setGroups(nextGroups);
      setError("");
    } catch {
      setError("Your group change could not be saved on this device. Please try again.");
      throw new Error("Group changes could not be saved.");
    }
  }

  async function handleCreateGroup() {
    const name = newGroupName.trim();
    if (!name) {
      setError("Enter a name for your group.");
      return;
    }
    const user = CURRENT_USER.currentUser;
    let remoteGroup;
    if (isGroupChatApiConfigured()) {
      try {
        const response = await createRemoteGroup(name);
        remoteGroup = response.group;
      } catch {
        setError("The group could not be created on AWS. Check your connection and group chat API configuration.");
        return;
      }
    }

    const newGroup = {
      groupId: remoteGroup?.groupId || `g-${Date.now()}`,
      name,
      createdDate: remoteGroup?.createdAt || new Date().toISOString(),
      members: [{
        userId: signedInUserId,
        firstName: signedInNameParts[0] || user.firstName,
        lastName: signedInNameParts.slice(1).join(" ") || user.lastName,
        email: auth?.currentUser?.email || user.email,
        role: remoteGroup?.role || "owner",
        dateJoined: new Date().toISOString(),
      }],
      invitations: [],
      messages: [],
    };
    try {
      if (isGroupChatApiConfigured()) {
        setGroups([...groups, newGroup]);
        setError("");
      } else {
        await saveGroups([...groups, newGroup]);
      }
      setSelectedGroupId(newGroup.groupId);
      setNewGroupName("");
      setShowCreateForm(false);
      setActiveTab("manage");
    } catch {
      return;
    }
  }

  async function handleInvite() {
    if (!selectedGroup) return;
    const email = (inviteMode === "directory" ? selectedDirectoryUser?.email : inviteEmail)
      ?.trim()
      .toLowerCase() || "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setInviteFeedback({
        type: "error",
        message: inviteMode === "directory"
          ? "Search for and select a user before sending an invitation."
          : "Enter a valid email address to invite.",
      });
      return;
    }
    setInviteFeedback(null);
    if (isGroupChatApiConfigured()) {
      setIsSavingManagement(true);
      try {
        const response = await createRemoteGroupInvitation(selectedGroup.groupId, email, inviteRole);
        setGroups((currentGroups) => currentGroups.map((group) => (
          group.groupId === selectedGroup.groupId
            ? { ...group, invitations: [...group.invitations, response.invitation] }
            : group
        )));
        setInviteEmail("");
        setSelectedDirectoryUser(null);
        setDirectoryQuery("");
        setError("");
        setInviteFeedback({
          type: "success",
          message: response.invitation.delivery === "in_app"
            ? response.invitation.notificationStatus === "sent"
              ? `Invitation sent with a notification to ${email}. They can tap it to accept in the app.`
              : response.invitation.notificationStatus === "failed"
                ? `The invitation was created, but the push notification could not be sent. ${email} can still accept it from Invitations for you.`
                : `In-app invitation created for ${email}. They can accept it from Invitations for you; a push notification will be sent when they register a device.`
            : `Invitation email sent to ${email}. They need to accept it in the app.`,
        });
      } catch (inviteError) {
        const message = inviteError.message || "Invitation could not be sent.";
        setError(message);
        setInviteFeedback({ type: "error", message });
      } finally {
        setIsSavingManagement(false);
      }
      return;
    }

    const isMember = selectedGroup.members.some((member) => member.email?.toLowerCase() === email);
    const alreadyInvited = selectedGroup.invitations.some(
      (invitation) => invitation.inviteeEmail.toLowerCase() === email && invitation.status === "pending",
    );
    if (isMember || alreadyInvited) {
      setInviteFeedback({
        type: "error",
        message: isMember ? "That person is already in this group." : "There is already a pending invitation for that email.",
      });
      return;
    }
    const invitation = {
      invitationId: `i-${Date.now()}`,
      inviteeEmail: email,
      status: "pending",
      role: inviteRole,
      sentDate: new Date().toISOString(),
      sentBy: CURRENT_USER.currentUser.userId,
    };
    try {
      await saveGroups(groups.map((group) => (
        group.groupId === selectedGroup.groupId
          ? { ...group, invitations: [...group.invitations, invitation] }
          : group
      )));
      setInviteEmail("");
      setSelectedDirectoryUser(null);
      setDirectoryQuery("");
      setError("");
      setInviteFeedback({
        type: "success",
        message: "Invitation saved on this device. No email was sent.",
      });
    } catch (inviteError) {
      const message = inviteError.message || "Invitation could not be saved.";
      setError(message);
      setInviteFeedback({ type: "error", message });
    }
  }

  async function handleAssignRole(member, role) {
    if (!selectedGroup || member.role === "owner" || member.role === role) return;
    setRoleFeedback("");
    setIsSavingManagement(true);
    try {
      if (isGroupChatApiConfigured()) {
        await updateRemoteMemberRole(selectedGroup.groupId, member.userId, role);
        setGroups((currentGroups) => currentGroups.map((group) => (
          group.groupId === selectedGroup.groupId
            ? {
              ...group,
              members: group.members.map((item) => (
                item.userId === member.userId ? { ...item, role } : item
              )),
            }
            : group
        )));
      } else {
        await saveGroups(groups.map((group) => (
          group.groupId === selectedGroup.groupId
            ? {
              ...group,
              members: group.members.map((item) => (
                item.userId === member.userId ? { ...item, role } : item
              )),
            }
            : group
        )));
      }
      setError("");
      setRoleFeedback(`${member.email || member.name || "Member"} is now ${role === "admin" ? "an admin" : "a member"}.`);
    } catch (roleError) {
      setError(roleError.message || "Member role could not be updated.");
    } finally {
      setIsSavingManagement(false);
    }
  }

  async function handleRemoveMember(member) {
    if (!selectedGroup || member.role === "owner") return;
    setIsSavingManagement(true);
    try {
      if (isGroupChatApiConfigured()) {
        await removeRemoteMember(selectedGroup.groupId, member.userId);
        setGroups((currentGroups) => currentGroups.map((group) => (
          group.groupId === selectedGroup.groupId
            ? { ...group, members: group.members.filter((item) => item.userId !== member.userId) }
            : group
        )));
      } else {
        await saveGroups(groups.map((group) => (
          group.groupId === selectedGroup.groupId
            ? { ...group, members: group.members.filter((item) => item.userId !== member.userId) }
            : group
        )));
      }
      setRemovalConfirmation(null);
      setError("");
    } catch (removeError) {
      setError(removeError.message || "Member could not be removed.");
    } finally {
      setIsSavingManagement(false);
    }
  }

  async function handleCancelInvitation(invitationId) {
    if (!selectedGroup) return;
    setIsSavingManagement(true);
    try {
      if (isGroupChatApiConfigured()) {
        await cancelRemoteGroupInvitation(selectedGroup.groupId, invitationId);
        setGroups((currentGroups) => currentGroups.map((group) => (
          group.groupId === selectedGroup.groupId
            ? {
              ...group,
              invitations: group.invitations.filter((invitation) => invitation.invitationId !== invitationId),
            }
            : group
        )));
      } else {
        await saveGroups(groups.map((group) => (
          group.groupId === selectedGroup.groupId
            ? {
              ...group,
              invitations: group.invitations.filter((invitation) => invitation.invitationId !== invitationId),
            }
            : group
        )));
      }
      setError("");
    } catch (cancelError) {
      setError(cancelError.message || "Invitation could not be cancelled.");
    } finally {
      setIsSavingManagement(false);
    }
  }

  async function handleRenameGroup() {
    if (!selectedGroup) return;
    const name = renamedGroup.trim();
    if (!name || name.length > 60) {
      setError("Enter a group name between 1 and 60 characters.");
      return;
    }
    setIsSavingManagement(true);
    try {
      if (isGroupChatApiConfigured()) {
        await renameRemoteGroup(selectedGroup.groupId, name);
        setGroups((currentGroups) => currentGroups.map((group) => (
          group.groupId === selectedGroup.groupId ? { ...group, name } : group
        )));
      } else {
        await saveGroups(groups.map((group) => (
          group.groupId === selectedGroup.groupId ? { ...group, name } : group
        )));
      }
      setRenamedGroup("");
      setError("");
    } catch (renameError) {
      setError(renameError.message || "Group name could not be updated.");
    } finally {
      setIsSavingManagement(false);
    }
  }

  async function handleAcceptInvitation(invitation) {
    setIsSavingManagement(true);
    try {
      const response = await acceptRemoteInvitation(invitation.invitationId);
      const user = CURRENT_USER.currentUser;
      const newGroup = {
        groupId: response.group.groupId,
        name: response.group.name,
        role: response.group.role,
        members: [{
          userId: signedInUserId,
          firstName: signedInNameParts[0] || user.firstName,
          lastName: signedInNameParts.slice(1).join(" ") || user.lastName,
          email: auth?.currentUser?.email || user.email,
          role: response.group.role,
        }],
        invitations: [],
        messages: [],
      };
      setGroups((currentGroups) => [
        ...currentGroups.filter((group) => group.groupId !== newGroup.groupId),
        newGroup,
      ]);
      setReceivedInvitations((current) => current.filter(
        (item) => item.invitationId !== invitation.invitationId,
      ));
      setSelectedGroupId(newGroup.groupId);
      setError("");
    } catch (acceptError) {
      setError(acceptError.message || "Invitation could not be accepted.");
    } finally {
      setIsSavingManagement(false);
    }
  }

  async function handleDeclineInvitation(invitationId) {
    setIsSavingManagement(true);
    try {
      await declineRemoteInvitation(invitationId);
      setReceivedInvitations((current) => current.filter(
        (item) => item.invitationId !== invitationId,
      ));
      setError("");
    } catch (declineError) {
      setError(declineError.message || "Invitation could not be declined.");
    } finally {
      setIsSavingManagement(false);
    }
  }

  async function handleDeleteGroup() {
    if (!selectedGroup) return;
    const groupId = selectedGroup.groupId;
    const nextGroups = groups.filter((group) => group.groupId !== groupId);
    setIsSavingManagement(true);
    try {
      if (isGroupChatApiConfigured()) {
        await deleteRemoteGroup(groupId);
        setGroups(nextGroups);
      } else {
        await saveGroups(nextGroups);
      }
      setSelectedGroupId(nextGroups[0]?.groupId || null);
      setDeleteConfirmation(false);
    } catch (deleteError) {
      setError(deleteError.message || "Group could not be deleted.");
      return;
    } finally {
      setIsSavingManagement(false);
    }
    try {
      const storedValue = await AsyncStorage.getItem(CHAT_STORAGE_KEY);
      if (storedValue) {
        const chats = JSON.parse(storedValue);
        delete chats[groupId];
        if (Object.keys(chats).length) {
          await AsyncStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(chats));
        } else {
          await AsyncStorage.removeItem(CHAT_STORAGE_KEY);
        }
      }
    } catch {
      setError("The group was deleted, but its saved chat and itinerary data could not be cleared.");
    }
  }

  function openGroupChat(group) {
    navigation.navigate("GroupChat", { groupId: group.groupId, group });
  }

  if (isLoading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color="#2F5D46" />
        <Text style={styles.loadingText}>Loading your groups…</Text>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.heading}>
          <Text style={styles.eyebrow}>YOUR COMMUNITY</Text>
          <Text style={styles.title}>Groups</Text>
          <Text style={styles.subtitle}>Plan outings and stay connected with your people.</Text>
        </View>

        <View style={styles.tabs}>
          <TouchableOpacity
            onPress={() => setActiveTab("groups")}
            style={[styles.tab, activeTab === "groups" && styles.activeTab]}
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === "groups" }}
          >
            <Text style={[styles.tabText, activeTab === "groups" && styles.activeTabText]}>My groups</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              setActiveTab("manage");
              setSelectedGroupId((current) => current || groups[0]?.groupId || null);
            }}
            style={[styles.tab, activeTab === "manage" && styles.activeTab]}
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === "manage" }}
          >
            <Text style={[styles.tabText, activeTab === "manage" && styles.activeTabText]}>Management</Text>
          </TouchableOpacity>
        </View>

        {!!error && (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {activeTab === "groups" ? (
          <>
            <TouchableOpacity
              style={styles.createButton}
              onPress={() => {
                setShowCreateForm((visible) => !visible);
                setError("");
              }}
              accessibilityRole="button"
            >
              <Text style={styles.createButtonText}>{showCreateForm ? "Close" : "+ Create a group"}</Text>
            </TouchableOpacity>

            {showCreateForm && (
              <View style={styles.formCard}>
                <Text style={styles.cardTitle}>Start a new group</Text>
                <TextInput
                  value={newGroupName}
                  onChangeText={setNewGroupName}
                  placeholder="Group name"
                  placeholderTextColor="#89958d"
                  style={styles.input}
                  maxLength={60}
                  accessibilityLabel="New group name"
                />
                <TouchableOpacity
                  style={styles.primaryButton}
                  onPress={handleCreateGroup}
                  accessibilityRole="button"
                >
                  <Text style={styles.primaryButtonText}>Create group</Text>
                </TouchableOpacity>
              </View>
            )}

            {groups.length ? groups.map((group) => (
              <View key={group.groupId} style={styles.groupCard}>
                <TouchableOpacity
                  style={styles.groupMain}
                  activeOpacity={0.8}
                  onPress={() => openGroupChat(group)}
                  accessibilityRole="button"
                  accessibilityLabel={`${group.name}, ${group.members.length} members. Open group chat`}
                >
                  <View style={styles.groupIcon}>
                    <Text style={styles.groupIconText}>{getInitials(group.name)}</Text>
                  </View>
                  <View style={styles.groupCopy}>
                    <Text style={styles.groupName}>{group.name}</Text>
                    <Text style={styles.memberCount}>
                      {group.members.length
                        ? `${group.members.length} members · Chat and itinerary`
                        : isGroupChatApiConfigured() ? "AWS group chat" : "Chat and itinerary"}
                    </Text>
                  </View>
                  <Text style={styles.chevron}>›</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.manageLink}
                  onPress={() => {
                    setSelectedGroupId(group.groupId);
                    setActiveTab("manage");
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Manage ${group.name}`}
                >
                  <Text style={styles.manageLinkText}>Manage</Text>
                </TouchableOpacity>
              </View>
            )) : (
              <View style={styles.emptyCard}>
                <Text style={styles.cardTitle}>No groups yet</Text>
                <Text style={styles.emptyText}>Create a group to start planning together.</Text>
              </View>
            )}

            <View style={styles.note}>
              <Text style={styles.noteTitle}>Plan together</Text>
              <Text style={styles.noteText}>
                {isGroupChatApiConfigured()
                  ? "Groups, membership, invitations, and messages sync with AWS. Itineraries remain on this device."
                  : "Groups, invitations, roles, messages, and itineraries are saved on this device only."}
              </Text>
            </View>
          </>
        ) : (
          <View>
            {isGroupChatApiConfigured() && (
              <View style={styles.incomingInvitations}>
                <Text style={styles.sectionTitle}>Invitations for you</Text>
                {requiresEmailVerification ? (
                  <Text style={styles.emptyText}>
                    Verify your account email to view and accept invitations. You can still manage your groups.
                  </Text>
                ) : receivedInvitations.length ? receivedInvitations.map((invitation) => (
                  <View key={invitation.invitationId} style={styles.inviteCard}>
                    <View style={styles.inviteCopy}>
                      <Text style={styles.memberName}>{invitation.groupName}</Text>
                      <Text style={styles.memberEmail}>
                        {invitation.invitedByName || "Group member"} invited you as {invitation.role}.
                      </Text>
                    </View>
                    <View style={styles.invitationActions}>
                      <TouchableOpacity
                        disabled={isSavingManagement}
                        onPress={() => handleAcceptInvitation(invitation)}
                        style={styles.acceptButton}
                        accessibilityRole="button"
                      >
                        <Text style={styles.acceptButtonText}>Accept</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        disabled={isSavingManagement}
                        onPress={() => handleDeclineInvitation(invitation.invitationId)}
                        style={styles.removeButton}
                        accessibilityRole="button"
                      >
                        <Text style={styles.removeButtonText}>Decline</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )) : (
                  <Text style={styles.emptyText}>No invitations for your account.</Text>
                )}
              </View>
            )}
            <Text style={styles.sectionTitle}>Choose a group to manage</Text>
            {groups.length ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.groupPicker}>
                {groups.map((group) => (
                  <TouchableOpacity
                    key={group.groupId}
                    onPress={() => {
                      setSelectedGroupId(group.groupId);
                      setDeleteConfirmation(false);
                      setRemovalConfirmation(null);
                      setError("");
                    }}
                    style={[styles.groupChip, selectedGroupId === group.groupId && styles.groupChipSelected]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: selectedGroupId === group.groupId }}
                  >
                    <Text style={[styles.groupChipText, selectedGroupId === group.groupId && styles.groupChipTextSelected]}>
                      {group.name}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            ) : (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>Create a group before opening its management settings.</Text>
              </View>
            )}

            {selectedGroup && (
              <>
                {(currentUserRole === "owner" || currentUserRole === "admin") && (
                  <View style={styles.formCard}>
                    <Text style={styles.cardTitle}>Group details</Text>
                    <TextInput
                      value={renamedGroup}
                      onChangeText={setRenamedGroup}
                      placeholder="Group name"
                      placeholderTextColor="#89958d"
                      style={styles.input}
                      maxLength={60}
                      accessibilityLabel="Group name"
                    />
                    <TouchableOpacity
                      disabled={isSavingManagement || renamedGroup.trim() === selectedGroup.name}
                      style={[
                        styles.primaryButton,
                        (isSavingManagement || renamedGroup.trim() === selectedGroup.name) && styles.disabledButton,
                      ]}
                      onPress={handleRenameGroup}
                      accessibilityRole="button"
                    >
                      <Text style={styles.primaryButtonText}>Save group name</Text>
                    </TouchableOpacity>
                  </View>
                )}
                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>Members and roles</Text>
                  <Text style={styles.memberCount}>
                    {`${selectedGroup.members.length} members`}
                  </Text>
                </View>
                {currentUserRole === "owner" && (
                  <Text style={styles.roleHint}>Tap Member or Admin on a member card to change their role.</Text>
                )}
                {!!roleFeedback && (
                  <View style={styles.successBanner}>
                    <Text style={styles.successText}>{roleFeedback}</Text>
                  </View>
                )}
                {isManagementLoading && (
                  <View style={styles.permissionNote}>
                    <ActivityIndicator color="#2F5D46" />
                  </View>
                )}
                {!canManageGroup && (
                  <View style={styles.permissionNote}>
                    <Text style={styles.emptyText}>Only group owners and admins can change roles or manage invitations.</Text>
                  </View>
                )}
                {selectedGroup.members.map((member) => {
                  const fullName = `${member.firstName} ${member.lastName}`.trim()
                    || member.name
                    || member.email
                    || "Group member";
                  const isCurrentUser = member.userId === signedInUserId;
                  const isOwner = member.role === "owner";
                  return (
                    <View key={member.userId} style={styles.memberCard}>
                      <View style={styles.avatar}>
                        <Text style={styles.avatarText}>{getInitials(fullName)}</Text>
                      </View>
                      <View style={styles.memberCopy}>
                        <Text style={styles.memberName}>{fullName}{isCurrentUser ? " (You)" : ""}</Text>
                        <Text style={styles.memberEmail}>{member.email}</Text>
                        <View style={styles.roleControls}>
                          {isOwner ? (
                            <View style={styles.ownerBadge}>
                              <Text style={styles.ownerBadgeText}>Owner</Text>
                            </View>
                          ) : currentUserRole === "owner" ? (
                            ROLE_OPTIONS.map((role) => (
                              <TouchableOpacity
                                key={role}
                                disabled={isSavingManagement}
                                onPress={() => handleAssignRole(member, role)}
                                style={[styles.roleOption, member.role === role && styles.roleOptionSelected]}
                                accessibilityRole="button"
                                accessibilityState={{ selected: member.role === role }}
                              >
                                <Text style={[styles.roleOptionText, member.role === role && styles.roleOptionTextSelected]}>
                                  {role === "admin" ? "Admin" : "Member"}
                                </Text>
                              </TouchableOpacity>
                            ))
                          ) : (
                            <View style={styles.ownerBadge}>
                              <Text style={styles.ownerBadgeText}>
                                {member.role === "admin" ? "Admin" : "Member"}
                              </Text>
                            </View>
                          )}
                        </View>
                      </View>
                      {canManageGroup &&
                        !isOwner &&
                        !isCurrentUser &&
                        (currentUserRole === "owner" || member.role === "member") && (
                        <TouchableOpacity
                          disabled={isSavingManagement}
                          onPress={() => setRemovalConfirmation(member)}
                          style={styles.removeButton}
                          accessibilityRole="button"
                          accessibilityLabel={`Remove ${fullName}`}
                        >
                          <Text style={styles.removeButtonText}>Remove</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  );
                })}

                {removalConfirmation && (
                  <View style={styles.confirmCard}>
                    <Text style={styles.cardTitle}>
                      Remove {removalConfirmation.firstName} {removalConfirmation.lastName}?
                    </Text>
                    <Text style={styles.emptyText}>They will no longer be a member of this group.</Text>
                    <View style={styles.confirmActions}>
                      <TouchableOpacity
                        style={styles.cancelButton}
                        onPress={() => setRemovalConfirmation(null)}
                        accessibilityRole="button"
                      >
                        <Text style={styles.cancelButtonText}>Cancel</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        disabled={isSavingManagement}
                        style={styles.dangerButton}
                        onPress={() => handleRemoveMember(removalConfirmation)}
                        accessibilityRole="button"
                      >
                        <Text style={styles.dangerButtonText}>Remove member</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

                {canManageGroup ? (
                  <View style={styles.formCard}>
                    <Text style={styles.cardTitle}>Invite someone</Text>
                    <Text style={styles.emptyText}>
                      Users receive an in-app invitation. External invitees receive an email.
                    </Text>
                    {!!inviteFeedback && (
                      <View style={inviteFeedback.type === "success" ? styles.successBanner : styles.errorBanner}>
                        <Text style={inviteFeedback.type === "success" ? styles.successText : styles.errorText}>
                          {inviteFeedback.message}
                        </Text>
                      </View>
                    )}
                    <View style={styles.inviteModeControls}>
                      {[
                        { id: "directory", label: "Users" },
                        { id: "external", label: "External" },
                      ].map((mode) => (
                        <TouchableOpacity
                          key={mode.id}
                          onPress={() => {
                            setInviteMode(mode.id);
                            setInviteFeedback(null);
                            setDirectoryQuery("");
                            setDirectoryUsers([]);
                            setSelectedDirectoryUser(null);
                            setInviteEmail("");
                          }}
                          style={[styles.roleOption, inviteMode === mode.id && styles.roleOptionSelected]}
                          accessibilityRole="button"
                          accessibilityState={{ selected: inviteMode === mode.id }}
                        >
                          <Text style={[styles.roleOptionText, inviteMode === mode.id && styles.roleOptionTextSelected]}>
                            {mode.label}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                    {inviteMode === "directory" ? (
                      <>
                        <TextInput
                          value={directoryQuery}
                          onChangeText={(value) => {
                            setDirectoryQuery(value);
                            setSelectedDirectoryUser(null);
                          }}
                          placeholder="Search by name or email"
                          placeholderTextColor="#89958d"
                          style={[styles.input, styles.inviteInput]}
                          autoCapitalize="none"
                          maxLength={100}
                          accessibilityLabel="Search users by name or email"
                        />
                        {isSearchingDirectory && <ActivityIndicator color="#2F5D46" />}
                        {!!directorySearchError && (
                          <View style={styles.errorBanner}>
                            <Text style={styles.errorText}>{directorySearchError}</Text>
                          </View>
                        )}
                        {directoryUsers.map((candidate) => {
                          const alreadyMember = selectedGroup.members.some(
                            (member) => member.userId === candidate.userId,
                          );
                          const alreadyInvited = selectedGroup.invitations.some(
                            (invitation) => invitation.status === "pending"
                              && invitation.inviteeEmail.toLowerCase() === candidate.email,
                          );
                          return (
                            <TouchableOpacity
                              key={candidate.userId}
                              disabled={alreadyMember || alreadyInvited}
                              onPress={() => {
                                setSelectedDirectoryUser(candidate);
                                setDirectoryQuery("");
                                setDirectoryUsers([]);
                                setInviteFeedback(null);
                              }}
                              style={styles.directoryUser}
                              accessibilityRole="button"
                              accessibilityLabel={`Select ${candidate.name}, ${candidate.email}`}
                            >
                              <View style={styles.memberCopy}>
                                <Text style={styles.memberName}>{candidate.name}</Text>
                                <Text style={styles.memberEmail}>{candidate.email}</Text>
                              </View>
                              <Text style={styles.directoryUserAction}>
                                {alreadyMember ? "Member" : alreadyInvited ? "Invited" : "Select"}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                        {directoryQuery.trim().length >= 2
                          && !isSearchingDirectory
                          && !directorySearchError
                          && !directoryUsers.length
                          && !selectedDirectoryUser && (
                            <Text style={styles.emptyText}>No matching users. Try another name or email.</Text>
                          )}
                        {!!selectedDirectoryUser && (
                          <View style={styles.selectedInvitee}>
                            <View style={styles.memberCopy}>
                              <Text style={styles.memberName}>{selectedDirectoryUser.name}</Text>
                              <Text style={styles.memberEmail}>{selectedDirectoryUser.email}</Text>
                            </View>
                            <TouchableOpacity
                              onPress={() => setSelectedDirectoryUser(null)}
                              accessibilityRole="button"
                              accessibilityLabel="Clear selected invitee"
                            >
                              <Text style={styles.removeButtonText}>Change</Text>
                            </TouchableOpacity>
                          </View>
                        )}
                      </>
                    ) : (
                      <TextInput
                        value={inviteEmail}
                        onChangeText={setInviteEmail}
                        placeholder="name@example.com"
                        placeholderTextColor="#89958d"
                        style={[styles.input, styles.inviteInput]}
                        keyboardType="email-address"
                        autoCapitalize="none"
                        autoComplete="email"
                        maxLength={254}
                        accessibilityLabel="External invitee email address"
                      />
                    )}
                    <Text style={styles.fieldLabel}>Assign role when they join</Text>
                    <View style={styles.roleControls}>
                      {(currentUserRole === "owner" ? ROLE_OPTIONS : ["member"]).map((role) => (
                        <TouchableOpacity
                          key={role}
                          onPress={() => setInviteRole(role)}
                          style={[styles.roleOption, inviteRole === role && styles.roleOptionSelected]}
                          accessibilityRole="button"
                          accessibilityState={{ selected: inviteRole === role }}
                        >
                          <Text style={[styles.roleOptionText, inviteRole === role && styles.roleOptionTextSelected]}>
                            {role === "admin" ? "Admin" : "Member"}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                    <TouchableOpacity
                      style={styles.primaryButton}
                      disabled={isSavingManagement || (inviteMode === "directory" && !selectedDirectoryUser)}
                      onPress={handleInvite}
                      accessibilityRole="button"
                    >
                      <Text style={styles.primaryButtonText}>
                        {isSavingManagement ? "Sending invitation..." : "Send invitation"}
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={styles.formCard}>
                    <Text style={styles.cardTitle}>Invite someone</Text>
                    <Text style={styles.emptyText}>Ask a group owner or admin to invite new members.</Text>
                  </View>
                )}

                <Text style={styles.sectionTitle}>Pending invitations</Text>
                {selectedGroup.invitations.filter((invitation) => invitation.status === "pending").length ? (
                  selectedGroup.invitations
                    .filter((invitation) => invitation.status === "pending")
                    .map((invitation) => (
                      <View key={invitation.invitationId} style={styles.inviteCard}>
                        <View style={styles.inviteCopy}>
                          <Text style={styles.memberName}>{invitation.inviteeEmail}</Text>
                          <Text style={styles.memberEmail}>
                            {invitation.delivery === "in_app" ? "In-app invitation" : "Email sent"}
                            {" · "}{invitation.registered ? "Users" : "External"}
                            {" · "}{invitation.role || "member"}
                          </Text>
                        </View>
                        {canManageGroup && (
                          <TouchableOpacity
                            disabled={isSavingManagement}
                            onPress={() => handleCancelInvitation(invitation.invitationId)}
                            style={styles.removeButton}
                            accessibilityRole="button"
                            accessibilityLabel={`Cancel invitation for ${invitation.inviteeEmail}`}
                          >
                            <Text style={styles.removeButtonText}>Cancel</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    ))
                ) : (
                  <View style={styles.emptyCard}>
                    <Text style={styles.emptyText}>No pending invitations.</Text>
                  </View>
                )}

                {currentUserRole === "owner" && (
                  <View style={styles.dangerZone}>
                    <Text style={styles.dangerTitle}>Delete group</Text>
                    <Text style={styles.emptyText}>This permanently deletes the group, its members, invitations, and AWS chat history.</Text>
                    {deleteConfirmation ? (
                      <View style={styles.confirmActions}>
                        <TouchableOpacity
                          style={styles.cancelButton}
                          onPress={() => setDeleteConfirmation(false)}
                          accessibilityRole="button"
                        >
                          <Text style={styles.cancelButtonText}>Keep group</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.dangerButton}
                          disabled={isSavingManagement}
                          onPress={handleDeleteGroup}
                          accessibilityRole="button"
                        >
                          <Text style={styles.dangerButtonText}>Delete permanently</Text>
                        </TouchableOpacity>
                      </View>
                    ) : (
                      <TouchableOpacity
                        style={styles.dangerButton}
                        onPress={() => setDeleteConfirmation(true)}
                        accessibilityRole="button"
                      >
                        <Text style={styles.dangerButtonText}>Delete this group</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}
              </>
            )}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#F4F6F5" },
  scrollView: { flex: 1 },
  content: { flexGrow: 1, padding: 20, paddingBottom: 32 },
  centered: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#F4F6F5" },
  loadingText: { marginTop: 12, color: "#647067" },
  heading: { marginTop: 16, marginBottom: 18 },
  eyebrow: { color: "#2F5D46", fontSize: 12, fontWeight: "700", letterSpacing: 1.1 },
  title: { marginTop: 5, color: "#17211b", fontSize: 30, fontWeight: "700" },
  subtitle: { marginTop: 6, color: "#647067", fontSize: 15 },
  tabs: { flexDirection: "row", marginBottom: 18, borderBottomWidth: 1, borderBottomColor: "#dce4de" },
  tab: { marginRight: 24, paddingBottom: 11, borderBottomWidth: 2, borderBottomColor: "transparent" },
  activeTab: { borderBottomColor: "#2F5D46" },
  tabText: { color: "#647067", fontSize: 15, fontWeight: "600" },
  activeTabText: { color: "#2F5D46" },
  errorBanner: { marginBottom: 12, padding: 11, borderRadius: 9, backgroundColor: "#fee2e2" },
  errorText: { color: "#991b1b", fontSize: 13 },
  successBanner: { marginBottom: 12, padding: 11, borderRadius: 9, backgroundColor: "#EAF0EC" },
  successText: { color: "#1E3F30", fontSize: 13 },
  createButton: { alignSelf: "flex-start", marginBottom: 14, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 10, backgroundColor: "#2F5D46" },
  createButtonText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  formCard: { marginBottom: 16, padding: 16, borderRadius: 14, backgroundColor: "#fff" },
  incomingInvitations: { marginBottom: 20, padding: 14, borderRadius: 13, backgroundColor: "#EAF0EC" },
  cardTitle: { color: "#17211b", fontSize: 16, fontWeight: "700" },
  input: { minHeight: 44, marginTop: 12, marginBottom: 12, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: "#d9e1dc", borderRadius: 9, backgroundColor: "#fff", color: "#17211b", fontSize: 15 },
  inviteInput: { marginTop: 14 },
  primaryButton: { alignItems: "center", marginTop: 8, paddingVertical: 12, borderRadius: 9, backgroundColor: "#2F5D46" },
  disabledButton: { opacity: 0.55 },
  primaryButtonText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  groupCard: { marginBottom: 12, padding: 14, borderRadius: 16, backgroundColor: "#fff", shadowColor: "#0f172a", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 2 },
  groupMain: { minHeight: 58, flexDirection: "row", alignItems: "center" },
  groupIcon: { width: 46, height: 46, alignItems: "center", justifyContent: "center", borderRadius: 23, backgroundColor: "#E2ECE6" },
  groupIconText: { color: "#1E3F30", fontSize: 17, fontWeight: "700" },
  groupCopy: { flex: 1, marginLeft: 13 },
  groupName: { color: "#17211b", fontSize: 16, fontWeight: "700" },
  memberCount: { marginTop: 4, color: "#647067", fontSize: 13 },
  chevron: { marginLeft: 8, color: "#829087", fontSize: 28 },
  manageLink: { alignSelf: "flex-end", marginTop: 8, paddingHorizontal: 10, paddingVertical: 6 },
  manageLinkText: { color: "#2F5D46", fontSize: 13, fontWeight: "700" },
  note: { marginTop: 4, padding: 16, borderRadius: 14, backgroundColor: "#EAF0EC" },
  noteTitle: { color: "#1E3F30", fontSize: 14, fontWeight: "700" },
  noteText: { marginTop: 4, color: "#526158", fontSize: 13, lineHeight: 19 },
  sectionTitle: { marginBottom: 10, color: "#17211b", fontSize: 17, fontWeight: "700" },
  groupPicker: { flexGrow: 0, marginBottom: 18 },
  groupChip: { marginRight: 8, paddingHorizontal: 13, paddingVertical: 9, borderWidth: 1, borderColor: "#d5ded8", borderRadius: 20, backgroundColor: "#fff" },
  groupChipSelected: { borderColor: "#2F5D46", backgroundColor: "#E2ECE6" },
  groupChipText: { color: "#536158", fontSize: 13, fontWeight: "600" },
  groupChipTextSelected: { color: "#1E3F30" },
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  roleHint: { marginBottom: 10, color: "#647067", fontSize: 13 },
  memberCard: { flexDirection: "row", alignItems: "center", marginBottom: 9, padding: 12, borderRadius: 13, backgroundColor: "#fff" },
  avatar: { width: 42, height: 42, alignItems: "center", justifyContent: "center", borderRadius: 21, backgroundColor: "#E2ECE6" },
  avatarText: { color: "#1E3F30", fontSize: 14, fontWeight: "700" },
  memberCopy: { flex: 1, marginLeft: 11 },
  memberName: { color: "#17211b", fontSize: 14, fontWeight: "700" },
  memberEmail: { marginTop: 3, color: "#748178", fontSize: 12 },
  roleControls: { flexDirection: "row", marginTop: 8 },
  inviteModeControls: { flexDirection: "row", marginTop: 12 },
  directoryUser: { flexDirection: "row", alignItems: "center", marginTop: 8, padding: 12, borderRadius: 10, backgroundColor: "#EAF0EC" },
  directoryUserAction: { marginLeft: 8, color: "#2F5D46", fontSize: 12, fontWeight: "700" },
  selectedInvitee: { flexDirection: "row", alignItems: "center", marginTop: 8, padding: 12, borderWidth: 1, borderColor: "#b7d0c0", borderRadius: 10, backgroundColor: "#EAF0EC" },
  roleOption: { marginRight: 6, paddingHorizontal: 9, paddingVertical: 5, borderWidth: 1, borderColor: "#d9e1dc", borderRadius: 14 },
  roleOptionSelected: { borderColor: "#2F5D46", backgroundColor: "#E2ECE6" },
  roleOptionText: { color: "#647067", fontSize: 11, fontWeight: "600" },
  roleOptionTextSelected: { color: "#1E3F30" },
  ownerBadge: { alignSelf: "flex-start", marginTop: 8, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 14, backgroundColor: "#e8eaf6" },
  ownerBadgeText: { color: "#4338ca", fontSize: 11, fontWeight: "700" },
  permissionNote: { marginBottom: 12, paddingHorizontal: 13, paddingVertical: 9, borderRadius: 9, backgroundColor: "#EAF0EC" },
  removeButton: { marginLeft: 8, padding: 7 },
  removeButtonText: { color: "#b42318", fontSize: 12, fontWeight: "700" },
  confirmCard: { marginBottom: 14, padding: 14, borderWidth: 1, borderColor: "#fecaca", borderRadius: 12, backgroundColor: "#fff" },
  confirmActions: { flexDirection: "row", justifyContent: "flex-end", marginTop: 12 },
  cancelButton: { marginRight: 8, paddingHorizontal: 13, paddingVertical: 10, borderRadius: 8, backgroundColor: "#eef1ef" },
  cancelButtonText: { color: "#34423a", fontSize: 13, fontWeight: "700" },
  dangerButton: { alignItems: "center", alignSelf: "flex-start", marginTop: 10, paddingHorizontal: 13, paddingVertical: 10, borderRadius: 8, backgroundColor: "#b42318" },
  dangerButtonText: { color: "#fff", fontSize: 13, fontWeight: "700" },
  emptyCard: { marginBottom: 12, padding: 16, borderRadius: 12, backgroundColor: "#fff" },
  emptyText: { marginTop: 5, color: "#647067", fontSize: 13, lineHeight: 19 },
  fieldLabel: { marginTop: 12, color: "#34423a", fontSize: 13, fontWeight: "700" },
  inviteCard: { flexDirection: "row", alignItems: "center", marginBottom: 8, padding: 13, borderRadius: 11, backgroundColor: "#fff" },
  invitationActions: { alignItems: "flex-end" },
  acceptButton: { marginLeft: 8, padding: 7 },
  acceptButtonText: { color: "#2F5D46", fontSize: 12, fontWeight: "700" },
  inviteCopy: { flex: 1 },
  dangerZone: { marginTop: 20, padding: 16, borderWidth: 1, borderColor: "#fecaca", borderRadius: 13, backgroundColor: "#fff" },
  dangerTitle: { color: "#991b1b", fontSize: 16, fontWeight: "700" },
});
