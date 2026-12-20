"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { acceptsActionTransferReply, acceptsDiscussedPlan as isPlanApprovedMessage, acceptedVoicePlan, asksToTransferActions, dateRequestActions, displayedDiscussedPlan, isVoiceEndApproval, isVoicePlanConfirmationQuestion, refusesActionTransfer, rejectsPlan, requestsActionTransfer, spokenProposal, statedCommitments, transferDueDates } from "../lib/agreement";
import { coachingLanguage, frenchCoachingDisplay, FRENCH_COACH_GREETING, FRENCH_COACH_INSTRUCTION, type CoachingLanguage } from "../lib/coaching-language";
import { dueReminder, londonClock } from "../lib/action-record";
import { londonStart, resolveDueDate } from "../lib/action-plan";
import { useUatRecorder } from "../components/uat-recorder";
import { RecoverActions } from "../components/recover-actions";
import { ScheduleEditor } from "../components/schedule-editor";
import { Orbit, ArrowUpRight } from "lucide-react";
import { AccessGate } from "../components/access-gate";
import { CoachingLanding } from "../components/coaching-landing";
import { AIPresence } from "../components/ai-presence";
import { useConversation } from "@elevenlabs/react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Select } from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { isSafetyKind, isSafetyReplyMessage, type SafetyKind } from "../lib/safety-reply";
import {
  buildPlanIcs,
  editPlanItem,
  formatDueDate,
  googleCalendarUrl,
  londonToday,
  normalisePlanItems,
  type PlanItem
} from "../lib/action-plan";
import {
  ACTION_STORAGE_ERROR,
  actionsClaimedDone,
  buildActionCheckIn,
  formatPreviousActionsVariable,
  isActionOverdue,
  parseTrackedAction,
  reminderCompletionsToApply,
  reminderMatchesAction,
  sessionActionProgress,
  splitActions,
  type TrackedAction
} from "../lib/action-record";
import {
  prepareSessionSave,
  SESSION_NOTHING_TO_SAVE,
  SESSION_STORAGE_ERROR,
  type SessionSavePayload,
  type SessionSummary
} from "../lib/session-record";
import { SessionSaveCoordinator } from "../lib/session-save-queue";
import { errorPayload, successOf } from "../lib/server/request-validation";

type AppScreen = "cover" | "access" | "welcome" | "session";
type CoachGender = "male" | "female";
type ChatRole = "assistant" | "user";
type CoachingStartMode = "text" | "voice";
type VoiceChannelStatus = "disconnected" | "connecting" | "connected";
type CalendarAgreement = "pending" | "agreed" | "skip";

type ChatMessage = {
  role: ChatRole;
  content: string;
  // Set when the chat API returned a fixed safety reply (crisis, HR referral or medical boundary).
  // Safety replies are excluded from Action Hub import and transcript action extraction.
  safety?: SafetyKind;
};

type TrialStatus = {
  sessionsLimit: number;
  sessionsUsed: number;
  sessionsRemaining: number;
  activeSessionId: string | null;
};

type SessionSnapshot = {
  version: 1;
  screen: string;
  sessionActive: boolean;
  coachingStartMode: string;
  language?: CoachingLanguage;
  coachGender: string;
  conversationContext: string;
  chatMessages: ChatMessage[];
  executionToolsEnabled: boolean;
  actionHubItems: string[];
  actionDueDates: Record<string, string>;
  actionCalendarAgreements: Record<string, CalendarAgreement>;
  deliveryEmail: string;
  deliveryName: string;
  calendarAction: string;
  calendarStartLocal: string;
  trialStatus: TrialStatus | null;
  authenticatedBetaUsername: string | null;
  pendingPlanItems: string[];
  pendingPlanSignature: string;
  appliedPlanSignature: string;
  // Structured end-of-session plan (activities + agreed dates) from the chat API.
  planDraft?: PlanItem[] | null;
  planConfirmed?: boolean;
  openedSessionId?: string | null;
  openedSummary?: SessionSummary | null;
};

type SessionListItem = {
  id: string;
  title?: string;
  context?: string;
  style?: string;
  createdAt?: string;
  summary?: SessionSummary;
};

type AssistantToolCall = {
  name: string;
  payload?: unknown;
  raw: string;
};

type ToolPlanItem = {
  action: string;
};

type HubFeedbackTarget = "email" | "calendar" | "all" | "combined" | `item:${number}`;
type HubFeedback = { target: HubFeedbackTarget; tone: "error" | "success"; text: string };

type ReminderItem = {
  id: string;
  action: string;
  dueAt: string;
  toEmail: string;
  createdAt: string;
  completedAt: string | null;
  browserNotifiedAt: string | null;
};

const MAX_BETA_USERS = 8;
const MAX_TRIAL_SESSIONS = 1;
const SHARED_TEST_MAX_TRIAL_SESSIONS = 2;
const SHARED_TEST_QUERY_KEYS = ["test", "sharedTest", "shared_test"] as const;
const REQUIRE_BETA_LOGIN = process.env.NEXT_PUBLIC_REQUIRE_BETA_LOGIN === "true";
const TRIAL_STATE_STORAGE_KEY_PREFIX = "agenticCoach.trialState.v7";
const TRIAL_STATE_STORAGE_KEY_ROOT = "agenticCoach.trialState.";
const TRIAL_RESET_QUERY_KEYS = ["trialReset", "resetTrial", "reset_trial", "renewTrial"] as const;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SESSION_SNAPSHOT_STORAGE_KEY = "agenticCoach.sessionSnapshot.v1";
const REMINDERS_STORAGE_KEY = "agenticCoach.reminders.v1";
const REMINDER_POLL_MS = 30_000;
const VOICE_CONNECT_TIMEOUT_MS = 5_000;
const VOICE_TOKEN_TIMEOUT_MS = 2_500;
const VOICE_CONNECT_POLL_MS = 100;
const VOICE_LAST_ATTEMPT_STORAGE_KEY = "agenticCoach.voice.lastAttempt.v1";
const ENABLE_WEBSOCKET_VOICE_FALLBACK =
  process.env.NEXT_PUBLIC_VOICE_ENABLE_WEBSOCKET_FALLBACK !== "false";
const VOICE_CONTEXT_GUARDRAIL =
  "Never verbalize internal automation/tool details. Do not speak words like calling tool, payload, connector, debug, or internal steps. Speak only natural coaching responses. The app handles explicit requests to transfer agreed goals to Action Hub. Tell the coachee to watch for the Action Hub confirmation; never claim you saved it or say they need an external tracker.";
const TEST_TRIAL_STATUS: TrialStatus = {
  sessionsLimit: 999,
  sessionsUsed: 0,
  sessionsRemaining: 999,
  activeSessionId: null
};

const INITIAL_COACH_MESSAGE =
  "Welcome. What outcome would make this coaching session most valuable for you today?";

const PLAN_INTENT_PATTERN =
  /\b(create|build|make|generate|draft|prepare|show|give)\b[\s\w]{0,40}\b(coaching plan|action plan|development plan|plan)\b|\b(action plan|development plan|coaching plan)\b/i;
const PLAN_NEGATIVE_PATTERN = /\b(don't|do not|not now|no plan|without plan)\b/i;
const PLAN_OUTPUT_PATTERN = /^#{1,6}\s*(reflection|focus plan|first step|action plan|development plan)\b/im;
const PLAN_TRANSFER_SIGNAL_PATTERN =
  /\b(action plan|focus plan|owner\s*:|deadline\s*:|success signal\s*:|action\s*\d+\s*[:\-]|(?:one|two|three|four|five)\.)\b/i;
const END_SESSION_PROMPT_PATTERN = /\bwould you like to end (the )?coaching session now\??\b/i;
const END_SESSION_APPROVAL_PATTERN =
  /\b(yes|yeah|yep|ok|okay|sure|please|go ahead|do it|end it|end session|stop|close|finish)\b/i;
const END_SESSION_REJECTION_PATTERN = /\b(no|not now|later|continue|keep going)\b/i;

const COACH_ENDING_MESSAGE =
  "Hopefully you found this of use, look forward to our next session, thanks";

const conversationContexts = [
  { id: "visibility", label: "Visibility & influence" },
  { id: "communication", label: "Communication" },
  { id: "leadership", label: "Leadership" },
  { id: "performance", label: "Performance" }
] as const;

const coachProfiles = {
  male: {
    label: "Male coach",
    displayName: "Male coach",
    avatarSrc: "/pexels-8837558.jpg",
    avatarAlt: "Male executive coach"
  },
  female: {
    label: "Female coach",
    displayName: "Female coach",
    avatarSrc: "/u-1698499352020-521e54040e04.jpg",
    avatarAlt: "Female executive coach"
  }
} as const;

const normalizeUsernameInput = (value: string) => value.trim();

const resolveAllowedBetaUsername = (raw: string) => {
  const normalized = normalizeUsernameInput(raw);
  if (!normalized) {
    return null;
  }

  const matched = normalized.match(/^beta([1-9]\d*)$/i);
  if (!matched) {
    return null;
  }

  const index = Number(matched[1]);
  if (!Number.isInteger(index) || index < 1 || index > MAX_BETA_USERS) {
    return null;
  }

  return `Beta${index}`;
};

const isSharedTestMode = () => {
  if (typeof window === "undefined") {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  return SHARED_TEST_QUERY_KEYS.some((key) => params.has(key));
};

const getMaxTrialSessions = () => (isSharedTestMode() ? SHARED_TEST_MAX_TRIAL_SESSIONS : MAX_TRIAL_SESSIONS);

const normalizeTrialStatus = (raw?: Partial<TrialStatus> | null): TrialStatus => {
  const sessionsLimit = getMaxTrialSessions();
  const sessionsUsed = Math.max(0, Math.min(sessionsLimit, Number(raw?.sessionsUsed ?? 0)));
  const sessionsRemaining = Math.max(0, sessionsLimit - sessionsUsed);

  return {
    sessionsLimit,
    sessionsUsed,
    sessionsRemaining,
    activeSessionId:
      typeof raw?.activeSessionId === "string" && raw.activeSessionId.trim().length > 0
        ? raw.activeSessionId
        : null
  };
};

const getTrialStorageKey = (betaUsername?: string | null) => {
  const modeSuffix = isSharedTestMode() ? ":shared-test" : ":standard";
  const resolved = resolveAllowedBetaUsername(betaUsername ?? "");
  return resolved
    ? `${TRIAL_STATE_STORAGE_KEY_PREFIX}${modeSuffix}:${resolved.toLowerCase()}`
    : `${TRIAL_STATE_STORAGE_KEY_PREFIX}${modeSuffix}:guest`;
};

const normalizeToolCallName = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[:\s-]+/g, "_");

const TOOL_CALL_START_PATTERN = /(?:\(\s*)?calling tool\b/i;
const TOOL_CALL_NAME_PATTERN = /(?:\(\s*)?calling tool\s*:?\s*([a-zA-Z0-9_:-]+)/i;

const findToolCallBlockEnd = (text: string, startIndex: number) => {
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escaped = false;

  for (let index = startIndex; index < text.length; index += 1) {
    const character = text[index];

    if (escaped) {
      escaped = false;
      continue;
    }

    if ((inSingleQuote || inDoubleQuote) && character === "\\") {
      escaped = true;
      continue;
    }

    if (!inDoubleQuote && character === "'") {
      inSingleQuote = !inSingleQuote;
      continue;
    }

    if (!inSingleQuote && character === "\"") {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }

    if (inSingleQuote || inDoubleQuote) {
      continue;
    }

    if (character === "(") {
      depth += 1;
      continue;
    }

    if (character === ")") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }

  return -1;
};

const stripToolCallArtifacts = (text: string) =>
  text
    .replace(/(?:\(\s*)?calling tool\b[\s\S]*?(?:\n{2,}|$)/gi, "\n")
    .replace(/^\s*calling tool\b.*$/gim, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const INTERNAL_ASSISTANT_ARTIFACT_LINE_PATTERN =
  /^\s*(?:\(\s*)?(?:calling\s*tool|tool\s*call|tool:|debug:)\b.*$/gim;
const INTERNAL_ASSISTANT_JARGON_LINE_PATTERN =
  /^\s*.*\b(payload|connector(?:s)?)\b.*$/gim;

const sanitizeAssistantDisplayText = (text: string) =>
  text
    .replace(INTERNAL_ASSISTANT_ARTIFACT_LINE_PATTERN, "")
    .replace(INTERNAL_ASSISTANT_JARGON_LINE_PATTERN, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const tryParseToolPayload = (rawPayload: string): unknown => {
  const trimmed = rawPayload.trim();
  if (!trimmed) {
    return undefined;
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    const objectStart = trimmed.indexOf("{");
    const objectEnd = trimmed.lastIndexOf("}");
    if (objectStart >= 0 && objectEnd > objectStart) {
      const objectCandidate = trimmed.slice(objectStart, objectEnd + 1);
      try {
        return JSON.parse(objectCandidate);
      } catch {
        // no-op
      }
    }
  }

  return trimmed;
};

const extractAssistantToolCalls = (rawText: string) => {
  const toolCalls: AssistantToolCall[] = [];
  let cleanedText = "";
  let cursor = 0;

  while (cursor < rawText.length) {
    const relativeStart = rawText.slice(cursor).search(TOOL_CALL_START_PATTERN);
    if (relativeStart < 0) {
      cleanedText += rawText.slice(cursor);
      break;
    }

    const startIndex = cursor + relativeStart;
    cleanedText += rawText.slice(cursor, startIndex);

    let endIndex = findToolCallBlockEnd(rawText, startIndex);
    if (endIndex < 0) {
      const paragraphBreak = rawText.indexOf("\n\n", startIndex);
      endIndex = paragraphBreak >= 0 ? paragraphBreak - 1 : rawText.length - 1;
    }

    const block = rawText.slice(startIndex, endIndex + 1);
    const nameMatch = block.match(TOOL_CALL_NAME_PATTERN);
    const name = normalizeToolCallName(String(nameMatch?.[1] ?? ""));

    if (name) {
      const payloadLabelMatch = block.match(/\bwith payload\s*:?\s*/i);
      let payloadRaw = "";

      if (payloadLabelMatch && payloadLabelMatch.index !== undefined) {
        const payloadStart = payloadLabelMatch.index + payloadLabelMatch[0].length;
        payloadRaw = block
          .slice(payloadStart)
          .replace(/\)\s*$/, "")
          .trim();
      }

      toolCalls.push({
        name,
        payload: payloadRaw ? tryParseToolPayload(payloadRaw) : undefined,
        raw: block.trim()
      });
    }

    cursor = endIndex + 1;
  }

  const displayText = stripToolCallArtifacts(cleanedText);

  return { displayText, toolCalls };
};

const resolveAssistantDisplayText = (
  rawText: string,
  toolEnvelope: { displayText: string; toolCalls: AssistantToolCall[] }
) => {
  const baseText =
    toolEnvelope.toolCalls.length > 0
      ? toolEnvelope.displayText
      : toolEnvelope.displayText || rawText;
  return sanitizeAssistantDisplayText(baseText);
};

const isAutomationArtifactMessage = (text: string) =>
  /\b(calling tool|tool call|with payload|payload\s*[:{]|connector(?:s)?\s*[:{]|save_action_plan|end_session|debug)\b/i.test(
    text
  );

const coerceAssistantToolCall = (value: unknown): AssistantToolCall | null => {
  if (!value || typeof value !== "object") {
    return null;
  }

  const record = value as Record<string, unknown>;
  const name = normalizeToolCallName(String(record.name ?? ""));
  if (!name) {
    return null;
  }

  const payload = record.payload;
  let payloadText = "";
  if (payload !== undefined) {
    try {
      payloadText = ` with payload ${JSON.stringify(payload)}`;
    } catch {
      payloadText = " with payload [unserializable]";
    }
  }
  const raw =
    typeof record.raw === "string" && record.raw.trim().length > 0
      ? record.raw.trim()
      : `(Calling tool ${name}${payloadText})`;

  return {
    name,
    payload,
    raw
  };
};

const extractAssistantToolCallsFromApi = (toolCalls: unknown): AssistantToolCall[] => {
  if (!Array.isArray(toolCalls)) {
    return [];
  }

  return toolCalls
    .map((toolCall) => coerceAssistantToolCall(toolCall))
    .filter((toolCall): toolCall is AssistantToolCall => Boolean(toolCall));
};

const extractPlanItemsFromToolPayload = (payload: unknown): ToolPlanItem[] => {
  let sourcePayload = payload;
  if (typeof sourcePayload === "string") {
    sourcePayload = tryParseToolPayload(sourcePayload);
  }

  if (!sourcePayload || typeof sourcePayload !== "object") {
    return [];
  }

  const source = sourcePayload as Record<string, unknown>;
  const rawItems = source.action_plan ?? source.actions ?? source.plan ?? [];
  if (!Array.isArray(rawItems)) {
    return [];
  }

  return rawItems
    .map((item) => {
      if (!item || typeof item !== "object") {
        return null;
      }
      const action = String((item as Record<string, unknown>).action ?? "").trim();
      return action ? { action } : null;
    })
    .filter((item): item is ToolPlanItem => Boolean(item));
};

const extractPlanItemsFromToolRaw = (rawText: string): ToolPlanItem[] => {
  const actionPattern = /"action"\s*:\s*"([^"]+)"/gi;
  const actions: string[] = [];

  let match = actionPattern.exec(rawText);
  while (match) {
    const action = String(match[1] ?? "").replace(/\\"/g, "\"").trim();
    if (action) {
      actions.push(action);
    }
    match = actionPattern.exec(rawText);
  }

  return normalizeActionItems(actions).map((action) => ({ action }));
};

const extractActionItemsFromText = (text: string) => {
  const bulletPattern = /^\s*([-*+]\s+|\d+[.)]\s+)(.+)$/;
  const actionLinePattern = /^\s*(action|step)\s*\d*\s*[:\-]\s+(.+)$/i;
  const lines = text.split("\n");
  const result: string[] = [];

  for (const line of lines) {
    const bulletMatch = line.match(bulletPattern);
    const actionLineMatch = line.match(actionLinePattern);
    const tableCells = line.includes("|")
      ? line
          .split("|")
          .map((cell) => cell.trim())
          .filter(Boolean)
      : [];

    let item = "";
    if (bulletMatch) {
      item = bulletMatch[2].trim();
    } else if (actionLineMatch) {
      item = actionLineMatch[2].trim();
    } else if (
      tableCells.length >= 2 &&
      !/^:?-{2,}:?$/.test(tableCells[0]) &&
      !/^action$/i.test(tableCells[0])
    ) {
      item = tableCells[0].match(/^\d+$/) ? tableCells[1] : tableCells[0];
    }

    if (!item) {
      continue;
    }

    const lowered = item.toLowerCase();
    if (result.some((existing) => existing.toLowerCase() === lowered)) {
      continue;
    }

    result.push(item);
  }

  return result;
};

const sanitizeNarrativeActionCandidate = (value: string) =>
  value
    .replace(/\bowner\s*:\s*[\s\S]*$/i, "")
    .replace(/\bdeadline\s*:\s*[\s\S]*$/i, "")
    .replace(/\bsuccess signal\s*:\s*[\s\S]*$/i, "")
    .replace(/^[:;,\-\s]+/, "")
    .replace(/\s+/g, " ")
    .replace(/[;,\.\s]+$/, "")
    .trim();

const isLikelyNarrativeAction = (value: string) => {
  const words = value.split(/\s+/).filter(Boolean);
  if (words.length < 4 || words.length > 40) {
    return false;
  }

  if (
    /\b(action hub|coachee email|calendar fields|does this action plan work|would you like|if you are happy|if you're happy)\b/i.test(
      value
    )
  ) {
    return false;
  }

  if (/^#{1,6}\s*/.test(value) || /\b(reflection|focus plan|first step)\b/i.test(value)) {
    return false;
  }

  return /\b(define|rehearse|deliver|schedule|create|draft|prepare|practice|review|track|share|set|block|ask|send|complete|follow up|align|meet)\b/i.test(
    value
  );
};

const extractActionItemsFromPlanNarrative = (text: string) => {
  const compact = text.replace(/\r/g, " ").replace(/\n+/g, " ").replace(/\s+/g, " ").trim();
  if (!compact) {
    return [];
  }

  const results: string[] = [];
  const pushCandidate = (raw: string) => {
    const cleaned = sanitizeNarrativeActionCandidate(raw);
    if (!cleaned || !isLikelyNarrativeAction(cleaned)) {
      return;
    }
    if (results.some((existing) => existing.toLowerCase() === cleaned.toLowerCase())) {
      return;
    }
    results.push(cleaned);
  };

  const numberedPattern = /(?:^|\s)(?:[1-9]\d*)[.)]\s*(.*?)(?=(?:\s(?:[1-9]\d*)[.)]\s)|$)/g;
  let numberedMatch = numberedPattern.exec(compact);
  while (numberedMatch) {
    pushCandidate(String(numberedMatch[1] ?? ""));
    numberedMatch = numberedPattern.exec(compact);
  }

  const ordinalPattern =
    /\b(first|second|third)\b\s*(?:action|step)?\s*[:\-]?\s*(.*?)(?=(?:\b(?:first|second|third)\b\s*(?:action|step)?\s*[:\-]?)|$)/gi;
  let ordinalMatch = ordinalPattern.exec(compact);
  while (ordinalMatch) {
    pushCandidate(String(ordinalMatch[2] ?? ""));
    ordinalMatch = ordinalPattern.exec(compact);
  }

  const wordNumberPattern =
    /(?:^|\s)(one|two|three|four|five)\.\s*(.*?)(?=(?:\s(?:one|two|three|four|five)\.\s)|$)/gi;
  let wordNumberMatch = wordNumberPattern.exec(compact);
  while (wordNumberMatch) {
    pushCandidate(String(wordNumberMatch[2] ?? ""));
    wordNumberMatch = wordNumberPattern.exec(compact);
  }

  const stepPattern =
    /\b(?:action|step)\s*(?:\d+|one|two|three|first|second|third)?\s*[:\-]\s*(.*?)(?=(?:\b(?:action|step)\s*(?:\d+|one|two|three|first|second|third)?\s*[:\-])|$)/gi;
  let stepMatch = stepPattern.exec(compact);
  while (stepMatch) {
    pushCandidate(String(stepMatch[1] ?? ""));
    stepMatch = stepPattern.exec(compact);
  }

  return results;
};

const normalizeActionItems = (items: string[]) => {
  const result: string[] = [];

  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) {
      continue;
    }

    const lowered = trimmed.toLowerCase();
    if (result.some((existing) => existing.toLowerCase() === lowered)) {
      continue;
    }

    result.push(trimmed);
  }

  return result;
};

const parseActionDueDateInput = (raw: string) => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    return londonStart(trimmed, "09:00");
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const isPlanRejectedMessage = (text: string) => rejectsPlan(text);

const hasPlanTransferSignal = (text: string, itemCount: number) =>
  PLAN_OUTPUT_PATTERN.test(text) || /does this action plan work for you\??/i.test(text) || asksToTransferActions(text) || itemCount >= 1 && PLAN_TRANSFER_SIGNAL_PATTERN.test(text);

const isEndSessionApprovedMessage = (text: string) => {
  const normalized = text.trim();
  if (!normalized || END_SESSION_REJECTION_PATTERN.test(normalized)) {
    return false;
  }
  return END_SESSION_APPROVAL_PATTERN.test(normalized);
};

const buildActionPlanSignature = (items: string[]) =>
  normalizeActionItems(items)
    .map((item) => item.toLowerCase())
    .join("||");

const formatSessionWhen = (value: unknown) => {
  const date = new Date(String(value ?? ""));
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
};

const isStoredChatMessage = (value: unknown): value is ChatMessage => {
  if (!value || typeof value !== "object") return false;
  const message = value as ChatMessage;
  return (message.role === "user" || message.role === "assistant") && typeof message.content === "string";
};

const getTrialResetRequested = () => {
  // Fix #4: the ?trialReset bypass only works in local development, never in production builds.
  if (typeof window === "undefined" || process.env.NODE_ENV === "production") {
    return false;
  }

  const params = new URLSearchParams(window.location.search);
  return TRIAL_RESET_QUERY_KEYS.some((key) => params.has(key));
};

const clearAllTrialStates = () => {
  if (typeof window === "undefined") {
    return;
  }

  const keysToRemove: string[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key && key.startsWith(TRIAL_STATE_STORAGE_KEY_ROOT)) {
      keysToRemove.push(key);
    }
  }

  keysToRemove.forEach((key) => window.localStorage.removeItem(key));
};

