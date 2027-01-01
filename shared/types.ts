// Shared types between server and web client.

export type ProviderType = 'OPENAI' | 'ANTHROPIC' | 'GEMINI';

export interface ProviderKey {
  value: string;
  weight?: number;
}

export interface ProviderConfig {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  multiKeyEnabled?: boolean;
  apiKeys?: ProviderKey[];
  keyRotationStrategy?: 'SEQUENTIAL' | 'ROUND_ROBIN';
  keyCooldownMinutes?: number;
  models: string[];
  defaultModel: string;
  selectedModel?: string;
  isEnabled: boolean;
  useFullUrl: boolean;
  useResponseApi: boolean;
  anthropicCacheBreakpoints?: boolean;
  openaiChatCacheKey?: boolean;
  customHeaders?: Record<string, string>;
  createdAt?: number;
  updatedAt?: number;
}

export interface HelperModelRef {
  providerId: string;
  model: string;
}

export interface VymeSettings {
  theme: 'auto' | 'dark' | 'light';
  themePreset: 'charcoal' | 'coffee' | 'graphite' | 'forest' | 'default';
  enterToSend: boolean;
  showReasoning: boolean;
  /** Draw the context usage ring around the send button. */
  showContextRing: boolean;
  compactionThreshold: number;
  maxNetworkRetries: number;
  firstByteTimeoutSec: number;
  streamIdleTimeoutSec: number;
  todoDisplayPosition: 'below_title' | 'above_input' | 'off';
  language: string;
  terminalTheme: string;
  contextWindowOverride: number;
}

export interface ServerSettings {
  /** Port the local server listens on. */
  port: number;
  /** Bind address. 127.0.0.1 keeps the server local to this machine. */
  host: string;
  /** Open the browser when the CLI starts the server. */
  open: boolean;
}

/** Classes of shell commands that the command guard checks. */
export type CommandGuardClass = 'simple' | 'heavy' | 'destructive';

export interface CommandGuardSettings {
  /** Ask before simple commands. Off by default. */
  simple: boolean;
  /** Ask before commands that install, build, download or create many files. */
  heavy: boolean;
  /** Ask before commands that delete or overwrite data. */
  destructive: boolean;
}

export interface VymeConfig {
  server?: ServerSettings;
  providers: ProviderConfig[];
  defaultProviderId: string;
  defaultModel: string;
  helperModels: {
    compaction?: HelperModelRef;
    title?: HelperModelRef;
    vision?: HelperModelRef;
    reviewer?: HelperModelRef;
    image?: HelperModelRef;
  };
  settings: VymeSettings;
  permissions: {
    allow: string[];
    deny: string[];
    commandGuard: CommandGuardSettings;
  };
  customPrompts?: Record<string, string>;
  github?: {
    token?: string;
    defaultRepo?: string;
  };
  /** One-time config migrations that already ran, so a user choice is not changed twice. */
  migrations?: Record<string, boolean>;
}

export type AppMode = 'CHAT' | 'CODE';
export type AgentMode = 'BUILD' | 'PLAN' | 'ASK';
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

