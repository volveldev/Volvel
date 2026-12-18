/**
 * The neutral conversation format: what the loop keeps between steps and what the control plane
 * stores (#261). It belongs to no provider. What a provider asks to have sent back (a thinking
 * signature, encrypted reasoning, a thought signature) rides on the part it came with, as `meta`,
 * keyed by the provider package's own name for it, and is opaque to us.
 */
import type { JSONObject, JSONValue } from "@ai-sdk/provider";

export type { JSONObject, JSONValue };

/**
 * Provider data, keyed by the provider package's metadata key (`anthropic`, `openai`, `google`,
 * `scripted`). Kept intact and sent back unchanged, only to the provider that wrote it.
 */
export type ProviderMeta = Record<string, JSONObject>;

export interface TextPart {
  type: "text";
  text: string;
  meta?: ProviderMeta;
}

/** Text the provider returned as reasoning. Never shown to the person; kept only to be sent back. */
export interface ReasoningPart {
  type: "reasoning";
  text: string;
  meta?: ProviderMeta;
}

export interface ToolCallPart {
  type: "tool_call";
  id: string;
  name: string;
  /** The parsed input. A provider's input that is not JSON is kept as the string it sent. */
  input: JSONValue;
  meta?: ProviderMeta;
}

export interface ToolResultPart {
  type: "tool_result";
  callId: string;
  name: string;
  content: JSONValue;
  isError: boolean;
  /**
   * The workspace the tool read, by ID: kept by the platform, never sent to the provider. Null
   * where it read none (a refusal, a person's answer). Absent from results kept before it was.
   */
  workspaceId?: string | null;
}

export type Part = TextPart | ReasoningPart | ToolCallPart | ToolResultPart;

/**
 * The block the platform puts before the person's words in their message (#369): the day, the
 * screen and the mode, which change between messages and so stay out of the system text.
 */
export const CONTEXT_OPEN = "<context>";
export const CONTEXT_CLOSE = "</context>";

/** Whether a text part of a person's message is the platform's context block, not their words. */
export const isContextText = (text: string) => text.startsWith(CONTEXT_OPEN);

/**
 * A `user` message holds text; an `assistant` message holds text, reasoning and tool calls; a
 * `tool` message holds the results of the calls before it.
 */
export interface Message {
  role: "user" | "assistant" | "tool";
  parts: Part[];
}

const meta = {
  type: "object",
  additionalProperties: { type: "object" },
} as const;

/** The JSON Schema of one stored message, for checking a database column (#261). */
export const messageSchema = {
  title: "An assistant conversation message",
  type: "object",
  required: ["role", "parts"],
  additionalProperties: false,
  properties: {
    role: { enum: ["user", "assistant", "tool"] },
    parts: {
      type: "array",
      items: {
        oneOf: [
          {
            type: "object",
            required: ["type", "text"],
            additionalProperties: false,
            properties: { type: { const: "text" }, text: { type: "string" }, meta },
          },
          {
            type: "object",
            required: ["type", "text"],
            additionalProperties: false,
            properties: { type: { const: "reasoning" }, text: { type: "string" }, meta },
          },
          {
            type: "object",
            required: ["type", "id", "name", "input"],
            additionalProperties: false,
            properties: {
              type: { const: "tool_call" },
              id: { type: "string", minLength: 1 },
              name: { type: "string", minLength: 1 },
              input: {},
              meta,
            },
          },
          {
            type: "object",
            required: ["type", "callId", "name", "content", "isError"],
            additionalProperties: false,
            properties: {
              type: { const: "tool_result" },
              callId: { type: "string", minLength: 1 },
              name: { type: "string", minLength: 1 },
              content: {},
              isError: { type: "boolean" },
              workspaceId: { type: ["string", "null"] },
            },
          },
        ],
      },
    },
  },
} as const;

/** The JSON Schema of a stored conversation: its messages in order. */
export const conversationSchema = {
  title: "An assistant conversation",
  type: "array",
  items: messageSchema,
} as const;