function ActionProgress({
  actions,
  error,
  notice,
  onToggle, onSchedule
}: {
  actions: TrackedAction[];
  error: string;
  notice: string;
  onSchedule: (id: string, patch: object) => Promise<boolean>;
  onToggle: (action: TrackedAction) => void;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  const today = londonToday(now);
  const grouped = splitActions(actions, today);
  const groups = [
    { id: "overdue", label: "Overdue", items: grouped.overdue },
    { id: "open", label: "Open", items: grouped.open },
    { id: "done", label: "Done", items: grouped.done }
  ].filter((group) => group.items.length > 0);

  return (
    <section className="action-progress" aria-label="Action progress" data-testid="action-progress">
      <h3>Your actions</h3>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? <p className="info">{notice}</p> : null}
      {!error && actions.length === 0 ? (
        <p className="info">No saved actions yet. Move a discussed plan here to add a date and email.</p>
      ) : null}
      {groups.length > 0 ? (
        <div className="action-progress-list">
          {groups.map((group) => (
            <div key={group.id} className="action-progress-group">
              <p className="action-progress-label">{group.label}</p>
              {group.items.map((action) => (
                <div key={action.id} className="action-progress-item" data-testid="action-progress-item">
                  <input
                    type="checkbox"
                    checked={action.status === "done"}
                    aria-label={action.status === "done" ? `Reopen ${action.title}` : `Mark ${action.title} done`}
                    onChange={() => onToggle(action)}
                  />
                  <span>
                    <span className="action-progress-title">{action.title}</span>
                    <span className="action-progress-due">
                      {action.dueAt
                        ? `${isActionOverdue(action, today) ? "Overdue" : "Due"} ${formatDueDate(action.dueAt)}`
                        : "No date yet"}
                      {action.dueTime && " · " + action.dueTime + " UK"}
                    </span>
                    {dueReminder(action, today, londonClock(now)) && <strong role="status">Reminder · Due now or overdue</strong>}
                    {action.status === "open" && <ScheduleEditor action={action} save={onSchedule} />}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export default function HomePage() {
  const recorder = useUatRecorder();
  const [screen, setScreen] = useState<AppScreen>("cover");

  const [username, setUsername] = useState("");
  const [authError, setAuthError] = useState("");
  const [isAuthenticatingTrial, setIsAuthenticatingTrial] = useState(false);
  const [authenticatedBetaUsername, setAuthenticatedBetaUsername] = useState<string | null>(null);

  const [trialStatus, setTrialStatus] = useState<TrialStatus | null>(null);
  const [sessionActive, setSessionActive] = useState(false);
  const [coachingStartMode, setCoachingStartMode] = useState<CoachingStartMode>("text");
  const [voiceChannelStatus, setVoiceChannelStatus] = useState<VoiceChannelStatus>("disconnected");
  const [isVoiceAgentSpeaking, setIsVoiceAgentSpeaking] = useState(false);

  const [language, setLanguage] = useState<CoachingLanguage>("en");
  const french = language === "fr";
  const [coachGender, setCoachGender] = useState<CoachGender>("male");
  const [conversationContext, setConversationContext] =
    useState<(typeof conversationContexts)[number]["id"]>("visibility");

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    { role: "assistant", content: INITIAL_COACH_MESSAGE }
  ]);
  const [chatInput, setChatInput] = useState("");
  const [isChatting, setIsChatting] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [sessionHistory, setSessionHistory] = useState<SessionListItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [openedSessionId, setOpenedSessionId] = useState<string | null>(null);
  const [openedSummary, setOpenedSummary] = useState<SessionSummary | null>(null);
  const [sessionSaveFailed, setSessionSaveFailed] = useState(false);

  const [executionToolsEnabled, setExecutionToolsEnabled] = useState(false);
  const [actionHubItems, setActionHubItems] = useState<string[]>([]);
  const [deliveryEmail, setDeliveryEmail] = useState("");
  const [deliveryName, setDeliveryName] = useState("");
  const [calendarAction, setCalendarAction] = useState("");
  const [calendarStartLocal, setCalendarStartLocal] = useState("");
  const [actionDueDates, setActionDueDates] = useState<Record<string, string>>({});
  const [actionCalendarAgreements, setActionCalendarAgreements] = useState<
    Record<string, CalendarAgreement>
  >({});
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const remindersRef = useRef<ReminderItem[]>([]);
  const [trackedActions, setTrackedActionsState] = useState<TrackedAction[]>([]);
  const [actionsError, setActionsError] = useState("");
  const [actionsNotice, setActionsNotice] = useState("");
  const [pendingActionUpdates, setPendingActionUpdates] = useState<Array<{ id: string; title: string }>>([]);
  const trackedActionsRef = useRef<TrackedAction[]>([]);
  const migratedActionIdsRef = useRef<Set<string>>(new Set());
  const setTrackedActions = (next: TrackedAction[]) => {
    trackedActionsRef.current = next;
    setTrackedActionsState(next);
  };
  const commitReminders = (next: ReminderItem[]) => {
    remindersRef.current = next;
    setReminders(next);
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Reminders stay in memory for this visit when storage is full.
    }
  };
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">(
    "unsupported"
  );
  const [isSendingPlanEmail, setIsSendingPlanEmail] = useState(false);
  const [isSendingCalendarInvite, setIsSendingCalendarInvite] = useState(false);
  const [isSendingAllCalendarInvites, setIsSendingAllCalendarInvites] = useState(false);
  const [isSendingCombinedDelivery, setIsSendingCombinedDelivery] = useState(false);
  const [hubFeedback, setHubFeedbackState] = useState<HubFeedback | null>(null);
  // Structured action plan from the chat API: editable in the Action Hub, then confirmed and added to calendars.
  const [planDraft, setPlanDraftState] = useState<PlanItem[] | null>(null);
  const proposalTurn = useRef(-1);
  const [planConfirmed, setPlanConfirmedState] = useState(false);
  const [planFeedback, setPlanFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const planDraftRef = useRef<PlanItem[] | null>(null);
  const planConfirmedRef = useRef(false);
  const setPlanDraft = (next: PlanItem[] | null) => {
    planDraftRef.current = next;
    setPlanDraftState(next);
  };
  const setPlanConfirmed = (next: boolean) => {
    planConfirmedRef.current = next;
    setPlanConfirmedState(next);
  };

  const chatMessagesRef = useRef(chatMessages);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const pendingPlanSignatureRef = useRef("");
  const pendingPlanItemsRef = useRef<string[]>([]);
  const pendingPlanAssistantIndexRef = useRef(-1);
  const appliedPlanSignatureRef = useRef("");
  const sessionActiveRef = useRef(sessionActive);
  const coachingStartModeRef = useRef<CoachingStartMode>(coachingStartMode);
  const conversationContextRef = useRef(conversationContext);
  const coachGenderRef = useRef(coachGender);
  const actionHubItemsRef = useRef(actionHubItems);
  const actionDueDatesRef = useRef(actionDueDates);
  const saveCoordinatorRef = useRef<SessionSaveCoordinator<SessionSavePayload> | null>(null);
  if (!saveCoordinatorRef.current) {
    saveCoordinatorRef.current = new SessionSaveCoordinator();
  }
  const sessionEpochRef = useRef(0);
  conversationContextRef.current = conversationContext;
  coachGenderRef.current = coachGender;
  actionHubItemsRef.current = actionHubItems;
  actionDueDatesRef.current = actionDueDates;
  const voiceBootingRef = useRef(false);
  const voiceAutoConnectAttemptedRef = useRef(false);
  const voiceChannelStatusRef = useRef<VoiceChannelStatus>(voiceChannelStatus);
  const awaitingEndSessionApprovalRef = useRef(false);


  // Latest coaching reply (safety replies are not coaching content, so they never become the plan summary).
  const lastAssistantMessage =
    [...chatMessages].reverse().find((message) => message.role === "assistant" && !isSafetyReplyMessage(message))
      ?.content ?? "";

  const reminderItemsSorted = useMemo(
    () => [...reminders].sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime()),
    [reminders]
  );
  const clearPendingActionPlan = () => {
    pendingPlanSignatureRef.current = "";
    pendingPlanItemsRef.current = [];
    pendingPlanAssistantIndexRef.current = -1;
  };

  const finalizeActionPlan = (
    rawItems: string[],
    signatureHint?: string,
    options?: { autoImported?: boolean }
  ) => {
    const normalized = normalizeActionItems(signatureHint?.startsWith("structured:") ? rawItems : [...actionHubItemsRef.current, ...rawItems]);
    if (normalized.length === 0) {
      return false;
    }

    const signature = signatureHint?.trim() || buildActionPlanSignature(normalized);
    if (!signature) {
      return false;
    }

    appliedPlanSignatureRef.current = signature;
    clearPendingActionPlan();
    setExecutionToolsEnabled(true);
    actionHubItemsRef.current = normalized;
    setActionHubItems(normalized);
    setStatusMessage(
      options?.autoImported
        ? "Action plan imported automatically to Action Hub. Add the coachee email and set due date per action."
        : "Action plan finalised and moved to Action Hub. Add the coachee email and set due date per action."
    );
    return true;
  };

  const updatePlanItem = (index: number, patch: Partial<PlanItem>) => {
    const current = planDraftRef.current ?? [];
    const next = current.map((item, itemIndex) => (itemIndex === index ? editPlanItem(item, patch) : item));
    setPlanDraft(next);
    setPlanFeedback(null);
  };

  // Confirming moves the plan into the Action Hub with its dates (and marks dated actions as agreed for calendar).
  const confirmStructuredPlan = () => {
    const items = (planDraftRef.current ?? [])
      .map((item) => ({ ...item, activity: item.activity.replace(/\s+/g, " ").trim() }))
      .filter((item) => item.activity.length > 0);
    if (items.length === 0) {
      setPlanFeedback({ tone: "error", text: "Add at least one action before confirming." });
      return false;
    }
    const activities = normalizeActionItems(items.map((item) => item.activity));
    if (!finalizeActionPlan(activities, `structured:${buildActionPlanSignature(activities)}`)) {
      return false;
    }
    setActionDueDates((previous) => {
      const next = { ...previous };
      items.forEach((item) => {
        if (item.dueDate) next[item.activity] = item.dueDate;
      });
      return next;
    });
    setActionCalendarAgreements((previous) => {
      const next = { ...previous };
      items.forEach((item) => {
        next[item.activity] = item.dueDate ? "agreed" : previous[item.activity] ?? "pending";
      });
      return next;
    });
    setCalendarAction((previous) => previous || activities[0] || "");
    setPlanDraft(items);
    setPlanConfirmed(true);
    const undated = items.filter((item) => !item.dueDate).length;
    setPlanFeedback({
      tone: undated ? "error" : "success",
      text: undated
        ? `Plan confirmed. ${undated} action${undated === 1 ? " still needs" : "s still need"} a date before it can go in your calendar.`
        : "Plan moved to Action Hub. Add a date and email on each action."
    });
    setStatusMessage("Action plan moved to Action Hub. Add a date and email on each action.");
    return true;
  };

  // Standards-compliant .ics (Europe/London, VEVENT + VALARM). Opens in Apple Calendar, Outlook or Google Calendar.
  const downloadPlanIcs = (items: PlanItem[], filename: string) => {
    const dated = items.filter((item) => item.dueDate);
    if (dated.length === 0) {
      setPlanFeedback({ tone: "error", text: "Add a due date first, then add it to your calendar." });
      return;
    }
    const ics = buildPlanIcs(dated);
    const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    const skipped = items.length - dated.length;
    setPlanFeedback({
      tone: "success",
      text: `Calendar file ready (${dated.length} action${dated.length === 1 ? "" : "s"}, with reminders). Open it to add to your calendar.${
        skipped ? ` ${skipped} undated action${skipped === 1 ? " was" : "s were"} left out.` : ""
      }`
    });
  };

  const appendLiveMessage = (role: ChatRole, rawContent: string) => {
    const content = rawContent.trim();
    if (!content) {
      return;
    }

    {
      const previous = chatMessagesRef.current;
      const last = previous[previous.length - 1];
      if (last && last.role === role && last.content.trim() === content) {
        return;
      }
      // The voice agent speaks its own greeting on connect. If the transcript still only holds the
      // built-in text greeting, replace it so the user doesn't see two welcomes.
      const replacesBuiltInGreeting =
        role === "assistant" &&
        previous.length === 1 &&
        previous[0].role === "assistant" &&
        (previous[0].content === INITIAL_COACH_MESSAGE || previous[0].content === FRENCH_COACH_GREETING);
      const next = replacesBuiltInGreeting ? [{ role, content }] : [...previous, { role, content }];
      recorder.log(role, content);
      chatMessagesRef.current = next;
      setChatMessages(next);
    }
  };

  // Fix #3: no hard-coded ElevenLabs IDs. The agent comes from the server's allow-list via the token
  // route; NEXT_PUBLIC_ELEVENLABS_AGENT_ID is only an optional hint (it must also be allow-listed).
  const resolveElevenLabsAgentId = () => process.env.NEXT_PUBLIC_ELEVENLABS_AGENT_ID?.trim() || "";

  const resolveElevenLabsVoiceId = (gender: CoachGender) =>
    (gender === "female"
      ? process.env.NEXT_PUBLIC_ELEVENLABS_VOICE_ID_FEMALE?.trim()
      : process.env.NEXT_PUBLIC_ELEVENLABS_VOICE_ID_MALE?.trim()) || undefined;

  const actionTransferRef = useRef<{ epoch: number; id: string; pending?: Promise<void> } | null>(null);

  const coachingMessages = () => chatMessagesRef.current.filter((message) => !isSafetyReplyMessage(message));

  const discussedPlanItems = () => {
    const today = londonToday();
    const draft = planDraftRef.current?.filter((item) => item.activity.trim().length > 0) ?? [];
    if (draft.length) return draft.slice(0, 6);
    return displayedDiscussedPlan(coachingMessages(), today).slice(0, 6);
  };

  // Puts the discussed Focus Plan into Action Hub immediately, then saves the same items
  // so each one can take a date, reminder email and calendar invite.
  const moveDiscussedPlanToHub = (source?: PlanItem[]) => {
    const today = londonToday();
    const seed = (source?.length ? source : discussedPlanItems())
      .map((item) => ({ ...item, activity: item.activity.replace(/\s+/g, " ").trim() }))
      .filter((item) => item.activity.length > 0)
      .slice(0, 6);
    if (!seed.length) {
      setActionsNotice("I didn't find a discussed action plan to move. Ask for a plan, then try again.");
      return;
    }
    const current = sessionEpochRef.current;
    let transfer = actionTransferRef.current;
    if (transfer?.epoch === current && transfer.pending) return;
    setPlanDraft(normalisePlanItems(seed, today, { restore: true }));
    if (!confirmStructuredPlan()) return;

    const plan = planDraftRef.current ?? seed;
    const actions = plan.map((item) => item.activity);
    const dates: Record<string, string> = { ...actionDueDatesRef.current };
    plan.forEach((item) => {
      if (item.dueDate) dates[item.activity] = item.dueDate;
    });
    actionDueDatesRef.current = dates;
    if (!transfer || transfer.epoch !== current) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      transfer = { epoch: current, id };
      actionTransferRef.current = transfer;
    }
    const activeTransfer = transfer;
    setActionsNotice("Moving the discussed plan to Action Hub…");
    activeTransfer.pending = (async () => {
      try {
        const response = await fetch("/api/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            clientSessionId: activeTransfer.id,
            transferActionsOnly: true,
            messages: chatMessagesRef.current,
            plan: normalisePlanItems(plan, today, { restore: true }),
            planConfirmed: true,
            actionHubItems: actions,
            actionDueDates: dates
          })
        });
        const data = await response.json();
        const saved = Array.isArray(data.actions)
          ? data.actions.map(parseTrackedAction).filter((item: TrackedAction | null): item is TrackedAction => item !== null)
          : [];
        if (!response.ok || saved.length !== actions.length) throw new Error("Action transfer incomplete");
        if (sessionEpochRef.current !== current) return;
        const summary = saved.map(({ title, dueAt }) => (dueAt ? `${title} (due ${formatDueDate(dueAt)})` : title)).join("; ");
        setActionsNotice(`Moved to Action Hub: ${summary}. Add a date and email on each action.`);
        const kept = trackedActionsRef.current.filter((item) => !saved.some((row) => row.id === item.id));
        setTrackedActions([...saved, ...kept]);
        void loadTrackedActions();
      } catch {
        if (sessionEpochRef.current === current) {
          setActionsNotice("The plan is in Action Hub on this page. Saving it failed, so add dates and email here or try Move to Action Hub again.");
        }
      } finally {
        activeTransfer.pending = undefined;
      }
    })();
  };

  const transferVoiceActions = (request: string) => {
    const today = londonToday();
    const draft = planDraftRef.current;
    const hub = actionHubItemsRef.current;
    const pending = pendingPlanItemsRef.current;
    const pastAssistantPlan = [...chatMessagesRef.current].reverse()
      .filter((message) => message.role === "assistant" && !isSafetyReplyMessage(message)).slice(0, 3)
      .map(({ content }) => normalizeActionItems([
        ...extractActionItemsFromText(content),
        ...extractActionItemsFromPlanNarrative(content),
        ...extractPlanItemsFromToolRaw(content).map(({ action }) => action)
      ]))
      .find((items) => items.length > 1);
    const lastCoachTurn = [...chatMessagesRef.current].reverse()
      .find((message) => message.role === "assistant" && !isSafetyReplyMessage(message));
    const spokenRecap = dateRequestActions(lastCoachTurn?.content ?? "");
    const datesFromRequest = transferDueDates(request, spokenRecap.length, londonToday());
    const datedSpokenRecap = spokenRecap.length > 0 && datesFromRequest.every(Boolean) ? spokenRecap : null;
    const displayed = discussedPlanItems();
    const actions = normalizeActionItems(displayed.length ? displayed.map(({ activity }) => activity)
      : hub.length ? hub
      : pending.length ? pending
      : datedSpokenRecap ?? pastAssistantPlan ?? statedCommitments(chatMessagesRef.current)).slice(0, 6);
    if (!actions.length) {
      setActionsNotice("I didn't find a clear plan to transfer. Review or create an action plan, then try again.");
      return;
    }
    const explicit = transferDueDates(request, actions.length, today);
    const plan = actions.map((activity, index) => {
      const existing = displayed.find((item) => item.activity.trim() === activity) ?? draft?.find((item) => item.activity.trim() === activity);
      const dueDate = explicit[index] ?? existing?.dueDate ?? actionDueDatesRef.current[activity] ?? resolveDueDate(activity, today);
      return { ...existing, activity, dueDate };
    });
    moveDiscussedPlanToHub(normalisePlanItems(plan, today, { restore: true }));
  };

  const elevenConversation = useConversation({
    onDebug: (event) => {
      if (event && typeof event === "object" && "type" in event && event.type === "audio_element_ready") {
        // The pinned SDK appends the WebRTC agent element just before this event.
        recorder.captureCoach(document.body.lastElementChild);
      }
    },
    onConnect: () => {
      setVoiceChannelStatus("connected");
      setErrorMessage("");
      setStatusMessage("Voice channel connected. Speak naturally.");
    },
    onDisconnect: () => {
      recorder.detachCoach();
      setVoiceChannelStatus("disconnected");
      setIsVoiceAgentSpeaking(false);
      if (sessionActiveRef.current && coachingStartModeRef.current === "voice") {
        setStatusMessage("Voice channel disconnected. You can continue by text or reconnect voice.");
      }
    },
    onError: (message) => {
      recorder.log("connection", "error");
      const resolved =
        typeof message === "string" && message.trim() ? message : "Voice channel error.";
      setVoiceChannelStatus("disconnected");
      setIsVoiceAgentSpeaking(false);
      setErrorMessage(resolved);
    },
    onModeChange: ({ mode }) => {
      recorder.log("mode", mode);
      setIsVoiceAgentSpeaking(mode === "speaking");
    },
    onStatusChange: ({ status }) => {
      recorder.log("connection", status);
      if (status === "connected") {
        setVoiceChannelStatus("connected");
        return;
      }
      if (status === "connecting") {
        setVoiceChannelStatus("connecting");
        return;
      }
      if (status === "disconnecting" || status === "disconnected") {
        setVoiceChannelStatus("disconnected");
      }
    },
    onMessage: (payload) => {
      const rawMessage = typeof payload?.message === "string" ? payload.message : "";
      if (!rawMessage.trim()) {
        return;
      }

      const isAssistant = payload?.role === "agent";
      if (isAssistant) {
        const toolEnvelope = extractAssistantToolCalls(rawMessage);
        const assistantText = resolveAssistantDisplayText(rawMessage, toolEnvelope);
        const artifactOnly = isAutomationArtifactMessage(rawMessage) && !assistantText;

        if (artifactOnly) {
          try {
            elevenConversation.sendUserActivity();
          } catch {
            // no-op
          }
        }

        if (assistantText) {
          appendLiveMessage("assistant", assistantText);
          if (END_SESSION_PROMPT_PATTERN.test(assistantText)) {
            awaitingEndSessionApprovalRef.current = true;
          } else if (asksToTransferActions(assistantText)) {
            awaitingEndSessionApprovalRef.current = false;
          } else if (/hopefully you found this of use/i.test(assistantText)) {
            awaitingEndSessionApprovalRef.current = false;
            if (sessionActiveRef.current) {
              endTextSession(resolveCoachEndingMessage(assistantText));
            }
            return;
          }
        }
        if (toolEnvelope.toolCalls.length > 0) {
          void handleAssistantToolCalls(toolEnvelope.toolCalls, assistantText || rawMessage);
        }
        return;
      }

      if (sessionActiveRef.current && requestsActionTransfer(rawMessage)) {
        awaitingEndSessionApprovalRef.current = false;
        appendLiveMessage("user", rawMessage);
        transferVoiceActions(rawMessage);
        return;
      }

      if (awaitingEndSessionApprovalRef.current) {
        if (isVoiceEndApproval(rawMessage) || isEndSessionApprovedMessage(rawMessage)) {
          awaitingEndSessionApprovalRef.current = false;
          appendLiveMessage("user", rawMessage);
          endTextSession(COACH_ENDING_MESSAGE);
          return;
        }
        if (END_SESSION_REJECTION_PATTERN.test(rawMessage)) {
          awaitingEndSessionApprovalRef.current = false;
        }
      }

      const proposed = !awaitingEndSessionApprovalRef.current
        ? acceptedVoicePlan([...chatMessagesRef.current.filter((message) => !isSafetyReplyMessage(message)),
          { role: "user", content: rawMessage }], londonToday(), true) : [];
      if (proposed.length) {
        appendLiveMessage("user", rawMessage);
        moveDiscussedPlanToHub(proposed);
        return;
      }

      if (PLAN_INTENT_PATTERN.test(rawMessage) && !PLAN_NEGATIVE_PATTERN.test(rawMessage)) {
        setExecutionToolsEnabled(true);
      }

      if (pendingPlanAssistantIndexRef.current === chatMessagesRef.current.length - 1 && pendingPlanSignatureRef.current && pendingPlanItemsRef.current.length > 0) {
        const normalizedMessage = rawMessage.trim();
        if (isPlanRejectedMessage(normalizedMessage)) {
          clearPendingActionPlan();
        } else if (isPlanApprovedMessage(normalizedMessage)) {
          appendLiveMessage("user", rawMessage);
          if (
            finalizeActionPlan(
              pendingPlanItemsRef.current,
              pendingPlanSignatureRef.current,
              { autoImported: true }
            )
          ) {
            setErrorMessage("");
          }
          return;
        }
      }

      appendLiveMessage("user", rawMessage);
    }
  });

  useEffect(() => {
    chatMessagesRef.current = chatMessages;
  }, [chatMessages]);

  useEffect(() => {
    sessionActiveRef.current = sessionActive;
  }, [sessionActive]);

  useEffect(() => {
    coachingStartModeRef.current = coachingStartMode;
  }, [coachingStartMode]);

  useEffect(() => {
    voiceChannelStatusRef.current = voiceChannelStatus;
  }, [voiceChannelStatus]);

  useEffect(() => {
    if (!sessionActive || coachingStartMode !== "voice") {
      voiceAutoConnectAttemptedRef.current = false;
      return;
    }

    if (voiceChannelStatus !== "disconnected") {
      return;
    }

    if (voiceBootingRef.current || voiceAutoConnectAttemptedRef.current) {
      return;
    }

    voiceAutoConnectAttemptedRef.current = true;
    void startVoiceSession();
  // startVoiceSession is intentionally excluded to avoid re-running auto-connect on every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionActive, coachingStartMode, voiceChannelStatus, coachGender]);

  useEffect(() => {
    const container = transcriptRef.current;
    if (!container) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      container.scrollTop = container.scrollHeight;
    });

    return () => window.cancelAnimationFrame(frame);
  }, [chatMessages.length, isChatting]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    if (getTrialResetRequested()) {
      clearAllTrialStates();
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    if (!("Notification" in window)) {
      setNotificationPermission("unsupported");
      return;
    }

    setNotificationPermission(window.Notification.permission);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const raw = window.localStorage.getItem(REMINDERS_STORAGE_KEY);
    if (!raw) {
      return;
    }

    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return;
      }

      const normalized = parsed
        .map((item) => {
          if (!item || typeof item !== "object") {
            return null;
          }

          const record = item as Partial<ReminderItem>;
          const action = String(record.action ?? "").trim();
          const dueAt = String(record.dueAt ?? "").trim();
          const toEmail = String(record.toEmail ?? "").trim();
          if (!action || !dueAt || !toEmail) {
            return null;
          }

          return {
            id: String(record.id ?? `${action}-${dueAt}`),
            action,
            dueAt,
            toEmail,
            createdAt: String(record.createdAt ?? new Date().toISOString()),
            completedAt: record.completedAt ? String(record.completedAt) : null,
            browserNotifiedAt: record.browserNotifiedAt ? String(record.browserNotifiedAt) : null
          } as ReminderItem;
        })
        .filter((item): item is ReminderItem => Boolean(item));

      remindersRef.current = normalized;
      setReminders(normalized);
    } catch {
      remindersRef.current = [];
      setReminders([]);
    }
  }, []);

  // Fix #5: keep the in-progress session (chat, Action Hub, coach choice) across a page refresh.
  // sessionStorage is per-tab and cleared when the tab closes, which suits private coaching content.
  const sessionRestoredRef = useRef(false);
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    try {
      const raw = window.sessionStorage.getItem(SESSION_SNAPSHOT_STORAGE_KEY);
      const snapshot = raw ? (JSON.parse(raw) as Partial<SessionSnapshot>) : null;
      if (snapshot && snapshot.version === 1 && snapshot.screen === "session") {
        if (Array.isArray(snapshot.chatMessages) && snapshot.chatMessages.length > 0) {
          const restoredMessages = snapshot.chatMessages.filter(
            (message): message is ChatMessage =>
              Boolean(message) &&
              (message.role === "assistant" || message.role === "user") &&
              typeof message.content === "string"
          );
          setChatMessages(restoredMessages);
          chatMessagesRef.current = restoredMessages;
        }
        setLanguage(coachingLanguage(snapshot.language));
        if (snapshot.coachGender === "male" || snapshot.coachGender === "female") {
          setCoachGender(snapshot.coachGender);
        }
        if (conversationContexts.some((context) => context.id === snapshot.conversationContext)) {
          setConversationContext(snapshot.conversationContext as (typeof conversationContexts)[number]["id"]);
        }
        if (snapshot.coachingStartMode === "text" || snapshot.coachingStartMode === "voice") {
          setCoachingStartMode(snapshot.coachingStartMode);
          coachingStartModeRef.current = snapshot.coachingStartMode;
        }
        setExecutionToolsEnabled(Boolean(snapshot.executionToolsEnabled));
        setActionHubItems(Array.isArray(snapshot.actionHubItems) ? snapshot.actionHubItems.map(String) : []);
        setActionDueDates(snapshot.actionDueDates ?? {});
        setActionCalendarAgreements(snapshot.actionCalendarAgreements ?? {});
        setDeliveryEmail(snapshot.deliveryEmail ?? "");
        setDeliveryName(snapshot.deliveryName ?? "");
        setCalendarAction(snapshot.calendarAction ?? "");
        setCalendarStartLocal(snapshot.calendarStartLocal ?? "");
        if (snapshot.trialStatus) {
          setTrialStatus(snapshot.trialStatus);
        }
        if (snapshot.authenticatedBetaUsername) {
          setAuthenticatedBetaUsername(snapshot.authenticatedBetaUsername);
          setUsername(snapshot.authenticatedBetaUsername);
        }
        if (Array.isArray(snapshot.planDraft) && snapshot.planDraft.length > 0) {
          const restoredPlan = normalisePlanItems(snapshot.planDraft, londonToday(), { restore: true });
          setPlanDraft(restoredPlan.length ? restoredPlan : null);
          setPlanConfirmed(Boolean(snapshot.planConfirmed) && restoredPlan.length > 0);
        }
        if (typeof snapshot.openedSessionId === "string") {
          setOpenedSessionId(snapshot.openedSessionId);
        }
        if (snapshot.openedSummary && Array.isArray(snapshot.openedSummary.bullets)) {
          setOpenedSummary(snapshot.openedSummary);
        }
        if (snapshot.pendingPlanItems?.length && snapshot.pendingPlanSignature) {
          pendingPlanItemsRef.current = snapshot.pendingPlanItems;
          pendingPlanSignatureRef.current = snapshot.pendingPlanSignature;
        }
        appliedPlanSignatureRef.current = snapshot.appliedPlanSignature ?? "";
        const wasActive = Boolean(snapshot.sessionActive);
        // Don't auto-reconnect voice after a reload; the user can press "Connect voice".
        voiceAutoConnectAttemptedRef.current = true;
        sessionActiveRef.current = wasActive;
        setSessionActive(wasActive);
        setScreen("session");
        setStatusMessage(
          wasActive
            ? snapshot.coachingStartMode === "voice"
              ? "Session restored. Press Connect voice to resume speaking, or continue by text."
              : "Session restored. You can carry on where you left off."
            : ""
        );
      }
    } catch {
      window.sessionStorage.removeItem(SESSION_SNAPSHOT_STORAGE_KEY);
    } finally {
      sessionRestoredRef.current = true;
    }
  // Restore once on mount.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !sessionRestoredRef.current) {
      return;
    }
    if (screen !== "session") {
      window.sessionStorage.removeItem(SESSION_SNAPSHOT_STORAGE_KEY);
      return;
    }
    const snapshot: SessionSnapshot = {
      version: 1,
      screen,
      sessionActive,
      coachingStartMode,
      language,
      coachGender,
      conversationContext,
      chatMessages,
      executionToolsEnabled,
      actionHubItems,
      actionDueDates,
      actionCalendarAgreements,
      deliveryEmail,
      deliveryName,
      calendarAction,
      calendarStartLocal,
      trialStatus,
      authenticatedBetaUsername,
      pendingPlanItems: pendingPlanItemsRef.current,
      pendingPlanSignature: pendingPlanSignatureRef.current,
      appliedPlanSignature: appliedPlanSignatureRef.current,
      planDraft,
      planConfirmed,
      openedSessionId,
      openedSummary
    };
    try {
      window.sessionStorage.setItem(SESSION_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // Storage full or unavailable: persistence is best-effort.
    }
  }, [
    screen,
    sessionActive,
    coachingStartMode,
    language,
    coachGender,
    conversationContext,
    chatMessages,
    executionToolsEnabled,
    actionHubItems,
    actionDueDates,
    actionCalendarAgreements,
    deliveryEmail,
    deliveryName,
    calendarAction,
    calendarStartLocal,
    trialStatus,
    authenticatedBetaUsername,
    planDraft,
    planConfirmed,
    openedSessionId,
    openedSummary
  ]);

  // Warn before closing the tab or navigating away mid-session (a refresh restores the session).
  useEffect(() => {
    if (typeof window === "undefined" || !sessionActive || chatMessages.length <= 1) {
      return;
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [sessionActive, chatMessages.length]);

  useEffect(() => {
    if (typeof window === "undefined" || notificationPermission !== "granted") {
      return;
    }

    const notifyDueReminders = () => {
      const now = Date.now();
      const due = reminders.filter((reminder) => {
        if (reminder.completedAt || reminder.browserNotifiedAt) {
          return false;
        }
        return new Date(reminder.dueAt).getTime() <= now;
      });

      if (due.length === 0) {
        return;
      }

      due.forEach((reminder) => {
        try {
          new window.Notification("Agentic Coach reminder", {
            body: reminder.action
          });
        } catch {
          // no-op
        }
      });

      const stamp = new Date().toISOString();
      commitReminders(
        reminders.map((item) =>
          due.some((entry) => entry.id === item.id) ? { ...item, browserNotifiedAt: stamp } : item
        )
      );
    };

    notifyDueReminders();
    const interval = window.setInterval(notifyDueReminders, REMINDER_POLL_MS);
    return () => window.clearInterval(interval);
  }, [notificationPermission, reminders]);

  useEffect(() => {
    const lastMessage = chatMessages[chatMessages.length - 1];
    if (lastMessage?.role !== "assistant" || isSafetyReplyMessage(lastMessage)) {
      return;
    }
    const safeMessages = chatMessages.filter((message) => !isSafetyReplyMessage(message));
    const displayed = displayedDiscussedPlan(safeMessages, londonToday());
    if (displayed.length) {
      const signature = buildActionPlanSignature(displayed.map((item) => item.activity));
      const current = planDraftRef.current;
      const currentSignature = current?.length ? buildActionPlanSignature(current.map((item) => item.activity)) : "";
      // The chat API's structured plan for this turn already has the dates to keep.
      const serverPlanThisTurn = proposalTurn.current === chatMessages.length && currentSignature.length > 0;
      if (!serverPlanThisTurn && signature && signature !== currentSignature && signature !== appliedPlanSignatureRef.current) {
        setPlanDraft(displayed);
        setPlanConfirmed(false);
        setPlanFeedback(null);
        setExecutionToolsEnabled(true);
        setStatusMessage("Action plan discussed. Move it to Action Hub to add dates and send an email.");
        setErrorMessage("");
      }
      return;
    }

    // A structured plan from the server takes precedence over reading plan bullets from the text.
    if (planDraftRef.current?.length) {
      return;
    }

    if (pendingPlanAssistantIndexRef.current === chatMessages.length - 1 && pendingPlanItemsRef.current.length) return;
    clearPendingActionPlan();
    const recentAssistantWindow = lastMessage.content;
    const spoken = spokenProposal(recentAssistantWindow);
    const planItemsFromMessage = normalizeActionItems([
      ...spoken,
      ...extractActionItemsFromText(recentAssistantWindow),
      ...extractActionItemsFromPlanNarrative(recentAssistantWindow),
      ...extractPlanItemsFromToolRaw(recentAssistantWindow).map((item) => item.action)
    ]);
    const hasPlanSignal = hasPlanTransferSignal(recentAssistantWindow, planItemsFromMessage.length);
    if (!planItemsFromMessage.length || (!spoken.length && !hasPlanSignal)) return;

    const signature = buildActionPlanSignature(planItemsFromMessage);

    if (!signature) {
      return;
    }

    if (signature === appliedPlanSignatureRef.current || signature === pendingPlanSignatureRef.current) {
      return;
    }

    pendingPlanSignatureRef.current = signature;
    pendingPlanItemsRef.current = planItemsFromMessage;
    pendingPlanAssistantIndexRef.current = chatMessages.length - 1;
    setPlanDraft(normalisePlanItems(planItemsFromMessage.map((activity) => ({ activity })), londonToday()));
    setPlanConfirmed(false);
    setPlanFeedback(null);
    setExecutionToolsEnabled(true);

    setStatusMessage(
      "Action plan discussed. Move it to Action Hub to add dates and send an email."
    );
    setErrorMessage("");
  // Only a new assistant turn should propose a plan.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatMessages]);

  useEffect(() => {
    const lastMessage = chatMessages[chatMessages.length - 1];
    if (lastMessage?.role !== "user") {
      return;
    }

    const reply = lastMessage.content.trim();
    const previous = chatMessages[chatMessages.length - 2];
    const safeBefore = chatMessages.slice(0, -1).filter((message) => !isSafetyReplyMessage(message));
    const discussed = displayedDiscussedPlan(safeBefore, londonToday());
    const previousContent = previous?.role === "assistant" ? previous.content : "";
    const previousAskedTransfer = asksToTransferActions(previousContent) && !END_SESSION_PROMPT_PATTERN.test(previousContent);
    const previousIsProposal = Boolean(
      previous?.role === "assistant" &&
      !END_SESSION_PROMPT_PATTERN.test(previousContent) &&
      (displayedDiscussedPlan([previous], londonToday()).length > 0 ||
        isVoicePlanConfirmationQuestion(previousContent) ||
        previousAskedTransfer ||
        /does this action plan work for you/i.test(previousContent) ||
        proposalTurn.current === chatMessages.length - 1 ||
        pendingPlanAssistantIndexRef.current === chatMessages.length - 2)
    );
    if (previousIsProposal && reply && isPlanRejectedMessage(reply) && !planConfirmedRef.current) {
      setPlanDraft(null);
      clearPendingActionPlan();
      setStatusMessage("That plan stays out of Action Hub.");
      return;
    }
    // Agreement has to answer the plan or the transfer question. A later "yes" to ending the session does not count.
    const approvesTransfer = previousAskedTransfer ? acceptsActionTransferReply(reply) : isPlanApprovedMessage(reply);
    if ((planDraftRef.current?.length || discussed.length) && previousIsProposal && reply && !isPlanRejectedMessage(reply) && !refusesActionTransfer(reply) && approvesTransfer && !planConfirmedRef.current) {
      moveDiscussedPlanToHub(planDraftRef.current?.length ? undefined : discussed);
      return;
    }

    if (planDraftRef.current?.length) {
      return;
    }

    if (!pendingPlanSignatureRef.current) {
      return;
    }

    if (chatMessages.length - 2 !== pendingPlanAssistantIndexRef.current) {
      return;
    }

    const text = lastMessage.content.trim();
    const pendingCoach = chatMessages[pendingPlanAssistantIndexRef.current]?.content ?? "";
    const pendingApproved = asksToTransferActions(pendingCoach) ? acceptsActionTransferReply(text) : isPlanApprovedMessage(text);
    if (!text || isPlanRejectedMessage(text) || refusesActionTransfer(text) || !pendingApproved) {
      return;
    }

    if (pendingPlanItemsRef.current.length === 0) {
      return;
    }

    finalizeActionPlan(pendingPlanItemsRef.current, pendingPlanSignatureRef.current);
  // finalizeActionPlan is intentionally excluded to avoid duplicate finalize attempts on callback identity changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatMessages]);

  useEffect(() => {
    if (actionHubItems.length === 0) {
      setCalendarAction("");
      setActionDueDates({});
      setActionCalendarAgreements({});
      return;
    }

    setCalendarAction((current) =>
      current && actionHubItems.includes(current) ? current : actionHubItems[0]
    );
    setActionDueDates((previous) => {
      const next: Record<string, string> = {};
      actionHubItems.forEach((item) => {
        next[item] = previous[item] ?? "";
      });
      return next;
    });
    setActionCalendarAgreements((previous) => {
      const next: Record<string, CalendarAgreement> = {};
      actionHubItems.forEach((item) => {
        next[item] = previous[item] ?? "pending";
      });
      return next;
    });
  }, [actionHubItems]);

  const getStoredTrialStatus = (betaUsername?: string | null) => {
    if (typeof window === "undefined") {
      return normalizeTrialStatus();
    }

    const storageKey = getTrialStorageKey(betaUsername);
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      return normalizeTrialStatus();
    }

    try {
      const parsed = JSON.parse(raw) as Partial<TrialStatus>;
      return normalizeTrialStatus(parsed);
    } catch {
      return normalizeTrialStatus();
    }
  };

  const saveTrialStatus = (status: TrialStatus, betaUsername?: string | null) => {
    const normalized = normalizeTrialStatus(status);
    setTrialStatus(normalized);

    if (typeof window !== "undefined") {
      const storageKey = getTrialStorageKey(betaUsername);
      window.localStorage.setItem(storageKey, JSON.stringify(normalized));
    }

    return normalized;
  };

  const readApiError = async (response: Response, fallback: string) => {
    const payload = (await response.json().catch(() => ({}))) as {
      error?: string;
      details?: string;
    };
    const primary = typeof payload?.error === "string" && payload.error.trim() ? payload.error.trim() : fallback;
    const details = typeof payload?.details === "string" && payload.details.trim() ? payload.details.trim() : "";
    return details ? `${primary} ${details}` : primary;
  };

  const stopVoiceSession = async (options?: { preserveBooting?: boolean }) => {
    if (!options?.preserveBooting) {
      voiceBootingRef.current = false;
    }
    try {
      await elevenConversation.endSession();
    } catch {
      // no-op
    }
    setVoiceChannelStatus("disconnected");
    setIsVoiceAgentSpeaking(false);
  };

  const waitForVoiceConnected = async (timeoutMs = 9000) => {
    if (voiceChannelStatusRef.current === "connected") {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const startedAt = Date.now();
      const intervalId = window.setInterval(() => {
        if (voiceChannelStatusRef.current === "connected") {
          window.clearInterval(intervalId);
          resolve();
          return;
        }

        if (Date.now() - startedAt >= timeoutMs) {
          window.clearInterval(intervalId);
          reject(new Error("Timed out waiting for voice channel connection."));
        }
      }, VOICE_CONNECT_POLL_MS);
    });
  };

  const requestMicrophoneAccess = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Microphone permission was denied.";
      const permissionDenied =
        error instanceof DOMException &&
        (error.name === "NotAllowedError" || error.name === "PermissionDeniedError");

      setErrorMessage(
        permissionDenied
          ? "Microphone access is blocked. Allow microphone access for this page and for the browser/Codex in macOS System Settings, then reload and choose Connect voice."
          : message
      );
      setStatusMessage("Voice channel unavailable. Check microphone access, then reconnect.");
      return false;
    }
  };

  const previousActionsForVoice = async () => {
    try {
      const response = await fetch("/api/actions?limit=20", { cache: "no-store" });
      if (!response.ok) return "none";
      const data = (await response.json().catch(() => ({}))) as { actions?: unknown };
      const actions = Array.isArray(data.actions)
        ? data.actions.map((item) => parseTrackedAction(item)).filter((item): item is TrackedAction => Boolean(item))
        : [];
      return formatPreviousActionsVariable(actions, londonToday());
    } catch {
      return "none";
    }
  };

  const startVoiceSession = async () => {
    if (voiceBootingRef.current) {
      return false;
    }

    if (typeof window === "undefined" || typeof navigator === "undefined") {
      setErrorMessage("Voice is only available in the browser.");
      return false;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMessage("Microphone is not available in this browser.");
      return false;
    }

    if (voiceChannelStatus === "connected") {
      return true;
    }

    setErrorMessage("");
    setStatusMessage("Connecting voice channel...");
    setVoiceChannelStatus("connecting");
    voiceBootingRef.current = true;

    const requestedAgentId = resolveElevenLabsAgentId();
    let agentId = "";

    try {
      const microphoneReady = await requestMicrophoneAccess();
      if (!microphoneReady) {
        setVoiceChannelStatus("disconnected");
        setIsVoiceAgentSpeaking(false);
        return false;
      }

      let conversationToken = "";
      let tokenError = "";
      try {
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), VOICE_TOKEN_TIMEOUT_MS);
        let tokenResponse: Response;
        try {
          tokenResponse = await fetch(
            requestedAgentId
              ? `/api/elevenlabs/token?agentId=${encodeURIComponent(requestedAgentId)}`
              : "/api/elevenlabs/token",
            {
            method: "GET",
            cache: "no-store",
            signal: controller.signal
            }
          );
        } finally {
          window.clearTimeout(timeoutId);
        }

        const tokenRaw = await tokenResponse.text();
        const tokenPayload = (tokenRaw ? JSON.parse(tokenRaw) : {}) as {
          token?: string;
          agentId?: string;
          mode?: string;
          error?: string;
          warning?: string;
        };

        if (!tokenResponse.ok) {
          // Server refused (voice not configured, not allow-listed, access expired, rate-limited):
          // show its plain-language message and don't try to reach ElevenLabs directly.
          setVoiceChannelStatus("disconnected");
          setIsVoiceAgentSpeaking(false);
          setErrorMessage(
            typeof tokenPayload?.error === "string" && tokenPayload.error.trim()
              ? tokenPayload.error.trim()
              : "Voice coaching isn't available right now. You can continue by text."
          );
          setStatusMessage("");
          return false;
        }
        agentId = typeof tokenPayload?.agentId === "string" ? tokenPayload.agentId.trim() : "";

        if (tokenResponse.ok) {
          conversationToken =
            typeof tokenPayload?.token === "string" && tokenPayload.token.trim()
              ? tokenPayload.token.trim()
              : "";
          if (!conversationToken && typeof tokenPayload?.warning === "string" && tokenPayload.warning.trim()) {
            tokenError = tokenPayload.warning.trim();
          }
        } else {
          tokenError = await readApiError(tokenResponse, "Unable to create voice token.");
        }
      } catch (tokenFetchError) {
        const tokenErrorMessage =
          tokenFetchError instanceof Error &&
          (tokenFetchError.name === "AbortError" || /aborted|timeout/i.test(tokenFetchError.message))
            ? "Voice token request timed out."
            : "";
        tokenError =
          tokenErrorMessage ||
          (tokenFetchError instanceof Error
            ? tokenFetchError.message
            : "Unable to read voice token response.");
      }

      const attempts: Array<{ label: string; options: Record<string, unknown> }> = [];
      if (conversationToken) {
        attempts.push({
          label: "token + webrtc",
          options: {
            conversationToken,
            connectionType: "webrtc"
          }
        });
      }
      const allowDirectAgent = !testerName && !conversationToken && Boolean(agentId);
      if (allowDirectAgent) {
        attempts.push({
          label: "agent + webrtc",
          options: {
            agentId,
            connectionType: "webrtc"
          }
        });
      }
      if (ENABLE_WEBSOCKET_VOICE_FALLBACK) {
        if (conversationToken) {
          attempts.push({
            label: "token + websocket",
            options: {
              conversationToken,
              connectionType: "websocket"
            }
          });
        }
        if (allowDirectAgent) {
          attempts.push({
            label: "agent + websocket",
            options: {
              agentId,
              connectionType: "websocket"
            }
          });
        }
      }

      if (typeof window !== "undefined") {
        const preferredLabel = window.localStorage.getItem(VOICE_LAST_ATTEMPT_STORAGE_KEY)?.trim();
        if (preferredLabel) {
          const preferredAttemptIndex = attempts.findIndex((attempt) => attempt.label === preferredLabel);
          if (preferredAttemptIndex > 0) {
            const [preferredAttempt] = attempts.splice(preferredAttemptIndex, 1);
            attempts.unshift(preferredAttempt);
          }
        }
      }

      const previousActions = attempts.length ? await previousActionsForVoice() : "none";
      const attemptErrors: string[] = [];
      for (const attempt of attempts) {
        try {
          setStatusMessage(`Connecting voice (${attempt.label})...`);
          await stopVoiceSession({ preserveBooting: true });
          // The pinned SDK's WebSocket Output.create appends one hidden audio
          // element backed by its post-worklet/post-gain MediaStreamDestination.
          // Capture its actual output, including interruption behavior, not PCM packets.
          const beforeOutput = attempt.options.connectionType === "websocket"
            ? new Set(document.body.querySelectorAll("audio"))
            : null;
          await elevenConversation.startSession({
            ...attempt.options,
            ...(french ? { overrides: { agent: { language: "fr" } } } : {}),
            dynamicVariables: { previous_actions: previousActions }
          } as any);
          if (beforeOutput) {
            const output = Array.from(document.body.querySelectorAll("audio")).filter((element) =>
              !beforeOutput.has(element) && element.parentElement === document.body &&
              element.style.display === "none" && element.autoplay &&
              element.getAttribute("src") === "" && element.srcObject instanceof MediaStream
            );
            // Ambiguity is safer than accidentally recording unrelated audio.
            if (output.length === 1) recorder.captureCoach(output[0]);
          }
          await waitForVoiceConnected(VOICE_CONNECT_TIMEOUT_MS);
          if (typeof window !== "undefined") {
            window.localStorage.setItem(VOICE_LAST_ATTEMPT_STORAGE_KEY, attempt.label);
          }
          try {
            elevenConversation.sendContextualUpdate(french ? VOICE_CONTEXT_GUARDRAIL + "\n" + FRENCH_COACH_INSTRUCTION : VOICE_CONTEXT_GUARDRAIL);
          } catch {
            // no-op
          }
          setErrorMessage("");
          setStatusMessage("Voice channel connected. Two-way conversation is live.");
          return true;
        } catch (attemptError) {
          const detail =
            attemptError instanceof Error ? attemptError.message : "Connection attempt failed.";
          attemptErrors.push(`${attempt.label}: ${detail}`);
        }
      }

      const detailMessage = [tokenError, ...attemptErrors].filter(Boolean).join(" | ");
      setVoiceChannelStatus("disconnected");
      setIsVoiceAgentSpeaking(false);
      setErrorMessage(detailMessage || "Unable to connect voice channel.");
      setStatusMessage("Voice channel unavailable. Continue by text or reconnect.");
      return false;
    } catch (primaryError) {
      const detail =
        primaryError instanceof Error ? primaryError.message : "Unable to connect voice channel.";
      setVoiceChannelStatus("disconnected");
      setIsVoiceAgentSpeaking(false);
      setErrorMessage(detail);
      setStatusMessage("Voice channel unavailable. Continue by text or reconnect.");
      return false;
    } finally {
      voiceBootingRef.current = false;
    }
  };

  const applyTrackedAction = (record: TrackedAction) => {
    const next = trackedActionsRef.current.some((item) => item.id === record.id)
      ? trackedActionsRef.current.map((item) => (item.id === record.id ? record : item))
      : [record, ...trackedActionsRef.current];
    setTrackedActions(next);
  };

  const patchActionStatus = async (id: string, status: "open" | "done" | object) => {
    try {
      const response = await fetch(`/api/actions/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(typeof status === "string" ? { status } : status)
      });
      const data = (await response.json().catch(() => ({}))) as { action?: unknown; error?: string };
      const action = parseTrackedAction(data.action);
      if (!response.ok || !action) {
        setActionsError(typeof data.error === "string" && data.error ? data.error : ACTION_STORAGE_ERROR);
        return false;
      }
      setActionsError("");
      applyTrackedAction(action);
      return true;
    } catch {
      setActionsError(ACTION_STORAGE_ERROR);
      return false;
    }
  };

  const loadTrackedActions = async () => {
    try {
      const response = await fetch("/api/actions?limit=100", { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as { actions?: unknown; error?: string };
      if (!response.ok) {
        setTrackedActions([]);
        setActionsError(typeof data.error === "string" && data.error ? data.error : ACTION_STORAGE_ERROR);
        return;
      }
      const actions = Array.isArray(data.actions)
        ? data.actions.map((item) => parseTrackedAction(item)).filter((item): item is TrackedAction => Boolean(item))
        : [];
      setActionsError("");
      setTrackedActions(actions);
    } catch {
      setTrackedActions([]);
      setActionsError(ACTION_STORAGE_ERROR);
    }
  };

  const openingForNewSession = () => {
    if (french) return FRENCH_COACH_GREETING;
    if (coachingStartModeRef.current !== "text") return INITIAL_COACH_MESSAGE;
    return buildActionCheckIn(trackedActionsRef.current, londonToday()) ?? INITIAL_COACH_MESSAGE;
  };

  const startTextSession = () => {
    if (!REQUIRE_BETA_LOGIN) {
      const sharedTestMode = isSharedTestMode();
      const trialUser = "TestUser";

      if (sessionActiveRef.current) {
        setSessionActive(true);
        setStatusMessage("Coaching session active.");
        setErrorMessage("");
        return true;
      }

      if (sharedTestMode) {
        const current = trialStatus ?? getStoredTrialStatus(trialUser);

        if (current.activeSessionId) {
          sessionActiveRef.current = true;
          setSessionActive(true);
          setStatusMessage("Coaching session active.");
          setErrorMessage("");
          return true;
        }

        if (current.sessionsRemaining <= 0) {
          setErrorMessage("Test limit reached: no coaching sessions remaining.");
          return false;
        }

        saveTrialStatus(
          {
            ...current,
            sessionsUsed: current.sessionsUsed + 1,
            sessionsRemaining: current.sessionsRemaining - 1,
            activeSessionId: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
          },
          trialUser
        );
      }

      sessionActiveRef.current = true;
      setSessionActive(true);
      const opening = openingForNewSession();
      setChatMessages([{ role: "assistant", content: opening }]);
      chatMessagesRef.current = [{ role: "assistant", content: opening }];
      setPendingActionUpdates([]);
      setOpenedSessionId(null);
      setOpenedSummary(null);
      setSessionSaveFailed(false);
      sessionEpochRef.current += 1;
      setChatInput("");
      setExecutionToolsEnabled(false);
      setActionHubItems([]);
      setCalendarAction("");
      setActionDueDates({});
      setPlanDraft(null);
      setPlanConfirmed(false);
      setPlanFeedback(null);
      appliedPlanSignatureRef.current = "";
      clearPendingActionPlan();
      if (!sharedTestMode) {
        setTrialStatus(TEST_TRIAL_STATUS);
      }
      setStatusMessage("Coaching session started.");
      setErrorMessage("");
      return true;
    }

    const trialUser = authenticatedBetaUsername ?? resolveAllowedBetaUsername(username);
    const current = trialStatus ?? getStoredTrialStatus(trialUser);

    if (current.activeSessionId) {
      sessionActiveRef.current = true;
      setSessionActive(true);
      setStatusMessage("Coaching session active.");
      setErrorMessage("");
      return true;
    }

    if (current.sessionsRemaining <= 0) {
      setErrorMessage("Trial limit reached: no coaching sessions remaining.");
      return false;
    }

    const next = saveTrialStatus(
      {
        ...current,
        sessionsUsed: current.sessionsUsed + 1,
        sessionsRemaining: current.sessionsRemaining - 1,
        activeSessionId: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      },
      trialUser
    );

    sessionActiveRef.current = Boolean(next.activeSessionId);
    setSessionActive(Boolean(next.activeSessionId));
    const opening = openingForNewSession();
    setChatMessages([{ role: "assistant", content: opening }]);
    chatMessagesRef.current = [{ role: "assistant", content: opening }];
    setPendingActionUpdates([]);
    setOpenedSessionId(null);
    setOpenedSummary(null);
    setSessionSaveFailed(false);
    sessionEpochRef.current += 1;
    setChatInput("");
    setExecutionToolsEnabled(false);
    setActionHubItems([]);
    setCalendarAction("");
    setActionDueDates({});
    setPlanDraft(null);
    setPlanConfirmed(false);
    setPlanFeedback(null);
    appliedPlanSignatureRef.current = "";
    clearPendingActionPlan();
    setStatusMessage("Coaching session started.");
    setErrorMessage("");
    return true;
  };

  const startRequestPending = useRef(false);
  const testerAttempt = useRef<string | null>(null);
  const startSelectedSession = async () => {
    if (startRequestPending.current || sessionActiveRef.current) return;
    startRequestPending.current = true;
    try {
      testerAttempt.current ??= crypto.randomUUID();
      const response = await fetch("/api/access/coaching-session", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attempt: testerAttempt.current }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        setErrorMessage(result.error || "Coaching could not start. Please try again.");
        return;
      }
      if (coachingStartModeRef.current === "text") await loadTrackedActions();
      if (!startTextSession()) return;
      if (coachingStartMode === "voice") { await startVoiceSession(); return; }
      await stopVoiceSession();
    } catch {
      setErrorMessage("Coaching could not start. Please try again.");
    } finally {
      startRequestPending.current = false;
    }
  };

  const releaseActiveSession = () => {
    recorder.stop();
    if (sessionActiveRef.current && testerName) {
      void fetch("/api/access/coaching-session", { method: "DELETE", keepalive: true }).catch(() => {});
    }
    testerAttempt.current = null;
    if (!REQUIRE_BETA_LOGIN) {
      if (isSharedTestMode()) {
        const trialUser = "TestUser";
        const current = trialStatus ?? getStoredTrialStatus(trialUser);
        saveTrialStatus({ ...current, activeSessionId: null }, trialUser);
      }
    } else {
      const trialUser = authenticatedBetaUsername ?? resolveAllowedBetaUsername(username);
      const current = trialStatus ?? getStoredTrialStatus(trialUser);
      saveTrialStatus({ ...current, activeSessionId: null }, trialUser);
    }

    sessionActiveRef.current = false;
    setSessionActive(false);
    if (coachingStartModeRef.current === "voice" || voiceChannelStatusRef.current !== "disconnected") {
      void stopVoiceSession();
    }
  };

  const loadSessionHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const response = await fetch("/api/sessions?limit=20", { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as {
        sessions?: SessionListItem[];
        error?: string;
        warning?: string;
      };
      if (!response.ok || typeof data.warning === "string") {
        setSessionHistory([]);
        setHistoryError(data.error || data.warning || SESSION_STORAGE_ERROR);
        return;
      }
      const sessions = Array.isArray(data.sessions) ? data.sessions : [];
      setHistoryError("");
      setSessionHistory(
        sessions.filter((session) => session && typeof session.id === "string" && !session.id.startsWith("fallback-"))
      );
    } catch {
      setSessionHistory([]);
      setHistoryError(SESSION_STORAGE_ERROR);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const persistEndedSession = async () => {
    const transfer = actionTransferRef.current?.epoch === sessionEpochRef.current ? actionTransferRef.current : null;
    if (transfer?.pending) await transfer.pending;
    if (transfer && sessionEpochRef.current !== transfer.epoch) return null;
    const messages = chatMessagesRef.current.map((message) => ({ ...message }));
    const epoch = sessionEpochRef.current;
    const plan = planDraftRef.current;
    const hub = normalizeActionItems([...actionHubItemsRef.current, ...statedCommitments(messages)]);
    const dates = { ...actionDueDatesRef.current };
    for (const title of hub) {
      const date = resolveDueDate(title, londonToday());
      if (date && !(title in dates)) dates[title] = date;
    }
    const prepared = prepareSessionSave({
      messages,
      context: conversationContextRef.current,
      style: coachingStartModeRef.current,
      coachGender: coachGenderRef.current,
      plan: plan ?? undefined,
      planConfirmed: Boolean(plan?.length && planConfirmedRef.current),
      actionHubItems: hub,
      actionDueDates: dates
    });
    const preparedError = errorPayload(prepared);
    if (preparedError) {
      // Nothing to save, or the body is invalid: do not take the in-flight slot.
      if (preparedError.error !== SESSION_NOTHING_TO_SAVE && sessionEpochRef.current === epoch) {
        setSessionSaveFailed(false);
        setErrorMessage(preparedError.error);
        setStatusMessage("");
        return Promise.resolve(false);
      }
      return Promise.resolve(null);
    }
    const payload = successOf(prepared).payload;

    return saveCoordinatorRef.current!.submit(epoch, payload, async (body) => {
      const stillHere = () => sessionEpochRef.current === epoch;
      try {
        const response = await fetch("/api/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(transfer ? { ...body, clientSessionId: transfer.id } : body)
        });
        const data = (await response.json().catch(() => ({}))) as {
          id?: string;
          error?: string;
          summary?: SessionSummary;
          plan?: PlanItem[];
          planConfirmed?: boolean;
          actions?: unknown[];
        };
        const id = typeof data.id === "string" ? data.id : "";
        if (!response.ok || !id || id.startsWith("fallback-")) {
          if (stillHere()) {
            setSessionSaveFailed(true);
            setStatusMessage("");
            setErrorMessage(
              data.error
                ? `This session was not saved. ${data.error}`
                : "This session was not saved. Session storage is temporarily unavailable."
            );
          }
          return false;
        }

        void loadSessionHistory();
        void loadTrackedActions();
        if (!stillHere()) return true;
        setSessionSaveFailed(false);
        setErrorMessage("");
        setOpenedSessionId(id);
        setOpenedSummary(data.summary ?? body.summary);
        if (Array.isArray(data.plan) && data.plan.length) {
          const restored = normalisePlanItems(data.plan, londonToday(), { restore: true });
          if (restored.length) {
            setPlanDraft(restored);
            setPlanConfirmed(Boolean(data.planConfirmed));
            setExecutionToolsEnabled(true);
          }
        }
        const savedActions = Array.isArray(data.actions)
          ? data.actions.map(parseTrackedAction).filter((action) => action?.sessionId === id)
          : [];
        if (savedActions.length) {
          setActionsNotice("Saved to Action Hub: " + savedActions.map((action) =>
            action?.dueAt ? action.title + " (due " + formatDueDate(action.dueAt) + ")" : action?.title
          ).join("; ") + ".");
          setStatusMessage("Session and " + savedActions.length + (savedActions.length === 1 ? " action saved." : " actions saved."));
        } else {
          if (body.planConfirmed && body.plan?.length) {
            setActionsNotice("Session saved, but Action Hub did not confirm the agreed actions.");
          }
          setStatusMessage("Session saved. You can reopen it from Session history.");
        }
        return true;
      } catch {
        if (stillHere()) {
          setSessionSaveFailed(true);
          setStatusMessage("");
          setErrorMessage("This session was not saved. Session storage is temporarily unavailable.");
        }
        return false;
      }
    });
  };

  const openSavedSession = async (id: string) => {
    if (sessionActiveRef.current) {
      const leave = window.confirm("End this session and open the saved one? The current session will be saved first.");
      if (!leave) return;
      const saved = await persistEndedSession();
      if (saved === false) return;
      releaseActiveSession();
    }

    setHistoryError("");
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(id)}`, { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as {
        id?: string;
        error?: string;
        messages?: unknown;
        summary?: SessionSummary;
        plan?: unknown;
        planConfirmed?: boolean;
        actionHubItems?: unknown;
        actionDueDates?: unknown;
        context?: string;
        style?: string;
        coachGender?: string;
        createdAt?: string;
      };
      if (!response.ok || typeof data.id !== "string" || data.id.startsWith("fallback-")) {
        setHistoryError(data.error || SESSION_STORAGE_ERROR);
        return;
      }
      const messages = Array.isArray(data.messages) ? data.messages.filter(isStoredChatMessage) : [];
      if (!messages.length) {
        setHistoryError("That saved session has no transcript.");
        return;
      }
      sessionEpochRef.current += 1;

      setChatMessages(messages);
      chatMessagesRef.current = messages;
      setChatInput("");
      clearPendingActionPlan();
      appliedPlanSignatureRef.current = "";
      const restoredPlan = normalisePlanItems(data.plan, londonToday(), { restore: true });
      if (restoredPlan.length) {
        setPlanDraft(restoredPlan);
        setPlanConfirmed(Boolean(data.planConfirmed));
        setExecutionToolsEnabled(true);
        setActionHubItems(data.planConfirmed ? restoredPlan.map((item) => item.activity) : []);
        setActionDueDates(
          Object.fromEntries(restoredPlan.filter((item) => item.dueDate).map((item) => [item.activity, item.dueDate as string]))
        );
      } else if (Array.isArray(data.actionHubItems)) {
        const hub = data.actionHubItems.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
        setPlanDraft(null);
        setPlanConfirmed(false);
        setExecutionToolsEnabled(hub.length > 0);
        setActionHubItems(hub);
        const dates =
          data.actionDueDates && typeof data.actionDueDates === "object"
            ? Object.fromEntries(
                Object.entries(data.actionDueDates as Record<string, unknown>).filter(
                  (entry): entry is [string, string] => typeof entry[1] === "string"
                )
              )
            : {};
        setActionDueDates(dates);
      } else {
        setPlanDraft(null);
        setPlanConfirmed(false);
        setExecutionToolsEnabled(false);
        setActionHubItems([]);
        setActionDueDates({});
      }
      if (conversationContexts.some((context) => context.id === data.context)) {
        setConversationContext(data.context as (typeof conversationContexts)[number]["id"]);
      }
      if (data.style === "text" || data.style === "voice") {
        setCoachingStartMode(data.style);
        coachingStartModeRef.current = data.style;
      }
      if (data.coachGender === "male" || data.coachGender === "female") {
        setCoachGender(data.coachGender);
      }
      voiceAutoConnectAttemptedRef.current = true;
      setOpenedSessionId(data.id);
      setOpenedSummary(data.summary ?? null);
      setSessionSaveFailed(false);
      setErrorMessage("");
      const when = formatSessionWhen(data.createdAt);
      setStatusMessage(when ? `Opened saved session from ${when}.` : "Opened saved session.");
    } catch {
      setHistoryError(SESSION_STORAGE_ERROR);
    }
  };

  const endTextSession = (reason?: string) => {
    const wasActive = sessionActiveRef.current;
    releaseActiveSession();
    const hasUserMessage = chatMessagesRef.current.some((message) => message.role === "user");
    if (!wasActive || !hasUserMessage) {
      setSessionSaveFailed(false);
      setStatusMessage(reason ?? "Coaching session ended.");
      setErrorMessage("");
      return;
    }
    setStatusMessage("Saving your session…");
    setErrorMessage("");
    void persistEndedSession();
  };

  useEffect(() => {
    if (screen !== "session") return;
    void loadSessionHistory();
    void loadTrackedActions();
  }, [screen, loadSessionHistory]);

  useEffect(() => {
    const pending = reminderCompletionsToApply(reminders, trackedActions).filter(
      (item) => !migratedActionIdsRef.current.has(item.actionId)
    );
    if (!pending.length) return;
    pending.forEach((item) => migratedActionIdsRef.current.add(item.actionId));
    void (async () => {
      let failed = false;
      for (const item of pending) {
        const saved = await patchActionStatus(item.actionId, "done");
        if (!saved) failed = true;
      }
      if (failed) {
        setActionsNotice("A reminder marked done on this device was not saved. It is still marked done here only.");
      }
    })();
  }, [reminders, trackedActions]);

  const startApp = async () => {
    setAuthError("");
    setErrorMessage("");

    if (!REQUIRE_BETA_LOGIN) {
      setAuthenticatedBetaUsername("TestUser");
      if (isSharedTestMode()) {
        const trial = getStoredTrialStatus("TestUser");
        saveTrialStatus(trial, "TestUser");
      } else {
        setTrialStatus(TEST_TRIAL_STATUS);
      }
      setScreen("session");
      sessionActiveRef.current = false;
      setSessionActive(false);
      setStatusMessage(
        isSharedTestMode()
          ? "Shared test mode active. 2 coaching attempts per browser."
          : ""
      );
      return;
    }

    // Fix #4: access is checked on the server (access-code cookie). The beta username only selects
    // which trial record to use; no password lives in client code any more.
    const resolvedUsername = resolveAllowedBetaUsername(username);

    if (!resolvedUsername) {
      setAuthError("Enter your beta username, for example Beta1.");
      return;
    }

    setIsAuthenticatingTrial(true);
    try {
      setUsername(resolvedUsername);
      setAuthenticatedBetaUsername(resolvedUsername);
      const trial = getStoredTrialStatus(resolvedUsername);
      saveTrialStatus(trial, resolvedUsername);
      setScreen("session");

      if (trial.activeSessionId) {
        sessionActiveRef.current = true;
        setSessionActive(true);
        setStatusMessage("Coaching session active.");
      } else {
        sessionActiveRef.current = false;
        setSessionActive(false);
        setStatusMessage(
          trial.sessionsRemaining > 0
            ? `Trial active. ${trial.sessionsRemaining} coaching session(s) remaining. Choose coaching mode on the coaching screen, then press Start Coaching.`
            : "Trial limit reached: no coaching sessions remaining."
        );
      }
    } finally {
      setIsAuthenticatingTrial(false);
    }
  };

  // Fix #2: the server must unlock this browser (signed httpOnly cookie) before the coaching screen opens.
  const [accessConfigured, setAccessConfigured] = useState(true);
  const [ownerAccess, setOwnerAccess] = useState(false);
  const [testerName, setTesterName] = useState("");
  useEffect(() => {
    let active = true;
    void fetch("/api/access", { cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => { if (active) { setOwnerAccess(data?.owner === true); setTesterName(typeof data?.testerName === "string" ? data.testerName : ""); } })
      .catch(() => { if (active) setOwnerAccess(false); });
    return () => { active = false; };
  }, [screen]);
  const openWelcome = async () => {
    let namedTester: string | undefined;
    try {
      const response = await fetch("/api/access", { cache: "no-store" });
      const data = (await response.json()) as { configured?: boolean; authorized?: boolean; owner?: boolean; testerName?: string };
      namedTester = data?.testerName || undefined;
      setOwnerAccess(data?.owner === true);
      if (!data?.authorized) {
        setAccessConfigured(data?.configured !== false);
        setScreen("access");
        setStatusMessage("");
        setErrorMessage("");
        return;
      }
    } catch {
      setAccessConfigured(true);
      setScreen("access");
      return;
    }
    openWelcomeUnlocked(namedTester);
  };

  const openWelcomeUnlocked = (namedTester?: string) => {
    setTesterName(namedTester || "");
    if (coachingStartModeRef.current === "voice" || voiceChannelStatus !== "disconnected") {
      void stopVoiceSession();
    }

    if (!REQUIRE_BETA_LOGIN) {
      setAuthenticatedBetaUsername("TestUser");
      if (isSharedTestMode()) {
        const trial = getStoredTrialStatus("TestUser");
        saveTrialStatus(trial, "TestUser");
      } else {
        setTrialStatus(TEST_TRIAL_STATUS);
      }
      setScreen("session");
      sessionActiveRef.current = false;
      setSessionActive(false);
      setStatusMessage(
        isSharedTestMode()
          ? "Shared test mode active. 2 coaching attempts per browser."
          : ""
      );
      setErrorMessage("");
      setAuthError("");
      return;
    }

    setScreen("welcome");
    setStatusMessage("");
    setErrorMessage("");
    setAuthError("");
  };

  const openCover = () => {
    recorder.stop();
    if (coachingStartModeRef.current === "voice" || voiceChannelStatus !== "disconnected") {
      void stopVoiceSession();
    }
    setScreen("cover");
    setStatusMessage("");
    setErrorMessage("");
    setAuthError("");
  };

  const getResolvedRecipientName = () =>
    deliveryName.trim() || testerName || authenticatedBetaUsername || resolveAllowedBetaUsername(username) || "Coachee";

  const upsertReminder = (actionText: string, dueAtIso: string, toEmail: string) => {
    const existing = remindersRef.current.find((item) => item.action === actionText);
    if (existing) {
      commitReminders(
        remindersRef.current.map((item) =>
          item.id === existing.id
            ? {
                ...item,
                dueAt: dueAtIso,
                toEmail,
                completedAt: null
              }
            : item
        )
      );
      return;
    }

    commitReminders([
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        action: actionText,
        dueAt: dueAtIso,
        toEmail,
        createdAt: new Date().toISOString(),
        completedAt: null,
        browserNotifiedAt: null
      },
      ...remindersRef.current
    ]);
  };

  const requestBrowserNotificationPermission = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setNotificationPermission("unsupported");
      setErrorMessage("Browser notifications are not supported on this device/browser.");
      return;
    }

    try {
      const permission = await window.Notification.requestPermission();
      setNotificationPermission(permission);
      if (permission === "granted") {
        setStatusMessage("Browser notifications enabled.");
      } else {
        setErrorMessage("Browser notifications were not enabled.");
      }
    } catch {
      setErrorMessage("Unable to request browser notification permission.");
    }
  };

  const markReminderComplete = (id: string) => {
    const reminder = reminders.find((item) => item.id === id);
    const completedAt = reminder?.completedAt ?? new Date().toISOString();
    commitReminders(
      reminders.map((item) =>
        item.id === id
          ? {
              ...item,
              completedAt
            }
          : item
      )
    );
    if (!reminder) return;
    const match = trackedActionsRef.current.find(
      (action) => action.status === "open" && reminderMatchesAction(reminder, action)
    );
    if (!match || migratedActionIdsRef.current.has(match.id)) return;
    migratedActionIdsRef.current.add(match.id);
    void patchActionStatus(match.id, "done").then((ok) => {
      if (!ok) {
        setActionsNotice("Marked done on this device only. It was not saved.");
      }
    });
  };

  const removeReminder = (id: string) => {
    commitReminders(reminders.filter((item) => item.id !== id));
  };

  const confirmPendingAction = async (id: string) => {
    const saved = await patchActionStatus(id, "done");
    if (!saved) {
      setActionsNotice("That update was not saved. You can try again.");
      return;
    }
    setActionsNotice("");
    setPendingActionUpdates((previous) => previous.filter((item) => item.id !== id));
  };

  const dismissPendingAction = (id: string) => {
    setPendingActionUpdates((previous) => previous.filter((item) => item.id !== id));
  };

  const resolveActionStartDate = (actionText: string, fallbackIndex = 0) => {
    const planned = planDraftRef.current?.find(item => item.activity === actionText);
    if (planned?.dueDate) return londonStart(planned.dueDate, planned.time || "09:00");
    const actionSpecificDate = actionDueDates[actionText]?.trim() ?? "";
    if (actionSpecificDate) {
      const explicit = parseActionDueDateInput(actionSpecificDate);
      if (explicit) {
        return explicit;
      }
    }

    const baseStart = calendarStartLocal
      ? new Date(calendarStartLocal)
      : new Date(Date.now() + 24 * 60 * 60 * 1000);

    if (Number.isNaN(baseStart.getTime())) {
      return null;
    }

    return new Date(baseStart.getTime() + fallbackIndex * 24 * 60 * 60 * 1000);
  };

  const hasCalendarAgreement = (actionText: string) =>
    (actionCalendarAgreements[actionText] ?? "pending") === "agreed";

  // Fix #7: delivery feedback is shown inline next to the Action Hub button that triggered it,
  // in plain language. Technical details stay in the server logs.
  const setHubFeedback = (target: HubFeedbackTarget, tone: "error" | "success", text: string) => {
    setHubFeedbackState(text ? { target, tone, text } : null);
  };

  const friendlyDeliveryError = async (response: Response, kind: "email" | "invite") => {
    const data = (await response.json().catch(() => ({}))) as { code?: string; error?: string };
    const serverError = typeof data?.error === "string" ? data.error : "";
    if (data?.code === "not_configured" || response.status === 503) {
      return kind === "email"
        ? "Email delivery isn't switched on yet, so nothing was sent. Your action plan is still saved here."
        : "Calendar invites aren't switched on yet, so nothing was sent. Your actions are still saved here.";
    }
    if (data?.code === "recipient_not_allowed") {
      return serverError || "That address isn't approved for delivery.";
    }
    if (data?.code === "recipient_rate_limited" || data?.code === "rate_limited" || response.status === 429) {
      return serverError || "Too many messages in a short time. Please wait and try again.";
    }
    if (response.status === 400) {
      return serverError || "Please check the email address and details, then try again.";
    }
    if (response.status === 401 || response.status === 403) {
      return "Your access has expired. Please refresh the page and enter your access code again.";
    }
    return kind === "email"
      ? "We couldn't send the email just now. Please try again in a moment."
      : "We couldn't send the calendar invite just now. Please try again in a moment.";
  };

  const postCalendarInvite = async (toEmail: string, actionText: string, start: Date) => {
    if (Number.isNaN(start.getTime())) {
      return { ok: false as const, error: "Choose a valid date and time for the invite." };
    }
    if (start.getTime() < Date.now()) {
      return { ok: false as const, error: "The start time is in the past. Choose a future date and time." };
    }
    const end = new Date(start.getTime() + 30 * 60 * 1000);
    try {
      const response = await fetch("/api/calendar-invite", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          toEmail,
          coacheeName: getResolvedRecipientName(),
          actionText,
          startAt: start.toISOString(),
          endAt: end.toISOString()
        })
      });

      if (response.ok) {
        return { ok: true as const };
      }

      return { ok: false as const, error: await friendlyDeliveryError(response, "invite") };
    } catch {
      return {
        ok: false as const,
        error: "We couldn't reach the server. Check your connection and try again."
      };
    }
  };

  const sendActionPlanEmail = async () => {
    const toEmail = deliveryEmail.trim();
    if (!EMAIL_PATTERN.test(toEmail)) {
      setHubFeedback("email", "error", "Enter a valid recipient email above, then try again.");
      return;
    }

    if (actionHubItems.length === 0) {
      setHubFeedback("email", "error", "There are no actions to email yet.");
      return;
    }

    setHubFeedback("email", "error", "");
    setIsSendingPlanEmail(true);

    try {
      const response = await fetch("/api/action-plan-email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          toEmail,
          coacheeName: getResolvedRecipientName(),
          summary: lastAssistantMessage,
          actions: actionHubItems
        })
      });

      if (!response.ok) {
        setHubFeedback("email", "error", await friendlyDeliveryError(response, "email"));
        return;
      }

      setHubFeedback("email", "success", `Action plan emailed to ${toEmail}.`);
    } catch {
      setHubFeedback("email", "error", "We couldn't reach the server. Check your connection and try again.");
    } finally {
      setIsSendingPlanEmail(false);
    }
  };

  const sendCalendarInvite = async (actionOverride?: string, fallbackIndex = 0) => {
    const target: HubFeedbackTarget = actionOverride ? `item:${fallbackIndex}` : "calendar";
    const actionText = actionOverride?.trim() || calendarAction.trim() || actionHubItems[0] || "";
    if (!actionText) {
      setHubFeedback(target, "error", "Choose an action for the calendar invite.");
      return;
    }

    if (!hasCalendarAgreement(actionText)) {
      setHubFeedback(target, "error", "Set “Calendar agreement” to “Agreed for calendar” before sending this invite.");
      return;
    }

    const toEmail = deliveryEmail.trim();
    if (!EMAIL_PATTERN.test(toEmail)) {
      setHubFeedback(target, "error", "Enter a valid recipient email at the top of the Action Hub.");
      return;
    }

    const start = resolveActionStartDate(actionText, fallbackIndex);
    if (!start) {
      setHubFeedback(target, "error", "Choose a valid date and time for the invite.");
      return;
    }

    setHubFeedback(target, "error", "");
    setIsSendingCalendarInvite(true);

    try {
      const result = await postCalendarInvite(toEmail, actionText, start);
      if (!result.ok) {
        setHubFeedback(target, "error", result.error);
        return;
      }

      upsertReminder(actionText, start.toISOString(), toEmail);
      setHubFeedback(target, "success", `Calendar invite sent to ${toEmail}.`);
    } finally {
      setIsSendingCalendarInvite(false);
    }
  };

  const sendAllCalendarInvites = async () => {
    if (actionHubItems.length === 0) {
      setHubFeedback("all", "error", "There are no actions to send yet.");
      return;
    }
    const toEmail = deliveryEmail.trim();
    if (!EMAIL_PATTERN.test(toEmail)) {
      setHubFeedback("all", "error", "Enter a valid recipient email at the top of the Action Hub.");
      return;
    }

    setHubFeedback("all", "error", "");
    setIsSendingAllCalendarInvites(true);

    let sent = 0;
    let failed = 0;
    let firstError = "";
    let skippedByAgreement = 0;

    for (let index = 0; index < actionHubItems.length; index += 1) {
      const actionText = actionHubItems[index];
      if (!hasCalendarAgreement(actionText)) {
        skippedByAgreement += 1;
        continue;
      }

      const start = resolveActionStartDate(actionText, index);
      if (!start) {
        failed += 1;
        firstError = firstError || "One action has an invalid date.";
        continue;
      }

      const result = await postCalendarInvite(toEmail, actionText, start);
      if (!result.ok) {
        failed += 1;
        firstError = firstError || result.error;
        continue;
      }

      upsertReminder(actionText, start.toISOString(), toEmail);
      sent += 1;
    }

    const parts: string[] = [];
    if (sent > 0) {
      parts.push(`Sent ${sent} calendar invite${sent === 1 ? "" : "s"}.`);
    }
    if (failed > 0) {
      parts.push(firstError);
    }
    if (skippedByAgreement > 0) {
      parts.push(
        `${skippedByAgreement} action${skippedByAgreement === 1 ? " isn't" : "s aren't"} marked “Agreed for calendar”, so ${skippedByAgreement === 1 ? "it was" : "they were"} skipped.`
      );
    }
    setHubFeedback("all", failed > 0 || sent === 0 ? "error" : "success", parts.join(" "));

    setIsSendingAllCalendarInvites(false);
  };

  const sendPlanEmailAndAllCalendarInvites = async () => {
    const toEmail = deliveryEmail.trim();
    if (!EMAIL_PATTERN.test(toEmail)) {
      setHubFeedback("combined", "error", "Enter a valid recipient email above, then try again.");
      return;
    }

    if (actionHubItems.length === 0) {
      setHubFeedback("combined", "error", "There are no actions to send yet.");
      return;
    }

    setHubFeedback("combined", "error", "");
    setIsSendingCombinedDelivery(true);

    let emailError = "";
    let sentInvites = 0;
    let failedInvites = 0;
    let firstInviteError = "";
    let skippedByAgreement = 0;

    try {
      try {
        const emailResponse = await fetch("/api/action-plan-email", {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            toEmail,
            coacheeName: getResolvedRecipientName(),
            summary: lastAssistantMessage,
            actions: actionHubItems
          })
        });
        if (!emailResponse.ok) {
          emailError = await friendlyDeliveryError(emailResponse, "email");
        }
      } catch {
        emailError = "We couldn't reach the server to send the email.";
      }

      for (let index = 0; index < actionHubItems.length; index += 1) {
        const actionText = actionHubItems[index];
        if (!hasCalendarAgreement(actionText)) {
          skippedByAgreement += 1;
          continue;
        }

        const start = resolveActionStartDate(actionText, index);
        if (!start) {
          failedInvites += 1;
          firstInviteError = firstInviteError || "One action has an invalid date.";
          continue;
        }

        const result = await postCalendarInvite(toEmail, actionText, start);
        if (!result.ok) {
          failedInvites += 1;
          firstInviteError = firstInviteError || result.error;
          continue;
        }

        upsertReminder(actionText, start.toISOString(), toEmail);
        sentInvites += 1;
      }

      const parts: string[] = [];
      const bothUnavailable =
        /switched on yet/.test(emailError) && /switched on yet/.test(firstInviteError) && sentInvites === 0;
      if (bothUnavailable) {
        parts.push("Email and calendar delivery aren't switched on yet, so nothing was sent. Your action plan is still saved here.");
      } else {
        parts.push(emailError || `Action plan emailed to ${toEmail}.`);
        if (sentInvites > 0) {
          parts.push(`Sent ${sentInvites} calendar invite${sentInvites === 1 ? "" : "s"}.`);
        }
        if (failedInvites > 0) {
          parts.push(firstInviteError);
        }
      }
      if (skippedByAgreement > 0) {
        parts.push(
          `${skippedByAgreement} action${skippedByAgreement === 1 ? " isn't" : "s aren't"} marked “Agreed for calendar”, so no invite${skippedByAgreement === 1 ? " was" : "s were"} sent for ${skippedByAgreement === 1 ? "it" : "them"}.`
        );
      }
      setHubFeedback("combined", emailError || failedInvites > 0 ? "error" : "success", parts.join(" "));
    } finally {
      setIsSendingCombinedDelivery(false);
    }
  };

  const handleAssistantToolCalls = async (toolCalls: AssistantToolCall[], assistantContextText: string) => {
    if (!toolCalls.length) {
      return;
    }

    const dedupedCalls = Array.from(
      new Map(toolCalls.map((toolCall) => [`${normalizeToolCallName(toolCall.name)}:${toolCall.raw}`, toolCall])).values()
    );


    let shouldEndSession = false;

    for (const toolCall of dedupedCalls) {
      const name = normalizeToolCallName(toolCall.name);

      if (name === "save_action_plan") {
        const planItems = [
          ...extractPlanItemsFromToolPayload(toolCall.payload),
          ...extractPlanItemsFromToolRaw(toolCall.raw)
        ];
        setExecutionToolsEnabled(true);

        if (planItems.length > 0) {
          const actionOnlyItems = normalizeActionItems(
            planItems.map((item) => item.action.trim()).filter(Boolean)
          );
          const signature = buildActionPlanSignature(actionOnlyItems);
          if (!signature || signature === appliedPlanSignatureRef.current) {
            continue;
          }

          pendingPlanSignatureRef.current = signature;
          pendingPlanItemsRef.current = actionOnlyItems;
          pendingPlanAssistantIndexRef.current = Math.max(0, chatMessagesRef.current.length - 1);

        }
      } else if (name === "end_session") {
        shouldEndSession = true;
      }
    }

    if (dedupedCalls.some((toolCall) => normalizeToolCallName(toolCall.name) === "save_action_plan")) {
      setStatusMessage(
        "Action plan ready. Awaiting coachee confirmation (yes/okay/fine) to transfer to Action Hub."
      );
    }

    if (shouldEndSession && sessionActive) {
      endTextSession(resolveCoachEndingMessage(assistantContextText));
    }
  };

  const resolveCoachEndingMessage = (assistantText: string) => {
    const trimmed = assistantText.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
    return COACH_ENDING_MESSAGE;
  };

  const sendChatMessage = async (inputText: string) => {
    setErrorMessage("");

    const trimmedInput = inputText.trim();
    if (!trimmedInput) {
      setErrorMessage("Add a message to send.");
      return;
    }

    if (!sessionActive) {
      setErrorMessage("Start Coaching to send messages.");
      return;
    }

    if (PLAN_INTENT_PATTERN.test(trimmedInput) && !PLAN_NEGATIVE_PATTERN.test(trimmedInput)) {
      setExecutionToolsEnabled(true);
    }

    setIsChatting(true);

    const nextMessages: ChatMessage[] = [...chatMessagesRef.current, { role: "user", content: trimmedInput }];
    recorder.log("user", trimmedInput);
    setChatMessages(nextMessages);
    chatMessagesRef.current = nextMessages;
    setChatInput("");
    const claimedNow = actionsClaimedDone(trimmedInput, trackedActionsRef.current);
    if (claimedNow.length) {
      setPendingActionUpdates((previous) => {
        const ids = new Set(previous.map((item) => item.id));
        return [...previous, ...claimedNow.filter((item) => !ids.has(item.id))];
      });
    }

    try {
      const isLiveVoiceTurn = coachingStartMode === "voice" && voiceChannelStatus === "connected";
      if (isLiveVoiceTurn) {
        elevenConversation.sendUserMessage(trimmedInput);
        try {
          elevenConversation.sendUserActivity();
        } catch {
          // no-op
        }
        setStatusMessage("Sent to voice coach.");
        return;
      }

      if (coachingStartMode === "voice" && voiceChannelStatus !== "connected") {
        setStatusMessage("Voice channel is not connected. Sending this turn as text.");
      }

      const response = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          // Send only role + content (the UI-only safety flag is not part of the chat API contract).
          messages: nextMessages.map(({ role, content }) => ({ role, content })),
          context: conversationContext,
          coachGender,
          language,
          style: "balanced"
        })
      });

      const data = (await response.json()) as {
        text?: string;
        endSession?: boolean;
        error?: string;
        toolCalls?: unknown;
        boundary?: unknown;
        plan?: { items?: unknown; today?: string };
        actionUpdates?: Array<{ id?: string; title?: string; status?: string }>;
      };

      if (!response.ok) {
        throw new Error(data?.error ?? "Unable to send message.");
      }

      const assistantRaw = String(data?.text ?? "");
      const toolEnvelope = extractAssistantToolCalls(assistantRaw);
      const assistantText = resolveAssistantDisplayText(assistantRaw, toolEnvelope);
      const responseToolCalls = extractAssistantToolCallsFromApi(data?.toolCalls);
      const mergedToolCalls = [...responseToolCalls, ...toolEnvelope.toolCalls];

      if (Array.isArray(data?.actionUpdates)) {
        const fromApi = data.actionUpdates.filter(
          (item): item is { id: string; title: string; status: string } =>
            Boolean(item) && item.status === "done" && typeof item.id === "string" && typeof item.title === "string"
        );
        if (fromApi.length) {
          setPendingActionUpdates((previous) => {
            const ids = new Set(previous.map((item) => item.id));
            return [...previous, ...fromApi.filter((item) => !ids.has(item.id)).map(({ id, title }) => ({ id, title }))];
          });
        }
      }

      if (assistantText) {
        const safety = isSafetyKind(data?.boundary) ? data.boundary : undefined;
        const assistantMessage: ChatMessage = safety
          ? { role: "assistant", content: assistantText, safety }
          : { role: "assistant", content: assistantText };
        const updatedMessages = [...nextMessages, assistantMessage];
        // Structured plan (never sent with safety replies): keep it beside the chat until the coachee agrees to transfer.
        // The server already resolved the wording against today (Europe/London) when it built the plan, so its dates are
        // authoritative here: re-resolving dateText on the client could contradict them (D12).
        const planItems = !safety && data?.plan ? normalisePlanItems(data.plan.items, londonToday(), { restore: true }) : [];
        if (planItems.length > 0) {
          proposalTurn.current = updatedMessages.length;
          setPlanDraft(planItems);
          setPlanConfirmed(false);
          setPlanFeedback(null);
          setStatusMessage("Action plan discussed. It stays out of Action Hub until you agree to transfer it.");
        }
        recorder.log("assistant", assistantMessage.content);
        setChatMessages(updatedMessages);
        chatMessagesRef.current = updatedMessages;
      }

      if (mergedToolCalls.length > 0) {
        await handleAssistantToolCalls(mergedToolCalls, assistantText || assistantRaw);
      }

      if (data?.endSession) {
        endTextSession(resolveCoachEndingMessage(assistantText || assistantRaw));
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Unable to send message.");
    } finally {
      setIsChatting(false);
    }
  };

  const handleChatSend = () => {
    void sendChatMessage(chatInput);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter inserts a new line. Ignore Enter while an IME composition is active.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (!isChatting && sessionActive) {
        handleChatSend();
      }
    }
  };

  const handleResponseAction = (actionId: string) => {
    if (actionId === "create-action-plan") {
      void sendChatMessage("Please create an action plan for me.");
      return;
    }

    if (actionId === "refer-to-hr") {
      void sendChatMessage("Please refer this topic to an HR specialist.");
      return;
    }

    if (actionId === "end-session") {
      endTextSession(COACH_ENDING_MESSAGE);
      return;
    }
  };

  const responseActions = [
    { id: "create-action-plan", label: "Create action plan" },
    { id: "refer-to-hr", label: "Refer to HR specialist" },
    { id: "end-session", label: "End coaching" }
  ];

  return (
    <div className={`app app--${screen}`}>
      {screen !== "cover" ? (
        <header className="topbar">
          <div className="brand">
            <div className="brand-mark"><Orbit size={26} strokeWidth={1.3} /></div>
            <div>
              <h1 className="brand-title">Agentic Coach</h1>
              <p className="brand-subtitle">YOUR PERSONAL LEADERSHIP STUDIO</p>
            </div>
          </div>
          <span className="studio-topnote"><span className="future-live-dot" /> AI-POWERED. HUMAN-CENTRED.</span>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              // Leaving mid-session ends it, so confirm first.
              if (sessionActive) {
                if (!window.confirm("Leave this page? Your current coaching session will end.")) {
                  return;
                }
                endTextSession("Coaching session ended.");
              }
              openCover();
            }}
          >
            {sessionActive ? "End & go home" : "Home"} <ArrowUpRight size={16} />
          </Button>
          {ownerAccess ? (
            sessionActive
              ? <span className="muted-text">End coaching before opening Operations</span>
              : <a className="future-text-link" href="/operations">Owner Operations <ArrowUpRight size={16} /></a>
          ) : null}

        </header>
      ) : null}

      <main className={`shell ${screen === "cover" ? "shell--cover" : ""}`}>
        {screen === "cover" ? (
          <CoachingLanding onStart={openWelcome} coachGender={coachGender} onCoachChange={setCoachGender} />
        ) : null}

        {screen === "access" ? (
          <AccessGate configured={accessConfigured} onUnlocked={openWelcomeUnlocked} onBack={openCover} />
        ) : null}

        {screen === "welcome" ? (
          <section className="welcome-grid">
            <Card>
              <CardHeader>
                <CardTitle>Your space for what comes next.</CardTitle>
                <CardDescription>Enter the beta username you were given to continue to the coaching screen.</CardDescription>
              </CardHeader>
              <CardContent className="form-grid">
                <div className="field">
                  <Label htmlFor="username">Username (beta)</Label>
                  <Input id="username" value={username} onChange={(event) => setUsername(event.target.value)} />
                </div>
                {authError ? <p className="error">{authError}</p> : null}

                <div className="inline-actions">
                  <Button type="button" onClick={() => void startApp()} disabled={isAuthenticatingTrial}>
                    {isAuthenticatingTrial ? "Authenticating..." : "Start Coaching"}
                  </Button>
                  <Button type="button" variant="outline" onClick={openCover}>
                    Back
                  </Button>
                </div>
              </CardContent>
            </Card>
          </section>
        ) : null}

        {screen === "session" ? (
          <section className="session-grid">
            <div className="studio-heading"><div><span className="future-eyebrow">A LITTLE SPACE. A NEW PERSPECTIVE.</span><h1>Your next chapter <em>starts here.</em></h1></div><p>{testerName ? "Testing as " + testerName : "Pause. Reflect. Move forward."}</p></div>
            <Card className="session-dialogue">
              <CardHeader>
                <div className="coach-intro">
                  <AIPresence compact active={sessionActive} speaking={isVoiceAgentSpeaking || isChatting} variant={coachGender} />
                  <div className="coach-meta">
                    <p className="coach-label">YOUR AI THINKING PARTNER</p>
                    <p className="coach-name">Space to think. Clarity to lead.</p>
                    <div className="coach-selector">
                      <Label htmlFor="coach-gender">Choose your coach</Label>
                      <Select
                        id="coach-gender"
                        aria-label="Choose your coach"
                        value={coachGender}
                        onChange={(event) => setCoachGender(event.target.value as CoachGender)}
                      >
                        {(Object.keys(coachProfiles) as CoachGender[]).map((gender) => (
                          <option key={gender} value={gender}>
                            {coachProfiles[gender].label}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>
                </div>

                <CardTitle>{french ? "Votre conversation de coaching" : "Your coaching conversation"}</CardTitle>
                <CardDescription>
                  {french ? "Choisissez un coaching par écrit ou à l’oral." : "Choose text or live voice coaching."}
                </CardDescription>
              </CardHeader>

              <CardContent>
                <div className="coach-selector">
                  <Label htmlFor="coaching-language">{french ? "Langue du coaching" : "Coaching language"}</Label>
                  <Select id="coaching-language" value={language} disabled={sessionActive}
                    onChange={(event) => setLanguage(coachingLanguage(event.target.value))}>
                    <option value="en" lang="en">English</option>
                    <option value="fr" lang="fr">Français</option>
                  </Select>
                </div>
                <div className="session-controls-bar">
                  <div className="inline-actions">
                    <Button
                      type="button"
                      variant={coachingStartMode === "text" ? "default" : "outline"}
                      onClick={() => setCoachingStartMode("text")}
                      disabled={sessionActive}
                    >
                      {french ? "Coaching par écrit" : "Coach by text"}
                    </Button>
                    <Button
                      type="button"
                      variant={coachingStartMode === "voice" ? "default" : "outline"}
                      onClick={() => setCoachingStartMode("voice")}
                      disabled={sessionActive}
                    >
                      {french ? "Coaching à l’oral" : "Coaching by voice"}
                    </Button>
                  </div>
                  <Button
                    type="button"
                    variant={sessionActive ? "destructive" : "default"}
                    onClick={() =>
                      sessionActive
                        ? endTextSession("Coaching session ended.")
                        : void startSelectedSession()
                    }
                    disabled={!sessionActive && (trialStatus?.sessionsRemaining ?? 0) <= 0}
                  >
                    {sessionActive
                      ? (french ? "Terminer le coaching" : "End Coaching")
                      : (trialStatus?.sessionsRemaining ?? 0) <= 0
                      ? "Trial Complete"
                      : (french ? "Démarrer le coaching" : "Start Coaching")}
                  </Button>
                  {sessionActive && coachingStartMode === "voice" ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        voiceAutoConnectAttemptedRef.current = false;
                        void startVoiceSession();
                      }}
                      disabled={voiceChannelStatus === "connecting"}
                    >
                      {voiceChannelStatus === "connected" ? "Reconnect voice" : "Connect voice"}
                    </Button>
                  ) : null}

                  <div className="session-metrics">
                    <span className="session-pill">
                      Mode: {coachingStartMode === "voice" ? "Voice (live)" : "Text"}
                    </span>
                    {coachingStartMode === "voice" ? (
                      <span className="session-pill">
                        Voice: {voiceChannelStatus}
                        {voiceChannelStatus === "connected"
                          ? isVoiceAgentSpeaking
                            ? " (coach speaking)"
                            : " (coach listening)"
                          : ""}
                      </span>
                    ) : null}
                    {trialStatus && trialStatus.sessionsLimit < TEST_TRIAL_STATUS.sessionsLimit ? (
                      <span className="session-pill">Sessions left: {trialStatus.sessionsRemaining}</span>
                    ) : null}
                  </div>
                </div>

                <div className="controls-row">
                  <div className="field">
                    <Label htmlFor="context">Context</Label>
                    <Select
                      id="context"
                      value={conversationContext}
                      onChange={(event) =>
                        setConversationContext(
                          event.target.value as (typeof conversationContexts)[number]["id"]
                        )
                      }
                    >
                      {conversationContexts.map((context) => (
                        <option key={context.id} value={context.id}>
                          {context.label}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>

                <p className="info">
                  {sessionActive
                    ? coachingStartMode === "voice"
                      ? voiceChannelStatus === "connected"
                        ? "Coaching session active. Speak naturally or type and send."
                        : voiceChannelStatus === "connecting"
                        ? "Coaching session active. Voice channel is connecting."
                        : "Coaching session active. Voice channel disconnected. Use Connect voice or continue by text."
                      : "Coaching session active. Type your response and send."
                    : openedSessionId
                      ? "Viewing a saved session. Press Start Coaching to begin a new one."
                      : "Choose coaching mode, then press Start Coaching to begin."}
                </p>

                <div
                  className="transcript"
                  ref={transcriptRef}
                  role="log"
                  aria-label="Coaching conversation"
                  aria-live="polite"
                  tabIndex={0}
                >
                  {chatMessages.map((message, index) => (
                    <div
                      key={`${message.role}-${index}`}
                      className={`message ${message.role === "assistant" ? "assistant" : "user"}`}
                    >
                      {message.role === "assistant" ? (
                        <div className="md-content">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>{french ? frenchCoachingDisplay(message.content) : message.content}</ReactMarkdown>
                        </div>
                      ) : (
                        <p>{message.content}</p>
                      )}
                    </div>
                  ))}
                </div>

                <details className="session-actions"><summary>Session actions</summary>
                <div className="action-grid">
                  {responseActions.map((action) => (
                    <Button
                      key={action.id}
                      type="button"
                      variant={action.id === "refer-to-hr" ? "destructive" : "outline"}
                      onClick={() => handleResponseAction(action.id)}
                      disabled={isChatting || !sessionActive}
                    >
                      {action.label}
                    </Button>
                  ))}
                </div>

                </details>

                <div className="composer">
                  <Label htmlFor="user-text">
                    Your message <span className="composer-hint" id="user-text-hint">Enter to send · Shift+Enter for a new line</span>
                  </Label>
                  <Textarea
                    id="user-text"
                    aria-describedby="user-text-hint"
                    value={chatInput}
                    onChange={(event) => setChatInput(event.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder={french ? "Saisissez votre réponse ici." : "Type your coaching response here."}
                    rows={4}
                  />
                <div className="inline-actions">
                  <Button type="button" onClick={handleChatSend} disabled={isChatting || !sessionActive}>
                    {isChatting ? (french ? "Envoi…" : "Sending...") : (french ? "Envoyer" : "Send message")}
                  </Button>
                  <Button type="button" variant="outline" onClick={REQUIRE_BETA_LOGIN ? openWelcome : openCover}>
                    {REQUIRE_BETA_LOGIN ? "Log out" : "Back"}
                  </Button>
                </div>
                </div>

                {pendingActionUpdates.length > 0 ? (
                  <div className="action-confirm-list" data-testid="action-confirm">
                    {pendingActionUpdates.map((item) => (
                      <div key={item.id} className="action-confirm">
                        <p>Mark “{item.title}” as done?</p>
                        <div className="inline-actions">
                          <Button type="button" size="sm" onClick={() => void confirmPendingAction(item.id)}>
                            Mark done
                          </Button>
                          <Button type="button" size="sm" variant="outline" onClick={() => dismissPendingAction(item.id)}>
                            Not yet
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
                {statusMessage ? <p className="status">{statusMessage}</p> : null}
                {errorMessage ? <p className="error" role="alert">{errorMessage}</p> : null}
                {sessionSaveFailed && !sessionActive ? (
                  <div className="inline-actions">
                    <Button type="button" variant="outline" onClick={() => void persistEndedSession()}>
                      Try saving again
                    </Button>
                  </div>
                ) : null}
              </CardContent>
            </Card>

            <div className="session-sidebar">
              {recorder.panel}
              <Card>
                <CardHeader>
                  <CardTitle>Session history</CardTitle>
                  <CardDescription>Saved transcripts, summaries and action plans.</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="session-history" data-testid="session-history">
                    {historyLoading && sessionHistory.length === 0 && !historyError ? (
                      <p className="info">Loading saved sessions…</p>
                    ) : null}
                    {historyError ? (
                      <p className="error" role="alert" data-testid="session-history-error">
                        {historyError}
                      </p>
                    ) : null}
                    {!historyError && !historyLoading && sessionHistory.length === 0 ? (
                      <p className="info" data-testid="session-history-empty">
                        No saved sessions yet. End a coaching session to keep the transcript, summary and action plan.
                      </p>
                    ) : null}
                    {sessionHistory.length > 0 ? (
                      <div className="session-history-list">
                        {sessionHistory.map((session) => {
                          const when = formatSessionWhen(session.createdAt);
                          const contextLabel = conversationContexts.find((context) => context.id === session.context)?.label;
                          const progress = sessionActionProgress(trackedActions, session.id);
                          const meta = [when, contextLabel, progress ? `${progress.done} of ${progress.total} done` : ""]
                            .filter(Boolean)
                            .join(" · ");
                          const open = openedSessionId === session.id;
                          return (
                            <div
                              key={session.id}
                              className={`session-history-item${open ? " session-history-item--open" : ""}`}
                              data-testid="session-history-item"
                            >
                              <div>
                                <p className="session-history-title">{session.title || "Coaching session"}</p>
                                {meta ? <p className="session-history-meta">{meta}</p> : null}
                              </div>
                              <Button
                                type="button"
                                size="sm"
                                variant={open ? "default" : "outline"}
                                aria-current={open ? "true" : undefined}
                                onClick={() => void openSavedSession(session.id)}
                              >
                                {open ? "Viewing" : "Open"}
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                    {openedSessionId && <RecoverActions key={openedSessionId} sessionId={openedSessionId} onSaved={() => void loadTrackedActions()} />}
                    {openedSummary && ((openedSummary.insights?.length ?? 0) > 0 || (openedSummary.actions?.length ?? 0) > 0 || (openedSummary.bullets?.length ?? 0) > 0) ? (
                      <section className="session-summary" aria-label="Saved session summary" data-testid="session-summary">
                        <h3>Summary</h3>
                        {openedSummary.insights?.at(-1) ? <p>{openedSummary.insights.at(-1)}</p> : null}
                        {(openedSummary.bullets?.length ?? 0) > 0 && !openedSummary.insights?.length ? (
                          <p>{openedSummary.bullets[0]}</p>
                        ) : null}
                        {(openedSummary.actions?.length ?? 0) > 0 ? (
                          <ul>
                            {openedSummary.actions.slice(0, 4).map((action, index) => (
                              <li key={`${action.title}-${index}`}>
                                {action.title}
                                {action.when ? ` — ${action.when}` : ""}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </section>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Action Hub</CardTitle>
                  <CardDescription>Agreed actions are saved when your session ends. Times are UK local time.</CardDescription>
                </CardHeader>
                <CardContent className="form-grid">
                    {planDraft && planDraft.length > 0 && !planConfirmed ? (
                      <section className="plan-move" aria-labelledby="plan-move-title" data-testid="move-discussed-plan">
                        <h3 id="plan-move-title">Discussed action plan</h3>
                        <p>These actions are not in Action Hub yet. Move them to add a date and send an email or calendar invite for each one.</p>
                        <ol>
                          {planDraft.map((item) => (
                            <li key={item.id || item.activity}>
                              {item.activity}
                              {item.dueDate ? ` — due ${formatDueDate(item.dueDate)}` : ""}
                            </li>
                          ))}
                        </ol>
                        <Button type="button" data-testid="move-to-action-hub" onClick={() => moveDiscussedPlanToHub()}>
                          Move to Action Hub
                        </Button>
                      </section>
                    ) : null}
                    <ActionProgress
                      onSchedule={patchActionStatus}
                      actions={trackedActions}
                      error={actionsError}
                      notice={actionsNotice}
                      onToggle={(action) => void patchActionStatus(action.id, action.status === "done" ? "open" : "done")}
                    />
                  <RecoverActions onSaved={() => void loadTrackedActions()} />
                  {sessionActive && planDraft && planDraft.length > 0 ? (
                    <section className="plan-panel" aria-labelledby="plan-panel-title" data-testid="plan-panel">
                      <div className="plan-panel-head">
                        <h3 id="plan-panel-title">Your action plan</h3>
                        <span className={`plan-status${planConfirmed ? " plan-status--ok" : ""}`}>
                          {planConfirmed ? (french ? "Confirmé" : "Confirmed") : (french ? "Vérifiez les dates, puis confirmez" : "Check the dates, then confirm")}
                        </span>
                      </div>
                      <ol className="plan-list">
                        {planDraft.map((item, index) => {
                          const googleUrl = googleCalendarUrl(item);
                          return (
                            <li key={item.id} className="plan-item" data-testid="plan-item">
                              <div className="field">
                                <Label htmlFor={`plan-activity-${index}`}>Action {index + 1}</Label>
                                <Textarea
                                  id={`plan-activity-${index}`}
                                  rows={2}
                                  value={item.activity}
                                  onChange={(event) => updatePlanItem(index, { activity: event.target.value })}
                                />
                              </div>
                              <div className="plan-item-row">
                                <div className="field">
                                  <Label htmlFor={`plan-date-${index}`}>Due date</Label>
                                  <Input
                                    id={`plan-date-${index}`}
                                    type="date"
                                    min={londonToday()}
                                    value={item.dueDate ?? ""}
                                    onChange={(event) => updatePlanItem(index, { dueDate: event.target.value || null })}
                                  />
                                </div>
                                <div className="field">
                                  <Label htmlFor={`plan-time-${index}`}>Time (optional)</Label>
                                  <Input
                                    id={`plan-time-${index}`}
                                    type="time"
                                    value={item.time ?? ""}
                                    onChange={(event) => updatePlanItem(index, { time: event.target.value || null })}
                                  />
                                </div>
                                <div className="field">
                                  <Label htmlFor={`plan-duration-${index}`}>Length</Label>
                                  <Select
                                    id={`plan-duration-${index}`}
                                    value={String(item.durationMinutes ?? 30)}
                                    disabled={!item.time}
                                    onChange={(event) => updatePlanItem(index, { durationMinutes: Number(event.target.value) })}
                                  >
                                    {[15, 30, 45, 60, 90, 120].map((minutes) => (
                                      <option key={minutes} value={minutes}>
                                        {minutes < 60 ? `${minutes} min` : `${minutes / 60} hr`}
                                      </option>
                                    ))}
                                  </Select>
                                </div>
                              </div>
                              <p className={`plan-item-date${item.dueDate ? "" : " plan-item-date--missing"}`}>
                                {item.dueDate
                                  ? `Due ${formatDueDate(item.dueDate)}${item.time ? ` at ${item.time}` : " (all day)"}`
                                  : "Date needed: pick a due date"}
                              </p>
                              <div className="inline-actions plan-item-actions">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={!item.dueDate}
                                  onClick={() => downloadPlanIcs([item], `coaching-action-${index + 1}.ics`)}
                                >
                                  Add to calendar
                                </Button>
                                {googleUrl ? (
                                  <a className="plan-link" href={googleUrl} target="_blank" rel="noopener noreferrer">
                                    Google Calendar
                                  </a>
                                ) : null}
                                {planConfirmed && deliveryEmail.trim() ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={!item.dueDate || isSendingCalendarInvite}
                                    onClick={() => void sendCalendarInvite(item.activity, index)}
                                  >
                                    Email invite
                                  </Button>
                                ) : null}
                              </div>
                              {hubFeedback?.target === `item:${index}` ? (
                                <p className={`hub-feedback hub-feedback--${hubFeedback.tone}`} role={hubFeedback.tone === "error" ? "alert" : "status"}>
                                  {hubFeedback.text}
                                </p>
                              ) : null}
                            </li>
                          );
                        })}
                      </ol>
                      <div className="inline-actions">
                        <Button type="button" onClick={() => moveDiscussedPlanToHub()}>
                          {planConfirmed ? (french ? "Mettre à jour les actions" : "Update Action Hub") : (french ? "Transférer vers le suivi des actions" : "Move to Action Hub")}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={!planDraft.some((item) => item.dueDate)}
                          onClick={() => downloadPlanIcs(planDraft, "coaching-action-plan.ics")}
                        >
                          Add all to calendar
                        </Button>
                      </div>
                      {planFeedback ? (
                        <p className={`hub-feedback hub-feedback--${planFeedback.tone}`} role={planFeedback.tone === "error" ? "alert" : "status"}>
                          {planFeedback.text}
                        </p>
                      ) : null}
                      <p className="info">
                        Calendar files (.ics) open in Apple Calendar, Outlook and Google Calendar, with a reminder for each action. No account needed, and nothing is emailed.
                      </p>
                    </section>
                  ) : null}
                  {actionHubItems.length === 0 ? (
                    planDraft && planDraft.length > 0 && !planConfirmed ? null : (
                    <>
                      <p className="info">
                        No actions in Action Hub yet. Move the discussed plan, or agree to it in the conversation,
                        and each action will show here with a date and email.
                      </p>
                    </>
                    )
                  ) : (
                    <>
                      <div className="field">
                        <Label htmlFor="delivery-email">Recipient email</Label>
                        <Input
                          id="delivery-email"
                          type="email"
                          value={deliveryEmail}
                          onChange={(event) => setDeliveryEmail(event.target.value)}
                          placeholder="name@company.com"
                        />
                        <p className="info">
                          A calendar invite includes its own reminder: 30 minutes before, or 9:00 the day before an all-day action. Sent invites also appear in Reminder Center.
                        </p>
                      </div>
                      <div className="action-hub-list">
                        {actionHubItems.map((item, index) => (
                          <div key={item} className="action-hub-item">
                            <div>
                              <p className="action-hub-text">{index + 1}. {item}</p>
                              <div className="field" style={{ marginTop: "0.5rem" }}>
                                <Label htmlFor={`action-date-${index}`}>Due date</Label>
                                <Input
                                  id={`action-date-${index}`}
                                  type="date"
                                  value={actionDueDates[item] ?? ""}
                                  onChange={(event) =>
                                    setActionDueDates((previous) => ({
                                      ...previous,
                                      [item]: event.target.value
                                    }))
                                  }
                                />
                              </div>
                              <div className="field" style={{ marginTop: "0.5rem" }}>
                                <Label htmlFor={`action-calendar-agreement-${index}`}>Calendar agreement</Label>
                                <Select
                                  id={`action-calendar-agreement-${index}`}
                                  value={actionCalendarAgreements[item] ?? "pending"}
                                  onChange={(event) =>
                                    setActionCalendarAgreements((previous) => ({
                                      ...previous,
                                      [item]: (event.target.value as CalendarAgreement) ?? "pending"
                                    }))
                                  }
                                >
                                  <option value="pending">Not agreed yet</option>
                                  <option value="agreed">Agreed for calendar</option>
                                  <option value="skip">Skip calendar</option>
                                </Select>
                              </div>
                            </div>
                            <div className="action-hub-menu">
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() => void sendCalendarInvite(item, index)}
                                disabled={
                                  isSendingCalendarInvite ||
                                  isSendingAllCalendarInvites ||
                                  isSendingCombinedDelivery
                                }
                              >
                                {isSendingCalendarInvite ? "Sending..." : "Send invite"}
                              </Button>
                              {hubFeedback?.target === `item:${index}` ? (
                                <p className={`hub-feedback hub-feedback--${hubFeedback.tone}`} role={hubFeedback.tone === "error" ? "alert" : "status"}>
                                  {hubFeedback.text}
                                </p>
                              ) : null}
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="field">
                        <Label htmlFor="delivery-name">Recipient name (optional)</Label>
                        <Input
                          id="delivery-name"
                          value={deliveryName}
                          onChange={(event) => setDeliveryName(event.target.value)}
                          placeholder="Coachee name"
                        />
                      </div>
                      <div className="field">
                        <Label htmlFor="calendar-action">Action for calendar invite</Label>
                        <Select
                          id="calendar-action"
                          value={calendarAction}
                          onChange={(event) => setCalendarAction(event.target.value)}
                        >
                          {actionHubItems.map((action) => (
                            <option key={action} value={action}>
                              {action}
                            </option>
                          ))}
                        </Select>
                      </div>
                      <div className="field">
                        <Label htmlFor="calendar-start">Calendar time (optional)</Label>
                        <Input
                          id="calendar-start"
                          type="datetime-local"
                          value={calendarStartLocal}
                          onChange={(event) => setCalendarStartLocal(event.target.value)}
                        />
                      </div>
                      <div className="inline-actions">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => void sendActionPlanEmail()}
                          disabled={isSendingPlanEmail}
                        >
                          {isSendingPlanEmail ? "Sending email..." : "Email action plan"}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => void sendCalendarInvite()}
                          disabled={isSendingCalendarInvite}
                        >
                          {isSendingCalendarInvite ? "Sending invite..." : "Send to calendar"}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => void sendAllCalendarInvites()}
                          disabled={isSendingAllCalendarInvites}
                        >
                          {isSendingAllCalendarInvites ? "Sending all..." : "Send all actions to calendar"}
                        </Button>
                        <Button
                          type="button"
                          onClick={() => void sendPlanEmailAndAllCalendarInvites()}
                          disabled={isSendingCombinedDelivery}
                        >
                          {isSendingCombinedDelivery
                            ? "Sending all (email + calendar)..."
                            : "Email plan + send all invites"}
                        </Button>
                      </div>
                      {hubFeedback && !hubFeedback.target.startsWith("item:") ? (
                        <p className={`hub-feedback hub-feedback--${hubFeedback.tone}`} role={hubFeedback.tone === "error" ? "alert" : "status"}>
                          <strong>
                            {hubFeedback.target === "email"
                              ? "Email action plan: "
                              : hubFeedback.target === "calendar"
                              ? "Send to calendar: "
                              : hubFeedback.target === "all"
                              ? "Send all actions to calendar: "
                              : "Email plan + send all invites: "}
                          </strong>
                          {hubFeedback.text}
                        </p>
                      ) : null}
                    </>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Reminder Center</CardTitle>
                  <CardDescription>In-app reminders with optional browser pop-up alerts.</CardDescription>
                </CardHeader>
                <CardContent className="form-grid">
                  <div className="inline-actions">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void requestBrowserNotificationPermission()}
                      disabled={notificationPermission === "granted" || notificationPermission === "unsupported"}
                    >
                      {notificationPermission === "granted"
                        ? "Browser notifications enabled"
                        : notificationPermission === "unsupported"
                        ? "Browser notifications unsupported"
                        : "Enable browser notifications"}
                    </Button>
                  </div>

                  {reminderItemsSorted.length === 0 ? (
                    <p className="info">No reminders yet. Sending calendar invites will add reminders here.</p>
                  ) : (
                    <div className="action-hub-list">
                      {reminderItemsSorted.map((reminder) => {
                        const dueAt = new Date(reminder.dueAt);
                        const isOverdue = !reminder.completedAt && dueAt.getTime() <= Date.now();
                        return (
                          <div key={reminder.id} className="action-hub-item">
                            <div>
                              <p className="action-hub-text">{reminder.action}</p>
                              <p className="info">
                                Due: {Number.isNaN(dueAt.getTime()) ? reminder.dueAt : dueAt.toLocaleString()}
                              </p>
                              <p className="info">Recipient: {reminder.toEmail}</p>
                              {reminder.completedAt ? (
                                <p className="status">Completed</p>
                              ) : isOverdue ? (
                                <p className="error">Due now</p>
                              ) : null}
                            </div>
                            <div className="action-hub-menu">
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() => markReminderComplete(reminder.id)}
                                disabled={Boolean(reminder.completedAt)}
                              >
                                {reminder.completedAt ? "Completed" : "Mark done"}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() => removeReminder(reminder.id)}
                              >
                                Remove
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}