export interface TodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface Attachment {
  id: string;
  name: string;
  path: string; // container path (~/workspace/...)
  mimeType: string;
  sizeBytes: number;
  isImage?: boolean;
  dataUrl?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface DiffHunk {
  start_line: number;
  added?: number;
  removed?: number;
  diff: string;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  appMode: AppMode;
  workspace?: string;
  mode: AgentMode;
  modeBeforePlan?: AgentMode | null;
  reasoningEffort?: ReasoningEffort;
  providerId?: string | null;
  model?: string | null;
  todos: TodoItem[];
  totalInputTokens: number;
  totalOutputTokens: number;
  lastInputTokens: number;
  /** Context window of the session model in tokens. Used by the context ring. */
  contextBudget?: number;
  isPinned: boolean;
  parentId?: string | null;
  subagentType?: string | null;
  compaction?: {
    summary: string;
    upToMessageId: string;
    createdAt: number;
  } | null;
}

export interface UserMessage {
  id: string;
  role: 'user';
  content: string;
  images?: Attachment[];
  createdAt: number;
  mode?: AgentMode;
  /** Shown in the chat before the server confirms the send. Not stored on disk. */
  pending?: boolean;
}

export interface AssistantMessage {
  id: string;
  role: 'assistant';
  content: string;
  reasoning?: string;
  reasoningMs?: number;
  toolCalls?: ToolCall[];
  createdAt: number;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  stopReason?: string;
  error?: string;
  errorCode?: string;
  model?: string;
  aborted?: boolean;
  truncated?: boolean;
}

export interface ToolMessage {
  id: string;
  role: 'tool';
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  argsJson?: string;
  result: string;
  isError: boolean;
  status: 'running' | 'done' | 'denied';
  attachments?: Attachment[];
  createdAt: number;
  startedAt?: number;
  durationMs?: number;
  liveOutput?: string;
  deniedReason?: string;
  turnId?: string;
}

export interface CompactionMessage {
  id: string;
  role: 'compaction';
  content: string;
  createdAt: number;
}

export type StoredMessage = UserMessage | AssistantMessage | ToolMessage | CompactionMessage;

export interface SessionDetail {
  session: ChatSession;
  messages: StoredMessage[];
}

export interface PermissionRequest {
  requestId: string;
  sessionId: string;
  sessionTitle: string;
  toolCallId: string;
  toolName: string;
  title: string;
  summary: string;
  details: string;
  argsPreview: string;
  patterns: string[];
  rememberable: boolean;
  rememberDisabledReason?: string;
  reviewNote?: string;
  /** Set for shell commands: which command guard class sent the request. */
  guardClass?: CommandGuardClass;
}

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface UserQuestion {
  question: string;
  header?: string;
  options?: QuestionOption[];
  multiSelect?: boolean;
}

export interface QuestionRequest {
  requestId: string;
  sessionId: string;
  questions: UserQuestion[];
}

export interface PlanApprovalRequest {
  requestId: string;
  sessionId: string;
  reason: string;
}

export interface StreamState {
  sessionId: string;
  messageId: string;
  content: string;
  reasoning: string;
  preparingTool?: string | null;
  startedAt: number;
}

export interface ToolCatalogEntry {
  name: string;
  title: string;
  description: string;
  category: string;
  permission: string;
  parameters: {
    name: string;
    type: string;
    required?: boolean;
    description?: string;
  }[];
}

export interface ProviderPreset {
  id: string;
  name: string;
  type: string;
  baseUrl: string;
  models?: string[];
  isRecommended?: boolean;
  badge?: string | null;
  websiteUrl?: string | null;
  tags?: string[];
}

export interface FileNode {
  name: string;
  path: string; // relative to workspace
  type: 'file' | 'dir';
  children?: FileNode[];
  size?: number;
}

export interface WorkspaceInfo {
  name: string;
  path: string;
  relPath: string;
  isDefault: boolean;
  active: boolean;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  calls: number;
  byModel: Record<string, { inputTokens: number; outputTokens: number; calls: number }>;
  byDay: Record<string, { inputTokens: number; outputTokens: number; calls: number }>;
}

export type SkillScope = 'global' | 'project';

export interface SkillEntry {
  name: string;
  description: string;
  instructions: string;
  requiredTools: string[];
  scope: SkillScope;
  disabled: boolean;
  dirPath: string;
}

export interface AgentDefinitionEntry {
  name: string;
  description: string;
  model?: string;
  provider?: string;
  allowedTools: string[];
  disallowedTools: string[];
  prompt: string;
  scope: SkillScope;
  disabled: boolean;
  filePath: string;
}

export type McpScope = 'global' | 'project';

export interface McpServerConfig {
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  enabled?: boolean;
  disabledTools?: string[];
}

export interface McpServerEntry {
  name: string;
  scope: McpScope;
  config: McpServerConfig;
}

export interface McpServerStatus {
  name: string;
  scope: McpScope;
  state: 'connecting' | 'connected' | 'failed' | 'disabled';
  toolCount: number;
  tools: string[];
  error?: string;
}

export interface RunSnapshot {
  running: string[];
  streams: StreamState[];
  permissions: PermissionRequest[];
  questions: QuestionRequest[];
  plans: PlanApprovalRequest[];
  retries: Record<string, { attempt: number; maxRetries: number; error: string }>;
  compactions: Record<string, { status: 'started' | 'done' | 'failed'; message?: string }>;
  contextUsage: Record<string, { tokens: number; budget: number; estimated: boolean }>;
  toolCapWarnings: Record<string, { used: number; cap: number }>;
}

export type ServerEvent =
  | { type: 'sync'; snapshot: RunSnapshot }
  | { type: 'mcp_status'; statuses: McpServerStatus[] }
  | { type: 'hello'; workspace: string; workspaceName?: string; configDir: string }
  | { type: 'workspace_changed'; workspaces: WorkspaceInfo[]; active: string; workspace: string; workspaceName: string }
  | { type: 'session_updated'; session: ChatSession }
  | { type: 'session_deleted'; sessionId: string }
  | { type: 'message_added'; sessionId: string; message: StoredMessage }
  | { type: 'message_updated'; sessionId: string; message: StoredMessage }
  | { type: 'messages_deleted'; sessionId: string; messageIds: string[] }
  | { type: 'agent_start'; sessionId: string; turnId: string }
  | { type: 'assistant_stream'; state: StreamState }
  | { type: 'agent_done'; sessionId: string; turnId: string; durationMs: number; aborted?: boolean; error?: string }
  | { type: 'tool_start'; sessionId: string; message: ToolMessage }
  | { type: 'tool_progress'; sessionId: string; toolCallId: string; liveOutput: string }
  | { type: 'tool_result'; sessionId: string; message: ToolMessage }
  | { type: 'permission_request'; request: PermissionRequest }
  | { type: 'permission_resolved'; sessionId: string; requestId: string; choice: string }
  | { type: 'question_request'; request: QuestionRequest }
  | { type: 'question_resolved'; sessionId: string; requestId: string }
  | { type: 'plan_approval'; request: PlanApprovalRequest }
  | { type: 'plan_resolved'; sessionId: string; requestId: string; approved: boolean }
  | { type: 'context_usage'; sessionId: string; tokens: number; budget: number; estimated: boolean }
  | { type: 'retry'; sessionId: string; attempt: number; maxRetries: number; error: string }
  | { type: 'compaction'; sessionId: string; status: 'started' | 'done' | 'failed'; message?: string }
  | { type: 'tool_cap_warning'; sessionId: string; used: number; cap: number }
  | { type: 'terminal_data'; id: string; data: string }
  | { type: 'terminal_exit'; id: string; code: number }
  | { type: 'error'; sessionId?: string; message: string }
  | { type: 'config_updated' };

export type ClientEvent =
  | { type: 'chat_send'; sessionId: string; text: string; attachments?: Attachment[] }
  | { type: 'sync_request' }
  | { type: 'abort'; sessionId: string }
  | { type: 'permission_response'; sessionId: string; requestId: string; choice: 'once' | 'always' | 'reject' }
  | { type: 'question_response'; sessionId: string; requestId: string; answers: Record<string, string> }
  | { type: 'plan_response'; sessionId: string; requestId: string; approved: boolean; feedback?: string }
  | { type: 'terminal_create'; id: string; cols: number; rows: number; cwd?: string }
  | { type: 'terminal_input'; id: string; data: string }
  | { type: 'terminal_resize'; id: string; cols: number; rows: number }
  | { type: 'terminal_close'; id: string };
