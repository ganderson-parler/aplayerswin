import { getApiBaseUrl } from "@/lib/capacitor";
import { assertArray, assertPaginatedList, type PaginatedList } from "@/lib/api-shape";

export interface Participant {
  userId: number;
  role: string;
  lastReadAt: string | null;
  username: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  isPinned?: boolean;
  isMuted?: boolean;
  isArchived?: boolean;
  online?: boolean;
}

export interface Conversation {
  id: string;
  type: "dm" | "group";
  name: string | null;
  createdBy: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  messageCount: number;
  createdAt: string;
  participants: Participant[];
  unreadCount: number;
  isPinned?: boolean;
  isMuted?: boolean;
  isArchived?: boolean;
}

export interface ShareRef {
  kind?: "feed_post" | "past_stream" | "member_profile" | "course" | "lesson";
  id?: string | number;
  snapshot?: Record<string, unknown>;
  file?: { name: string; size: number; contentType: string };
  voice?: { durationMs: number; waveform?: number[] };
}

export interface QuotedMessageRef {
  id: string;
  content: string | null;
  type: string;
  senderId: number;
  senderName: string;
  deleted: boolean;
}

export interface MessageData {
  id: string;
  conversationId: string;
  senderId: number;
  content: string | null;
  type: string;
  mediaUrl: string | null;
  parentMessageId: string | null;
  quotedMessageId?: string | null;
  quotedMessage?: QuotedMessageRef | null;
  shareRef?: ShareRef | null;
  mentionedUserIds?: number[];
  isPinnedInConversation?: boolean;
  pinnedAt?: string | null;
  editedAt?: string | null;
  deletedAt?: string | null;
  replyCount: number;
  reactions: Record<string, number[]>;
  createdAt: string;
  senderUsername: string;
  senderFirstName: string | null;
  senderLastName: string | null;
  senderAvatarUrl: string | null;
}

export interface PinnedMessage {
  id: string;
  conversationId: string;
  senderId: number;
  content: string | null;
  type: string;
  mediaUrl: string | null;
  shareRef?: ShareRef | null;
  pinnedAt: string | null;
  pinnedBy: number | null;
  createdAt: string;
  senderUsername: string;
  senderFirstName: string | null;
  senderLastName: string | null;
}

export interface MemberOption {
  id: number;
  username: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl?: string | null;
}

export function getDisplayName(p: Pick<Participant, "firstName" | "lastName" | "username"> | undefined | null): string {
  if (!p) return "Member";
  if (p.firstName) return `${p.firstName} ${p.lastName || ""}`.trim();
  return p.username || "Member";
}

export function getDmPartner(conv: Conversation, userId?: number): Participant | undefined {
  if (conv.type !== "dm") return undefined;
  const parts = Array.isArray(conv.participants) ? conv.participants : [];
  return parts.find((p) => p?.userId !== userId);
}

export function getConvAvatarUrl(conv: Conversation, userId?: number): string | null {
  if (conv.type === "dm") {
    return getDmPartner(conv, userId)?.avatarUrl || null;
  }
  return null;
}

export function formatTypingNames(typingUserIds: number[], participants: Participant[]): string | null {
  if (typingUserIds.length === 0) return null;
  const names = typingUserIds
    .map((id) => participants.find((p) => p.userId === id))
    .filter((p): p is Participant => !!p)
    .map((p) => (p.firstName || p.username || "Someone"));
  if (names.length === 0) return "Someone is typing…";
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return `${names[0]} and ${names.length - 1} others are typing…`;
}

export const COMMON_EMOJIS = ["👍", "❤️", "😂", "🔥", "👏", "😮", "😢", "🎉"];

export const TOKEN_KEY = "lns_auth_token";

export async function apiFetch(path: string, options?: RequestInit) {
  const token = localStorage.getItem(TOKEN_KEY);
  const res = await fetch(`${getApiBaseUrl()}api${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...options?.headers,
    },
  });
  if (!res.ok) throw new Error("Request failed");
  return res.json();
}

export async function apiFetchList<T = unknown>(
  path: string,
  options?: RequestInit,
): Promise<T[]> {
  const json = await apiFetch(path, options);
  return assertArray<T>(json?.data, path);
}

export async function apiFetchPaginated<T = unknown>(
  path: string,
  options?: RequestInit,
): Promise<PaginatedList<T>> {
  const json = await apiFetch(path, options);
  return assertPaginatedList<T>(json, path);
}

export function getConvDisplayName(conv: Conversation, userId?: number) {
  if (conv?.name) return conv.name;
  const participants = Array.isArray(conv?.participants) ? conv.participants : [];
  if (conv?.type === "dm") {
    const other = participants.find((p) => p?.userId !== userId);
    if (other) {
      return other.firstName
        ? `${other.firstName} ${other.lastName || ""}`.trim()
        : (other.username || "Member");
    }
  }
  const names = participants
    .map((p) => p?.firstName || p?.username)
    .filter(Boolean);
  return names.length > 0 ? names.join(", ") : "Conversation";
}

export function getInitials(name: string) {
  if (!name || typeof name !== "string") return "?";
  const initials = name
    .split(" ")
    .map((n) => n?.[0])
    .filter(Boolean)
    .join("")
    .substring(0, 2)
    .toUpperCase();
  return initials || "?";
}

export function formatTime(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86400000);
  if (diffDays === 0) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function formatDateDivider(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const msgDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.floor((today.getTime() - msgDate.getTime()) / 86400000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: d.getFullYear() !== now.getFullYear() ? "numeric" : undefined });
}

export function isSameDay(a: string, b: string) {
  const da = new Date(a);
  const db = new Date(b);
  return da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth() && da.getDate() === db.getDate();
}

export function isWithinMinutes(a: string, b: string, minutes: number) {
  return Math.abs(new Date(a).getTime() - new Date(b).getTime()) < minutes * 60 * 1000;
}
