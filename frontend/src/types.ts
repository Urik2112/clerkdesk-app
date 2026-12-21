export type InterfaceStyle = "glass" | "dashboard";
export type Theme = "dark" | "light";
export type BusinessStatus = "unconfirmed" | "connected" | "disconnected";

export interface Workspace {
  id: string;
  name: string;
  automationsPaused: boolean;
  createdAt: string;
}

export interface AppState {
  user: { telegramId: number; firstName: string; lastName: string | null; username: string | null; languageCode: string | null; photoUrl: string | null };
  preferences: { interfaceStyle: InterfaceStyle | null; theme: Theme; activeWorkspaceId: string | null };
  workspaces: Workspace[];
  business: { status: BusinessStatus; rights?: Record<string, boolean>; confirmedAt?: string | null };
  supportUnread: number;
  isAdmin: boolean;
}

export interface ChatMessage { id: number; fromAdmin: boolean; body: string; createdAt: string }
export interface PersonLite { firstName: string; lastName: string | null; username: string | null; photoUrl: string | null }
export interface AdminUser extends PersonLite {
  telegramId: number; blocked: boolean; createdAt: string; lastSeenAt: string; workspaces: number; business: BusinessStatus;
}
export interface Thread extends PersonLite { userId: number; blocked: boolean; lastPreview: string; lastMessageAt: string; unread: number }
export interface Overview {
  users: number; blockedUsers: number; newUsers7d: number; workspaces: number;
  businessConnected: number; businessDisconnected: number; supportUnreadThreads: number;
}
export interface BroadcastInfo { id: number; adminId: number; body: string; status: "sending" | "done"; total: number; sent: number; failed: number; createdAt: string }
export interface AuditItem { id: number; adminId: number; action: string; targetId: number | null; details: Record<string, unknown>; createdAt: string }
