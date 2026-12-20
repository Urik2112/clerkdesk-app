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
  user: { telegramId: number; firstName: string; lastName: string | null; username: string | null; languageCode: string | null };
  preferences: { interfaceStyle: InterfaceStyle | null; theme: Theme; activeWorkspaceId: string | null };
  workspaces: Workspace[];
  business: { status: BusinessStatus; rights?: Record<string, boolean>; confirmedAt?: string | null };
}
