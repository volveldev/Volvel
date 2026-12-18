import {
  CATEGORIES as WIDGET_CATEGORIES,
  DATA_SHAPES as WIDGET_DATA_SHAPES,
  EVENT_GIVES as WIDGET_EVENT_GIVES,
  SOURCE_KINDS as WIDGET_SOURCE_KINDS,
  SURFACES as WIDGET_SURFACES,
} from "@volvel/widgets";
import { PATH_PATTERN } from "./envelope.js";
import { DELAY_MAX_SECONDS, FLOW_DIRECTIONS } from "./flow.js";
import { FLOW_STARTS, FLOW_STEPS } from "./flow-words.js";
import { dashboardKind, interfaceKind } from "./page.js";
import type { KindDefinition, KindRegistry } from "./registry.js";
import { SOURCE_CONNECTOR_NAMES } from "./source-connectors.js";
import type { TablePolicy } from "./table.js";

export const PERMISSION_PATTERN = "^(\\*|[a-z][a-z0-9_]*):(\\*|read|write)$";
export const SECRET_NAME_PATTERN = "^[A-Za-z_][A-Za-z0-9_]*$";

const path = { type: "string", pattern: PATH_PATTERN, maxLength: 255 };
/** What every kind may say of itself: what it is for, for people reading the repository. */
const aboutIt = { type: "string", maxLength: 500, description: "What it is for, in plain text." };
const jsonSchema = { type: "object", description: "A JSON Schema (draft 2020-12)." };

export const roleKind: KindDefinition = {
  kind: "role",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      name: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]*$",
        maxLength: 63,
        description: "The name bindings refer to the role by. Small letters, digits and `_`.",
      },
      description: aboutIt,
      permissions: {
        type: "array",
        description:
          "What the role allows, each as `kind:verb` such as `table:read`, with `*` for either half. The permissions page lists them all.",
        items: { type: "string", pattern: PERMISSION_PATTERN },
        minItems: 1,
        uniqueItems: true,
      },
    },
    required: ["name", "permissions"],
    additionalProperties: false,
  },
};

export const bindingKind: KindDefinition = {
  kind: "binding",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      role: { type: "string", description: "The name of a role visible in this workspace." },
      principal: {
        description: "Who the role is given to.",
        oneOf: [
          {
            type: "object",
            properties: {
              type: { const: "member", description: "A person who is a member of the tenant." },
              email: { type: "string", description: "The member's email address." },
            },
            required: ["type", "email"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: {
              type: {
                enum: ["group", "service_account", "end_user_group"],
                description: "group is a group of members. end_user_group is a group of end users.",
              },
              key: {
                type: "string",
                pattern: "^[a-z0-9][a-z0-9_-]{0,62}$",
                description:
                  "Its key, which never changes. What it is called can change without this binding noticing.",
              },
            },
            required: ["type", "key"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: {
              type: { enum: ["group", "service_account", "end_user_group"] },
              name: {
                type: "string",
                description:
                  "Its title, as bindings named it before keys. It still works, and stops working when the title changes: name it by `key`.",
              },
            },
            required: ["type", "name"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: {
              type: {
                const: "end_user",
                description: "A person who signs in to the tenant's apps.",
              },
              email: { type: "string", description: "The end user's email address." },
            },
            required: ["type", "email"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: {
              type: {
                enum: ["anonymous", "end_users"],
                description:
                  "anonymous is anyone, signed in or not. end_users is every signed-in end user of the tenant.",
              },
            },
            required: ["type"],
            additionalProperties: false,
          },
        ],
      },
      resource: {
        type: "string",
        description: "Path of one resource to bind at. Omit to bind at the workspace.",
      },
      description: {
        type: "string",
        maxLength: 500,
        description: "Why the grant is there, for whoever reads it later.",
      },
    },
    required: ["role", "principal"],
    additionalProperties: false,
  },
};

/** The most source one resource may carry, in characters. */
export const MAX_SOURCE_LENGTH = 256 * 1024;

/**
 * The source of a resource written in the console. It travels in the manifest,
 * so versions, bundles, promotion, clones and exports all carry it. Resources
 * from a repository have none: their code is in the bundle only.
 */
const sourceCode = {
  type: "object",
  description:
    "The TypeScript the resource was written as, for a resource managed in the console. Its default export is what runs.",
  properties: {
    language: {
      const: "typescript",
      description: "The language it is written in. Only `typescript`.",
    },
    code: {
      type: "string",
      maxLength: MAX_SOURCE_LENGTH,
      description: "The code itself. It may import the SDK and `node:` modules only.",
    },
  },
  required: ["language", "code"],
  additionalProperties: false,
};

/** Where a script's concurrency key is read from: a path into its input, up to five fields deep. */
export const CONCURRENCY_KEY = /^input(\.[A-Za-z_][A-Za-z0-9_]*){1,5}$/;

export const scriptKind: KindDefinition = {
  kind: "script",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      entry: {
        type: "string",
        description: "The name the script is exported under in the bundle.",
      },
      description: aboutIt,
      input: jsonSchema,
      output: jsonSchema,
      schemaSource: {
        enum: ["code"],
        description:
          "Set when `input` and `output` were read from the script's own `input` and `output` " +
          "exports, which the console then shows and does not let be edited by hand.",
      },
      timeoutSeconds: {
        type: "integer",
        minimum: 1,
        maximum: 3600,
        description: "How long a run may take, in seconds, before it is stopped and fails.",
      },
      memoryMb: {
        type: "integer",
        minimum: 64,
        maximum: 4096,
        description:
          "The most memory the script may use, in MB. Default 512. Past it, the run fails.",
      },
      retries: {
        type: "object",
        description:
          "What happens when a run fails: how many more tries it gets, and how long between.",
        properties: {
          limit: {
            type: "integer",
            minimum: 0,
            maximum: 10,
            description: "How many more times a failed run is tried. 0 tries it once.",
          },
          delaySeconds: {
            type: "integer",
            minimum: 0,
            maximum: 3600,
            description: "How long to wait before a try, in seconds.",
          },
          backoff: {
            type: "boolean",
            description: "Whether the wait doubles with each try.",
          },
        },
        required: ["limit", "delaySeconds", "backoff"],
        additionalProperties: false,
      },
      concurrency: {
        description: "How many runs of this script may be in progress at once.",
        oneOf: [
          {
            type: "integer",
            minimum: 1,
            maximum: 64,
            description: "How many runs of this script may be in progress at once.",
          },
          {
            type: "object",
            description:
              "How many runs of this script may be in progress at once for each value of `key`, such as one per customer. Runs with other values go ahead.",
            properties: {
              key: {
                type: "string",
                pattern: CONCURRENCY_KEY.source,
                maxLength: 200,
                description:
                  "Where the value is in the input, as `input.<field>` or `input.<field>.<field>`. A run whose input has no value there shares one lane with the others that have none.",
              },
              limit: {
                type: "integer",
                minimum: 1,
                maximum: 64,
                description: "How many runs for each value of `key` may be in progress at once.",
              },
            },
            required: ["key", "limit"],
            additionalProperties: false,
          },
        ],
      },
      worker: {
        type: "string",
        pattern: "^[a-z0-9]+(-[a-z0-9]+)*$",
        maxLength: 40,
        description:
          "The worker pool this script runs on, for a script that must run in a particular place, such as inside a client's network. Without it, any worker of the default pool runs it.",
      },
      uses: {
        type: "object",
        description:
          "Everything the script may read at run time. Each must be bound before a deploy to production or a promotion. A deploy to a dev workspace goes ahead with a warning.",
        properties: {
          connections: {
            type: "array",
            items: path,
            uniqueItems: true,
            description: "Connections the script may use, by path.",
          },
          connectionGroups: {
            type: "array",
            items: path,
            uniqueItems: true,
            description:
              "Connection groups the script may pick a member of at run time. Nothing has to be bound before a deploy.",
          },
          secrets: {
            type: "array",
            items: { type: "string", pattern: SECRET_NAME_PATTERN },
            uniqueItems: true,
            description: "Secrets of the workspace the script may read, by name.",
          },
          variables: {
            type: "array",
            items: path,
            uniqueItems: true,
            description: "Variables the script may read, by path.",
          },
          events: {
            type: "array",
            items: path,
            uniqueItems: true,
            description: "Events the script may publish.",
          },
          tables: {
            type: "array",
            items: path,
            uniqueItems: true,
            description: "Custom tables the script reads or writes.",
          },
          sources: {
            type: "array",
            items: path,
            uniqueItems: true,
            description: "External data sources the script reads or writes.",
          },
        },
        required: ["connections", "secrets", "variables"],
        additionalProperties: false,
      },
      onFailure: {
        type: "object",
        description: "What to do when a run fails for the last time.",
        properties: {
          script: { ...path, description: "A script to start with the failed run as input." },
          notify: { ...path, description: "An HTTP connection to POST a summary to." },
        },
        additionalProperties: false,
      },
      node: {
        type: "object",
        description:
          "Makes the script a step that can be picked in the flow editor, under this label.",
        properties: {
          label: {
            type: "string",
            minLength: 1,
            maxLength: 60,
            description: "What the step is called in the flow editor.",
          },
          icon: {
            type: "string",
            pattern: "^[a-z][a-z0-9-]*$",
            maxLength: 40,
            description: "The name of an icon from the interface's set.",
          },
          category: {
            type: "string",
            minLength: 1,
            maxLength: 40,
            description: "The group the step is listed under in the flow editor.",
          },
          takes: {
            type: "array",
            items: { enum: ["connection", "table", "event"] },
            uniqueItems: true,
            description:
              "What a flow step may hand the script with `with`: a connection, a table or an event the script does not name itself.",
          },
        },
        required: ["label"],
        additionalProperties: false,
      },
      source: sourceCode,
    },
    required: ["entry", "input", "output", "timeoutSeconds", "retries", "uses"],
    additionalProperties: false,
  },
};

const triggerSourceRef = {
  ...path,
  description:
    "A trigger source to hand each request or each tick to first. What it returns is what starts the script or flow.",
};

/** Labels for each run a trigger starts, worked out from what it was given. */
const tagExpressions = {
  type: "array",
  maxItems: 10,
  items: { type: "string", minLength: 1, maxLength: 500 },
  description:
    "CEL expressions over `trigger`, what the trigger was given. Each gives one tag for the " +
    "run it starts, such as `'order:' + string(trigger.id)`. A tag is up to 64 characters of " +
    "a-z, 0-9 and _.:-; an expression that fails or gives anything else is left out.",
};

export const scheduleKind: KindDefinition = {
  kind: "schedule",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      description: {
        type: "string",
        maxLength: 500,
        description: "What the schedule is for.",
      },
      script: { ...path, description: "The script it starts. Give this or `flow`." },
      flow: {
        ...path,
        description: "The flow it starts, from the flow's manual trigger. Give this or `script`.",
      },
      cron: { type: "string", maxLength: 120, description: "Five-field cron expression." },
      timezone: { type: "string", maxLength: 64, description: "IANA time zone. Default UTC." },
      input: { type: "object", description: "What the script or the flow is given each time." },
      enabled: {
        type: "boolean",
        description: "Whether it fires. Default true. Turn it off to pause it without deleting it.",
      },
      overlap: {
        enum: ["allow", "skip"],
        description:
          "`skip` passes over a time when the run it started last is still going. Default `allow`.",
      },
      source: triggerSourceRef,
      tags: tagExpressions,
    },
    required: ["cron"],
    oneOf: [{ required: ["script"] }, { required: ["flow"] }],
    additionalProperties: false,
  },
};

/** Whether a trigger starts anything. */
const TRIGGER_ENABLED =
  "Whether it starts anything. Default true. Turn it off to pause it without deleting it.";

const expression = {
  type: "string",
  minLength: 1,
  maxLength: 2000,
  description: "A CEL expression.",
};

/**
 * What a webhook trigger may say about the requests it takes. Used by a
 * trigger resource and by a webhook trigger node of a flow.
 */

const webhookOptions = {
  source: triggerSourceRef,
  input: {
    enum: ["body", "request"],
    description:
      "What the script or flow is given. `body` is the parsed body alone, and the default. " +
      "`request` is `{ body, headers, rawBody, query, method }`, for a sender whose headers matter.",
  },
  verify: {
    type: "object",
    description:
      "Checks that a request was signed with a shared secret before anything starts. A request " +
      "that fails is answered 401. Covers senders that put an HMAC of the body in a header, " +
      "such as GitHub, Shopify and Slack.",
    properties: {
      scheme: {
        enum: ["hmac-sha256", "hmac-sha1"],
        description: "The way the signature is made: HMAC with SHA-256, or with SHA-1.",
      },
      header: {
        type: "string",
        pattern: "^[A-Za-z0-9-]+$",
        maxLength: 100,
        description: "The header the signature is sent in.",
      },
      secret: {
        type: "string",
        pattern: SECRET_NAME_PATTERN,
        description: "The name of the workspace secret that holds the shared secret.",
      },
      encoding: {
        enum: ["hex", "base64"],
        description: "How the signature is written. Default hex.",
      },
      prefix: {
        type: "string",
        maxLength: 20,
        description: "Text before the signature in the header, such as `sha256=`.",
      },
      signed: {
        type: "string",
        maxLength: 100,
        description:
          "What was signed, with `{body}` for the raw body and `{timestamp}` for the timestamp " +
          "header. Default `{body}`. Slack signs `v0:{timestamp}:{body}`.",
      },
      timestampHeader: {
        type: "string",
        pattern: "^[A-Za-z0-9-]+$",
        maxLength: 100,
        description: "A header holding when the request was sent, in seconds since 1970.",
      },
      toleranceSeconds: {
        type: "integer",
        minimum: 1,
        maximum: 86400,
        description: "How old a request may be, by its timestamp header. Default 300.",
      },
    },
    required: ["scheme", "header", "secret"],
    additionalProperties: false,
  },
};

/** A form that starts something: a page Volvel serves, with these fields. */
const formOptions = {
  title: {
    type: "string",
    minLength: 1,
    maxLength: 120,
    description: "The heading of the form's page.",
  },
  description: {
    type: "string",
    maxLength: 1000,
    description: "What is said under the heading, to whoever fills the form in.",
  },
  fields: {
    type: "array",
    description: "What the form asks, in order. Each answer is a field of the input.",
    minItems: 1,
    maxItems: 30,
    items: {
      type: "object",
      properties: {
        name: {
          type: "string",
          pattern: "^[a-z][a-z0-9_]*$",
          maxLength: 63,
          description: "The key the value has in the input.",
        },
        label: {
          type: "string",
          minLength: 1,
          maxLength: 120,
          description: "What the field is called on the page.",
        },
        type: {
          enum: ["text", "textarea", "email", "number", "date", "select", "checkbox"],
          description:
            "What kind of answer it takes: a line of text, several lines, an email address, a number, a date, one of a list or a checkbox.",
        },
        required: { type: "boolean", description: "Whether the form can be sent with it empty." },
        help: {
          type: "string",
          maxLength: 300,
          description: "A line under the field that says what to put in it.",
        },
        options: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 120 },
          minItems: 1,
          maxItems: 100,
          uniqueItems: true,
          description: "What a select offers.",
        },
      },
      required: ["name", "label", "type"],
      additionalProperties: false,
    },
  },
  submitLabel: {
    type: "string",
    minLength: 1,
    maxLength: 40,
    description: "What the button that sends the form says.",
  },
  success: {
    type: "string",
    maxLength: 500,
    description: "What is shown once the form was sent.",
  },
  access: {
    enum: ["anyone", "signed_in"],
    description:
      "Who may send the form. `signed_in` asks for a sign-in to the tenant's portal first. Default `anyone`.",
  },
};

export const triggerKind: KindDefinition = {
  kind: "trigger",
  schemaVersion: 1,
  body: {
    oneOf: [
      {
        type: "object",
        properties: {
          type: { const: "webhook", description: "Starts when its address is called." },
          description: { type: "string", maxLength: 500, description: "What the trigger is for." },
          script: { ...path, description: "The script it starts." },
          enabled: { type: "boolean", description: TRIGGER_ENABLED },
          tags: tagExpressions,
          ...webhookOptions,
        },
        required: ["type", "script"],
        additionalProperties: false,
      },
      {
        type: "object",
        properties: {
          type: { const: "event", description: "Starts when an event is published." },
          description: { type: "string", maxLength: 500, description: "What the trigger is for." },
          script: { ...path, description: "The script it starts." },
          event: { ...path, description: "The event to listen for." },
          filter: {
            ...expression,
            description: "CEL over `event`. The script runs only when it is true.",
          },
          enabled: { type: "boolean", description: TRIGGER_ENABLED },
          tags: tagExpressions,
        },
        required: ["type", "script", "event"],
        additionalProperties: false,
      },
      {
        type: "object",
        properties: {
          type: {
            const: "form",
            description: "Starts when someone sends a form Volvel serves.",
          },
          script: { ...path, description: "The script it starts." },
          enabled: { type: "boolean", description: TRIGGER_ENABLED },
          ...formOptions,
        },
        required: ["type", "script", "title", "fields"],
        additionalProperties: false,
      },
    ],
  },
};

export const eventKind: KindDefinition = {
  kind: "event",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      description: aboutIt,
      payload: { ...jsonSchema, description: "A JSON Schema every published payload must match." },
    },
    required: ["payload"],
    additionalProperties: false,
  },
};

const nodeId = "^[a-z][a-z0-9_]*$";
/** What a step or a start is and does, from the flow's words. */
const wordsOfNode = (type: string): string => {
  const known: Record<string, { description: string }> = { ...FLOW_STEPS, ...FLOW_STARTS };
  return known[type]?.description ?? "";
};
const node = (type: string, properties: Record<string, object>, required: string[] = []) => ({
  type: "object",
  description: wordsOfNode(type),
  properties: { type: { const: type, description: `Always \`${type}\`.` }, ...properties },
  required: ["type", ...required],
  additionalProperties: false,
});

const granted = (what: string) => ({
  type: "array",
  items: path,
  maxItems: 20,
  uniqueItems: true,
  description: `${what} the script may reach in this step, beyond what it declares itself.`,
});
/** What a step hands the script it runs. The script must say it takes that kind of thing. */
const grants = {
  type: "object",
  properties: {
    connections: granted("Connections"),
    tables: granted("Tables"),
    events: granted("Events"),
  },
  additionalProperties: false,
};

/** A flow chosen when the step runs, from a list written down beforehand. */
const flowFrom = {
  ...expression,
  description:
    "An expression that gives the path of the flow to start. It must give one of the paths in `allow`.",
};
const allowedFlows = {
  type: "array",
  items: path,
  minItems: 1,
  maxItems: 50,
  uniqueItems: true,
  description:
    "The flows `flowFrom` may choose. Each is checked like a flow named outright: it must exist, be startable, and not lead back here.",
};

/** A script or For each step's own retries and time limit, with a script's bounds. */
const stepOptions = {
  retries: {
    type: "object",
    description:
      "How often a failed run is tried again, for this step. Left out, the script's own. What it leaves out of `delaySeconds` and `backoff` is the script's too.",
    properties: {
      limit: {
        type: "integer",
        minimum: 0,
        maximum: 10,
        description: "How many more times a failed run is tried. 0 tries it once.",
      },
      delaySeconds: {
        type: "integer",
        minimum: 0,
        maximum: 3600,
        description: "How long to wait before a try, in seconds.",
      },
      backoff: { type: "boolean", description: "Whether the wait doubles with each try." },
    },
    required: ["limit"],
    additionalProperties: false,
  },
  timeoutSeconds: {
    type: "integer",
    minimum: 1,
    maximum: 3600,
    description:
      "How long a run may take, in seconds, before it is stopped and fails, for this step. Left out, the script's own.",
  },
};

export const flowKind: KindDefinition = {
  kind: "flow",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      description: aboutIt,
      direction: {
        enum: [...FLOW_DIRECTIONS],
        description:
          "Which way the flow is drawn: `vertical`, top to bottom, or `horizontal`, left to right. It changes nothing about how the flow runs. A flow without it is drawn horizontally.",
      },
      nodes: {
        type: "object",
        description:
          "The steps of the flow, by name. Each is of one type, and what it may say depends on it.",
        propertyNames: { pattern: nodeId, maxLength: 63 },
        minProperties: 1,
        maxProperties: 200,
        additionalProperties: {
          oneOf: [
            node(
              "trigger",
              {
                key: {
                  type: "string",
                  pattern: nodeId,
                  maxLength: 63,
                  description:
                    "What names this start for as long as the flow lives. A webhook's address, a form's address, a pause and the time it last fired follow the key when the step is renamed. Left out, the step's own name is the key.",
                },
                trigger: {
                  description: "How the flow starts, and what it is given.",
                  oneOf: [
                    node("manual", {
                      input: {
                        ...jsonSchema,
                        description:
                          "A JSON Schema the input must match when the flow is started by hand, from the API, by an agent or as a sub-flow.",
                      },
                    }),
                    node("webhook", {
                      ...webhookOptions,
                      body: {
                        ...jsonSchema,
                        description:
                          "A JSON Schema for the body of a request. It says what `trigger` holds, for the console and the checks, and with `input: request` it describes `trigger.body`. It does not refuse a request.",
                      },
                      tags: tagExpressions,
                      respond: {
                        enum: ["now", "flow"],
                        description:
                          "`now` answers 202 as soon as the flow has started, and is the default. " +
                          "`flow` holds the request open for up to 25 seconds, for a respond step to answer.",
                      },
                    }),
                    node(
                      "schedule",
                      {
                        cron: {
                          type: "string",
                          maxLength: 120,
                          description: "Five-field cron expression.",
                        },
                        timezone: {
                          type: "string",
                          maxLength: 64,
                          description: "IANA time zone. Default UTC.",
                        },
                        source: triggerSourceRef,
                        tags: tagExpressions,
                        overlap: {
                          enum: ["allow", "skip"],
                          description:
                            "`skip` passes over a time while the flow's last run from this trigger is still going, and is the default. `allow` starts it anyway.",
                        },
                      },
                      ["cron"],
                    ),
                    node(
                      "event",
                      {
                        event: { ...path, description: "The event to listen for." },
                        filter: {
                          ...expression,
                          description: "CEL over `event`. The flow starts only when it is true.",
                        },
                        tags: tagExpressions,
                      },
                      ["event"],
                    ),
                    node("form", formOptions, ["title", "fields"]),
                  ],
                },
              },
              ["trigger"],
            ),
            node(
              "script",
              {
                script: { ...path, description: "The script to run." },
                input: {
                  ...expression,
                  description: "One expression for the whole input of the script.",
                },
                inputs: {
                  type: "object",
                  propertyNames: { pattern: "^[A-Za-z_][A-Za-z0-9_]*$", maxLength: 63 },
                  additionalProperties: expression,
                  maxProperties: 50,
                  description: "An expression for each field of the script's input.",
                },
                with: {
                  ...grants,
                  description:
                    "What the script may reach in this step, beyond what it declares itself: a connection, a table or an event, as the script says it takes.",
                },
                ...stepOptions,
              },
              ["script"],
            ),
            node(
              "set",
              {
                values: {
                  type: "object",
                  additionalProperties: expression,
                  minProperties: 1,
                  maxProperties: 50,
                  description: "An expression for each value, by the name it is given.",
                },
              },
              ["values"],
            ),
            node(
              "branch",
              {
                cases: {
                  type: "array",
                  description:
                    "The ways the flow may go, tried in order. The flow leaves by the first whose `when` is true, or by `otherwise` when none is.",
                  minItems: 1,
                  maxItems: 20,
                  items: {
                    type: "object",
                    properties: {
                      name: {
                        type: "string",
                        pattern: nodeId,
                        maxLength: 63,
                        description: "What an edge names to leave by this case.",
                      },
                      when: {
                        ...expression,
                        description: "An expression that gives true when the flow goes this way.",
                      },
                    },
                    required: ["name", "when"],
                    additionalProperties: false,
                  },
                },
              },
              ["cases"],
            ),
            node("respond", {
              status: {
                type: "integer",
                minimum: 200,
                maximum: 599,
                description: "The status the request is answered with. Default 200.",
              },
              headers: {
                type: "object",
                propertyNames: { pattern: "^[A-Za-z0-9-]+$", maxLength: 100 },
                additionalProperties: expression,
                maxProperties: 20,
                description: "An expression for each header. Each must give text.",
              },
              body: {
                ...expression,
                description:
                  "An expression. An object or a list is sent as JSON, and text as it is.",
              },
            }),
            node(
              "foreach",
              {
                items: {
                  ...expression,
                  description: "An expression that gives the list to go through.",
                },
                script: { ...path, description: "The script to run for each item." },
                flow: { ...path, description: "The flow to run for each item." },
                flowFrom,
                allow: allowedFlows,
                input: {
                  ...expression,
                  description:
                    "An expression for what each run is given, worked out with `item` and `index`.",
                },
                concurrency: {
                  type: "integer",
                  minimum: 1,
                  maximum: 20,
                  description: "How many items run at once.",
                },
                continueOnError: {
                  type: "boolean",
                  description:
                    "Whether a failed item lets the others carry on. A failed item is then `{ error: { message } }` in the output, and the step succeeds.",
                },
                with: grants,
                retries: {
                  ...stepOptions.retries,
                  description:
                    "For a foreach that runs a script: how often each item's failed run is tried again. Left out, the script's own.",
                },
                timeoutSeconds: {
                  ...stepOptions.timeoutSeconds,
                  description:
                    "For a foreach that runs a script: how long each item's run may take, in seconds. Left out, the script's own.",
                },
              },
              ["items"],
            ),
            node("join", {}),
            node(
              "delay",
              {
                seconds: {
                  type: "integer",
                  minimum: 1,
                  maximum: DELAY_MAX_SECONDS,
                  description: "How long to wait, in seconds. Give this or `until`.",
                },
                until: {
                  ...expression,
                  description:
                    "An expression that gives the moment to wake at, a timestamp or text that is one. Give this or `seconds`.",
                },
              },
              [],
            ),
            node(
              "approval",
              {
                title: {
                  type: "string",
                  minLength: 1,
                  maxLength: 200,
                  description: "What is asked of the person who decides.",
                },
                detail: {
                  ...expression,
                  description: "An expression for the details shown beside the question.",
                },
                timeoutSeconds: {
                  type: "integer",
                  minimum: 1,
                  maximum: 2592000,
                  description:
                    "How long the approval waits for a decision, in seconds. Then it leaves by `timed_out`.",
                },
                approvers: {
                  type: "object",
                  description:
                    "Who may decide, beyond holding approval:write: a member of one of these groups, or one bound to one of these roles.",
                  properties: {
                    groups: {
                      type: "array",
                      maxItems: 20,
                      description: "Groups whose members may decide.",
                      items: { type: "string", minLength: 1, maxLength: 100 },
                    },
                    roles: {
                      type: "array",
                      maxItems: 20,
                      description: "Roles whose holders may decide.",
                      items: { type: "string", minLength: 1, maxLength: 100 },
                    },
                  },
                  additionalProperties: false,
                },
                surface: {
                  enum: ["workspace", "tenant"],
                  description:
                    "Where the approval is listed while it waits: in its workspace alone, or on the tenant's page as well. Left out, its workspace alone.",
                },
              },
              ["title"],
            ),
            node("subflow", {
              flow: { ...path, description: "The flow to run." },
              flowFrom,
              allow: allowedFlows,
              input: {
                ...expression,
                description: "An expression for the input the other flow is started with.",
              },
            }),
            node(
              "fail",
              {
                message: {
                  ...expression,
                  description: "An expression that gives the message the flow fails with.",
                },
              },
              ["message"],
            ),
          ],
        },
      },
      edges: {
        type: "array",
        maxItems: 1000,
        description:
          "Which step goes on to which. A step with no edge out is the end of that path.",
        items: {
          type: "object",
          properties: {
            from: { type: "string", pattern: nodeId, description: "The step it leaves." },
            to: { type: "string", pattern: nodeId, description: "The step it goes to." },
            output: {
              type: "string",
              pattern: nodeId,
              description:
                "For a branch: the case it leaves by, or `otherwise`. For an approval: `approved`, `refused` or `timed_out`, and an edge out of an approval must say which.",
            },
            error: {
              type: "boolean",
              description:
                "Taken when the step it leaves fails for real, and only then. A refusal or a timeout of an approval is not a failure: it has its own outcome.",
            },
          },
          required: ["from", "to"],
          additionalProperties: false,
        },
      },
      output: {
        ...jsonSchema,
        description:
          "A JSON Schema for what a run of the flow ends with: an object keyed by the names of its last steps, which is what a step that runs this flow as a sub-flow reads as its output. Without one, the console works it out from the last steps.",
      },
      // Last, so that in a file the logic comes first and where things sit on the canvas after it.
      layout: {
        type: "object",
        description:
          "Where each node sits in the editor, for a flow drawn in the console. It changes nothing about how the flow runs.",
        propertyNames: { pattern: nodeId, maxLength: 63 },
        maxProperties: 200,
        additionalProperties: {
          type: "object",
          properties: {
            x: { type: "integer", description: "Across, in pixels." },
            y: { type: "integer", description: "Down, in pixels." },
          },
          required: ["x", "y"],
          additionalProperties: false,
        },
      },
    },
    required: ["nodes", "edges"],
    additionalProperties: false,
  },
};

/** A connector every worker has, with what a connection to it is for. */
export interface BuiltinConnector {
  name: string;
  label: string;
  description: string;
  /** What a script is given when it asks for a connection of this connector (`ctx.connection`). */
  client: string;
}

/** The connectors every worker has, with their words. A connection names one of these, or a connector resource. */
export const BUILTIN_CONNECTOR_LIST: readonly BuiltinConnector[] = [
  {
    name: "http",
    label: "HTTP API",
    description:
      "Any API reached over HTTP. The connection holds the address and, as its secret, a credential that is sent as a bearer token, in a header or as HTTP Basic. A script can call only the connection's own address.",
    client: "`HttpClient`: `request(path, options)`, with the status, the headers and the body.",
  },
  {
    name: "smtp",
    label: "Mail server",
    description:
      "A mail server, to send messages through. The connection holds the server and the address mail is sent from, and its secret is the password.",
    client: "`SmtpClient`: `send(message)`, which gives the ID the server gave the message.",
  },
  {
    name: "oauth2",
    label: "API with OAuth 2.0",
    description:
      "An API a member authorizes once in the console. Volvel keeps the tokens and refreshes them, and a script is given the access token alone, never the refresh token or the client's secret.",
    client: "`HttpClient`, which sends the access token as a bearer token.",
  },
];

/** The names of the connectors every worker has. */
export const BUILTIN_CONNECTORS: readonly string[] = BUILTIN_CONNECTOR_LIST.map((one) => one.name);

const connectorName = {
  type: "string",
  pattern: PATH_PATTERN,
  maxLength: 255,
  description:
    "The connector: `http`, `smtp` or `oauth2`, which every worker has, or the path of a connector resource.",
};

export const connectorKind: KindDefinition = {
  kind: "connector",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      entry: {
        type: "string",
        description: "The name the connector is exported under in the bundle.",
      },
      description: aboutIt,
      configSchema: {
        ...jsonSchema,
        description:
          "A JSON Schema for a connection's configuration. A connection that uses this connector is checked against it when it is bound, and the console draws its form from it.",
      },
      source: sourceCode,
    },
    required: ["entry", "configSchema"],
    additionalProperties: false,
  },
};

export const TRIGGER_SOURCE_MODES = ["webhook", "poll"] as const;

export const triggerSourceKind: KindDefinition = {
  kind: "trigger_source",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      entry: {
        type: "string",
        description: "The name the source is exported under in the bundle.",
      },
      description: aboutIt,
      mode: {
        enum: [...TRIGGER_SOURCE_MODES],
        description:
          "`webhook`: it is handed each request to a webhook's address, and says whether to start anything and with what. " +
          "`poll`: it is run on a schedule with where it had got to, and gives back what is new.",
      },
      timeoutSeconds: {
        type: "integer",
        minimum: 1,
        maximum: 300,
        description: "How long a run of it may take, in seconds, before it is stopped.",
      },
      worker: {
        type: "string",
        pattern: "^[a-z0-9]+(-[a-z0-9]+)*$",
        maxLength: 40,
        description: "The worker pool it runs on. Without it, any worker of the default pool.",
      },
      uses: {
        type: "object",
        description: "What the source may read when it runs, as for a script.",
        properties: {
          connections: {
            type: "array",
            items: path,
            uniqueItems: true,
            description: "Connections it may use, by path.",
          },
          secrets: {
            type: "array",
            items: { type: "string", pattern: SECRET_NAME_PATTERN },
            uniqueItems: true,
            description: "Secrets of the workspace it may read, by name.",
          },
          variables: {
            type: "array",
            items: path,
            uniqueItems: true,
            description: "Variables it may read, by path.",
          },
        },
        additionalProperties: false,
      },
      source: sourceCode,
    },
    required: ["entry", "mode"],
    additionalProperties: false,
  },
};

export const connectionKind: KindDefinition = {
  kind: "connection",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      connector: connectorName,
      description: aboutIt,
    },
    required: ["connector"],
    additionalProperties: false,
  },
};

export const connectionGroupKind: KindDefinition = {
  kind: "connection_group",
  schemaVersion: 1,
  body: {
    type: "object",
    description:
      "A set of connections of one kind, whose members are added per workspace in the console with no deploy. A script picks a member by key when it runs.",
    properties: {
      connector: connectorName,
      description: aboutIt,
    },
    required: ["connector"],
    additionalProperties: false,
  },
};

export const variableKind: KindDefinition = {
  kind: "variable",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      description: aboutIt,
      default: {
        type: "string",
        maxLength: 65536,
        description: "Used in a workspace that has not set its own value.",
      },
    },
    additionalProperties: false,
  },
};

/** The kinds of value a saved query's parameter takes. */
export const QUERY_PARAMETER_TYPES = [
  "text",
  "integer",
  "number",
  "boolean",
  "date",
  "timestamp",
] as const;
export type QueryParameterType = (typeof QUERY_PARAMETER_TYPES)[number];

/**
 * Why a value does not fit a parameter of this type, in words that follow "must be", or
 * undefined when it does. The server and the console say the same thing.
 */
export function parameterMisfit(type: string, value: unknown): string | undefined {
  switch (type) {
    case "text":
      return typeof value === "string" ? undefined : "text";
    case "integer":
      return Number.isSafeInteger(value) ? undefined : "a whole number";
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? undefined : "a number";
    case "boolean":
      return typeof value === "boolean" ? undefined : "true or false";
    case "date":
      return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? undefined
        : "a date, such as 2026-01-31";
    case "timestamp":
      return typeof value === "string" && !Number.isNaN(Date.parse(value))
        ? undefined
        : "a date and time, such as 2026-01-31T09:30:00Z";
    default:
      return "something this parameter can hold";
  }
}

/**
 * A query kept by name: one SELECT over the workspace's tables, with the
 * parameters it takes. It is run by whoever may read it and the tables it
 * names, as themselves: each table's row policy applies to them.
 */
export const queryKind: KindDefinition = {
  kind: "query",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      description: aboutIt,
      sql: {
        type: "string",
        minLength: 1,
        maxLength: 20000,
        description:
          "One SELECT. A table is named by its path, in double quotes when it has a `/` or a `-`. A parameter is written $1, $2 and so on, in the order of `parameters`.",
      },
      parameters: {
        type: "array",
        maxItems: 20,
        description: "What the query is given each time it is run: `$1` is the first.",
        items: {
          type: "object",
          properties: {
            name: {
              type: "string",
              pattern: "^[a-z][a-z0-9_]*$",
              maxLength: 55,
              description: "What the parameter is called by whoever runs the query.",
            },
            type: {
              enum: [...QUERY_PARAMETER_TYPES],
              description: "What the parameter holds. A value that does not fit is refused.",
            },
            label: {
              type: "string",
              minLength: 1,
              maxLength: 100,
              description: "What the parameter is called where a person is asked for it.",
            },
            default: {
              description: "Used when the query is run without this parameter.",
            },
            required: {
              type: "boolean",
              description: "Whether the query cannot be run without it.",
            },
          },
          required: ["name", "type"],
          additionalProperties: false,
        },
      },
    },
    required: ["sql"],
    additionalProperties: false,
  },
};

export interface QueryParameter {
  name: string;
  type: QueryParameterType;
  label?: string;
  default?: unknown;
  required?: boolean;
}

/** The body of a `query` manifest, version 1. */
export interface QueryBody {
  description?: string;
  sql: string;
  parameters?: QueryParameter[];
}

export const COLUMN_TYPES = [
  "text",
  "integer",
  "number",
  "boolean",
  "timestamp",
  "date",
  "json",
  "uuid",
  "reference",
  "file",
  "enum",
  "enum_list",
] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

/**
 * The colors a value of an enum column can be given by name. Each is one
 * color, drawn as the value's background in a light theme and a dark one,
 * with black or white text over it, whichever is easier to read. Any other
 * color is given as `#rrggbb`.
 */
export const ENUM_COLORS = {
  gray: "#6b7280",
  red: "#dc2626",
  orange: "#ea580c",
  amber: "#d97706",
  green: "#16a34a",
  teal: "#0d9488",
  blue: "#2563eb",
  violet: "#7c3aed",
  pink: "#db2777",
} as const;

const enumValue = {
  type: "string",
  minLength: 1,
  maxLength: 100,
  // A value is one line of text with no comma, so that a list of them can be written as one.
  pattern: "^[^,\\n\\r]+$",
} as const;

/** Columns every table has. A definition cannot declare them. */
export const SYSTEM_COLUMNS = ["id", "created_at", "updated_at"] as const;

/** The name of a person's attribute that a row rule compares a column with. */
export const ROW_RULE_ATTRIBUTE_PATTERN = "^[a-z][a-z0-9_]{0,62}$";
const columnName = "^[a-z][a-z0-9_]*$";
/** A rule's column: one of the row's own, or a path through a reference, as `client.code`. */
const ruleColumn = "^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)*$";
const ruleColumnHelp =
  " A column of the row, or a column of the row a reference points to, written as the reference and that column: `client.code`. A path may follow a second reference of that row: `pet.client.code`.";

/**
 * Who may read and change a table's rows: a table's `policy`, and a model's `rules` for its derived
 * table. A table's rules hold at least one rule; a model's may hold none (#684): its table is then
 * read only by people with the all-rows permission.
 */
const policyOf = (fewestRules: 0 | 1) => ({
  description:
    "Who may read and change the rows of the table, beyond what a role gives. Left out, the rows are open to whoever the roles allow.",
  oneOf: [
    {
      type: "object",
      description: "Every row is open to whoever the roles allow.",
      properties: { type: { const: "open", description: "Always `open`." } },
      required: ["type"],
      additionalProperties: false,
    },
    {
      type: "object",
      description: "A person sees and changes only the rows that name them in a column.",
      properties: {
        type: { const: "owner", description: "Always `owner`." },
        column: {
          type: "string",
          pattern: columnName,
          description: "The column holding each row's owner.",
        },
      },
      required: ["type", "column"],
      additionalProperties: false,
    },
    {
      type: "object",
      description:
        "Rules that match a row's columns against the person asking. A person sees a row when any rule lets them, and changes it when a `write` or `all` rule does.",
      properties: {
        type: { const: "rules", description: "Always `rules`." },
        rules: {
          type: "array",
          description:
            fewestRules === 0
              ? "The rules, each saying who it lets in and what it lets them do. With none, only people with the all-rows permission see a row."
              : "The rules, each saying who it lets in and what it lets them do.",
          minItems: fewestRules,
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              allow: {
                enum: ["read", "write", "all"],
                description: "What the rule lets a person do with the rows it matches.",
              },
              when: {
                description: "Which rows, and which people, the rule matches.",
                oneOf: [
                  {
                    type: "object",
                    description: "Every person, for every row.",
                    properties: {
                      everyone: { const: true, description: "Always `true`." },
                    },
                    required: ["everyone"],
                    additionalProperties: false,
                  },
                  {
                    type: "object",
                    description: "A row whose column holds the person asking.",
                    properties: {
                      column: {
                        type: "string",
                        pattern: ruleColumn,
                        description: `The column the person is looked for in.${ruleColumnHelp}`,
                      },
                      is: { const: "principal", description: "Always `principal`." },
                    },
                    required: ["column", "is"],
                    additionalProperties: false,
                  },
                  {
                    type: "object",
                    description: "A row whose column holds a group the person is in.",
                    properties: {
                      column: {
                        type: "string",
                        pattern: ruleColumn,
                        description: `The column the person's groups are looked for in.${ruleColumnHelp}`,
                      },
                      in: { const: "groups", description: "Always `groups`." },
                    },
                    required: ["column", "in"],
                    additionalProperties: false,
                  },
                  {
                    type: "object",
                    description: "A row whose column equals an attribute of the person.",
                    properties: {
                      column: {
                        type: "string",
                        pattern: ruleColumn,
                        description: `The column that is compared.${ruleColumnHelp}`,
                      },
                      equals: {
                        type: "object",
                        description: "What the column is compared with.",
                        properties: {
                          attribute: {
                            type: "string",
                            pattern: ROW_RULE_ATTRIBUTE_PATTERN,
                            description: "The name of the attribute of the person.",
                          },
                        },
                        required: ["attribute"],
                        additionalProperties: false,
                      },
                    },
                    required: ["column", "equals"],
                    additionalProperties: false,
                  },
                ],
              },
            },
            required: ["allow", "when"],
            additionalProperties: false,
          },
        },
      },
      required: ["type", "rules"],
      additionalProperties: false,
    },
  ],
});
const tablePolicy = policyOf(1);
/**
 * Every policy a table's catalog may hold: a table's, and a model's for its derived table, which
 * may have no rules. What an import holds each table's stored policy to.
 */
export const storedTablePolicySchema = policyOf(0);

/** The indexes a table keeps: a table's, and a derived table's. */
const tableIndexes = {
  type: "array",
  maxItems: 20,
  description:
    "Indexes to keep, each a list of the columns it covers, to make a lookup by them fast.",
  items: {
    type: "array",
    items: { type: "string", pattern: columnName },
    minItems: 1,
    maxItems: 5,
  },
};

export const tableKind: KindDefinition = {
  kind: "table",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      description: aboutIt,
      columns: {
        type: "object",
        description:
          "The table's columns, by name. Every table also has `id`, `created_at` and `updated_at`.",
        propertyNames: { pattern: columnName, maxLength: 55 },
        minProperties: 1,
        maxProperties: 200,
        additionalProperties: {
          type: "object",
          properties: {
            type: { enum: [...COLUMN_TYPES], description: "What the column holds." },
            description: {
              type: "string",
              maxLength: 500,
              description:
                "What the column holds, in plain text. Shown on the column's heading and wherever a page of documentation names the column.",
            },
            required: { type: "boolean", description: "Whether a row must have a value." },
            unique: {
              type: "boolean",
              description: "Whether no two rows may hold the same value.",
            },
            default: {
              description:
                "Used for a row that gives no value, and for existing rows when the column is added.",
            },
            references: { ...path, description: "For a reference: the table it points to." },
            onDelete: {
              enum: ["restrict", "set_null", "cascade"],
              description:
                "For a reference: what happens to this row when the row it points to is deleted. `restrict` refuses the deletion, `set_null` empties the column, `cascade` deletes this row too. Left out, `restrict`. The database does the last two: a row it deletes or empties this way is not announced as a row change, only the row that was deleted is.",
            },
            values: {
              type: "array",
              minItems: 1,
              maxItems: 200,
              description:
                "For an enum or an enum_list: the values a row may hold, in the order they are offered. A sort by the column goes by the spelling of the value, not by this order.",
              items: {
                oneOf: [
                  enumValue,
                  {
                    type: "object",
                    properties: {
                      value: { ...enumValue, description: "What the row holds." },
                      label: {
                        type: "string",
                        minLength: 1,
                        maxLength: 100,
                        description: "What the value is called where people read it.",
                      },
                      color: {
                        type: "string",
                        pattern: `^(${Object.keys(ENUM_COLORS).join("|")}|#[0-9a-fA-F]{6})$`,
                        description: "A color by name, or as #rrggbb.",
                      },
                      renamedFrom: {
                        ...enumValue,
                        description:
                          "The value's previous spelling. Rows that hold it are rewritten.",
                      },
                    },
                    required: ["value"],
                    additionalProperties: false,
                  },
                ],
              },
            },
            renamedFrom: {
              type: "string",
              pattern: columnName,
              description: "The column's previous name. Its data is kept.",
            },
          },
          required: ["type"],
          additionalProperties: false,
        },
      },
      display: {
        type: "string",
        pattern: columnName,
        description:
          "The column that stands for a row where another table refers to it, in place of its ID.",
      },
      policy: tablePolicy,
      indexes: tableIndexes,
      renamedFrom: { ...path, description: "The table's previous path. Its data is kept." },
    },
    required: ["columns"],
    additionalProperties: false,
  },
};

/** How a model writes the rows its SELECT gives into its derived table. */
export const MODEL_WRITE_MODES = ["replace", "append", "merge", "history"] as const;
export type ModelWriteMode = (typeof MODEL_WRITE_MODES)[number];

/**
 * The columns the platform adds to a history model's derived table (decision 0020 §2): when a
 * version began and stopped being true, and whether it is the key's current one. A history model's
 * SELECT may not give them.
 */
export const HISTORY_COLUMNS = ["valid_from", "valid_to", "is_current"] as const;

/** What a full read of a history model does with a key it no longer gives (decision 0020 §6). */
export const HISTORY_GONE = ["close", "keep"] as const;

/** What starts a model's run, beside a person, the CLI or the API asking for one. */
export const MODEL_TRIGGER_TYPES = ["schedule", "manual", "inputs"] as const;

/**
 * The tests a model's run holds its rows to before they are kept: the four basic ones, and a rule
 * in SQL, a SELECT of the rows that break it (#629).
 */
export const MODEL_TEST_TYPES = [
  "not_null",
  "unique",
  "accepted_values",
  "references",
  "sql",
] as const;

/** The name a SQL test calls the rows the run is writing by (#629). */
export const MODEL_TEST_THIS = "this";

/** How many of the rows that broke a SQL test a run keeps to show (#629). */
export const MODEL_SQL_TEST_SAMPLE = 20;

/** The longest a SQL test's SELECT may be. */
export const MAX_MODEL_TEST_SQL_LENGTH = 10_000;

/** The defaults of an `inputs` trigger: how long its inputs are quiet, and the longest it waits. */
export const MODEL_INPUTS_QUIET_SECONDS = 60;
export const MODEL_INPUTS_LONGEST_WAIT_SECONDS = 600;

/**
 * How far below the highest value an incremental model reads again (decision 0019 §1): a duration
 * for a timestamp or a date (`2 days`, `6 hours`), a number for an integer.
 */
export const MODEL_LOOKBACK_PATTERN =
  "^(0|[1-9][0-9]{0,5}) (minute|minutes|hour|hours|day|days|week|weeks)$";

/** A lookback written as a duration, in its parts: `2 days` is 2 and `day`. */
export function lookbackParts(
  lookback: string,
): { amount: number; unit: "minute" | "hour" | "day" | "week" } | undefined {
  const found = new RegExp(MODEL_LOOKBACK_PATTERN).exec(lookback);
  if (!found) return undefined;
  return {
    amount: Number(found[1]),
    unit: (found[2] as string).replace(/s$/, "") as "minute" | "hour" | "day" | "week",
  };
}

/**
 * The grains a model's derived table is cut into (decision 0021 §1): a day, a week from Monday to
 * Sunday, or a calendar month, at midnight UTC, on the column its `incremental.by` names.
 */
export const MODEL_PARTITION_GRAINS = ["day", "week", "month"] as const;
export type ModelPartitionGrain = (typeof MODEL_PARTITION_GRAINS)[number];

/** How much of a partitioned model's table is kept (decision 0021 §7): `24 months`, `8 weeks`, `90 days`. */
export const MODEL_KEEP_PATTERN = "^([1-9][0-9]{0,3}) (day|days|week|weeks|month|months)$";

/** A `keep` in its parts: `24 months` is 24 and `month`. */
export function keepParts(
  keep: string,
): { amount: number; unit: "day" | "week" | "month" } | undefined {
  const found = new RegExp(MODEL_KEEP_PATTERN).exec(keep);
  if (!found) return undefined;
  return {
    amount: Number(found[1]),
    unit: (found[2] as string).replace(/s$/, "") as "day" | "week" | "month",
  };
}

/** The most SQL one model may hold, in characters: as much as a saved query. */
export const MAX_MODEL_SQL_LENGTH = 20000;

/** What a model is written in: one SELECT, or TypeScript that yields its rows (decision 0017). */
export const MODEL_LANGUAGES = ["sql", "typescript"] as const;
export type ModelLanguage = (typeof MODEL_LANGUAGES)[number];

/** A code model's run, when the model does not say: as long, as large and as many tries (decision 0017, 7). */
export const MODEL_CODE_DEFAULTS = {
  timeoutSeconds: 900,
  memoryMb: 512,
  retries: { limit: 0, delaySeconds: 30, backoff: true },
} as const;

/** The fields only a code model has: a SQL model's inputs and columns are its SELECT's. */
export const CODE_MODEL_FIELDS = [
  "entry",
  "output",
  "schemaSource",
  "reads",
  "uses",
  "worker",
  "timeoutSeconds",
  "memoryMb",
  "retries",
  "source",
] as const;

const modelColumn = { type: "string", pattern: columnName, maxLength: 55 };
/** A name in a data source, as Postgres takes it without quotes: a table's or a column's. */
const sourceName = { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_$]*$", maxLength: 63 };

/**
 * A model: one SELECT over the workspace's tables, and how its result is
 * written into the table it builds, its derived table (decisions 0012 and
 * 0013). The model and its derived table are one resource at one path:
 * `sales/daily.model.yaml` builds the table `sales/daily`. The models in one
 * folder are a pipeline, which may have a `folder.yaml` of its own
 * (`folderKind`, decisions 0027 and 0031).
 *
 * The derived table's columns are not written here: they are the columns the
 * SELECT gives, described by Postgres when the model is deployed. What this
 * says of a column is a note about it (`columns`), never its type.
 *
 * What the schema cannot say (a merge has a key, a name is one the SELECT
 * gives, the SQL is one SELECT over tables that are there, no cycle) is
 * checked by `checkModels` in `@volvel/sql`, the one validator the CLI, the
 * control plane and the console share.
 */
export const modelKind: KindDefinition = {
  kind: "model",
  schemaVersion: 1,
  body: {
    type: "object",
    description:
      "Where the rows of a table come from, and how they are written into it: its derived table, at the model's path. A SQL model is one SELECT over the workspace's tables, kept in a repository as `<path>.model.yaml` with the SQL as a block under `sql: |`. A code model is TypeScript that yields rows, run on the tenant's worker: `language: typescript` and its declared `output`, kept as `<path>.model.yaml` beside `<path>.model.ts`, or made with `defineModel` in code. An extract copies a data source's table, read by the tenant's worker: `extract: { source, table }`. A model has one of `sql`, code or `extract`.",
    properties: {
      description: aboutIt,
      language: {
        enum: [...MODEL_LANGUAGES],
        description:
          "What the model is written in. `sql`, the default, is one SELECT under `sql`. `typescript` is code that yields the rows, run on a worker, with the columns its `output` declares.",
      },
      sql: {
        type: "string",
        minLength: 1,
        maxLength: MAX_MODEL_SQL_LENGTH,
        description:
          "For a SQL model: one SELECT. Its columns are the derived table's, each named as it is to be called (`sum(amount) as total`). A table, or another model's derived table, is named by its path, in double quotes when it has a `/` or a `-`. It reads every row of what it names. In a file it is written as a block, `sql: |`, so that a problem is reported on its line.",
      },
      entry: {
        type: "string",
        description:
          "For a code model: the name its code is exported under in the bundle. The build writes it. A model kept as files has none written: its code is the `.ts` beside it.",
      },
      output: {
        ...jsonSchema,
        description:
          "For a code model: the JSON Schema of one row its code yields, an object whose properties are the derived table's columns, in their order. Written by the build from the `output` zod declares, or read from the code when it is saved in the console. Each property is a column: an integer, a number, a boolean, a string (a date-time, a date or a uuid by its `format`, else text), or json for an object, an array or a mix of types. Every column may be empty.",
      },
      schemaSource: {
        enum: ["code"],
        description:
          "Set when `output` was read from the code's own `output` export, which the console then shows and does not let be edited by hand.",
      },
      reads: {
        type: "array",
        items: path,
        uniqueItems: true,
        maxItems: 50,
        description:
          "For a code model: the tables and derived tables its code reads, by path. They are its inputs on the graph, so it runs after the models it reads, and an `inputs` trigger watches them. Its code may read only these.",
      },
      uses: {
        type: "object",
        description:
          "For a code model: the connections, secrets, variables and data sources its code may read at run time, as a script's. It never writes a table: its rows are what it yields.",
        properties: {
          connections: {
            type: "array",
            items: path,
            uniqueItems: true,
            description: "Connections the code may use, by path.",
          },
          connectionGroups: {
            type: "array",
            items: path,
            uniqueItems: true,
            description: "Connection groups the code may pick a member of at run time.",
          },
          secrets: {
            type: "array",
            items: { type: "string", pattern: SECRET_NAME_PATTERN },
            uniqueItems: true,
            description: "Secrets of the workspace the code may read, by name.",
          },
          variables: {
            type: "array",
            items: path,
            uniqueItems: true,
            description: "Variables the code may read, by path.",
          },
          sources: {
            type: "array",
            items: path,
            uniqueItems: true,
            description: "External data sources the code reads.",
          },
        },
        additionalProperties: false,
      },
      worker: {
        type: "string",
        pattern: "^[a-z0-9]+(-[a-z0-9]+)*$",
        maxLength: 40,
        description:
          "For a code model: the worker pool its code runs on, for code that must run in a particular place, such as inside a client's network. Without it, any worker of the default pool runs it.",
      },
      timeoutSeconds: {
        type: "integer",
        minimum: 1,
        maximum: 3600,
        description: `For a code model: how long its code may take, in seconds, before it is stopped and the run fails. Default ${MODEL_CODE_DEFAULTS.timeoutSeconds}.`,
      },
      memoryMb: {
        type: "integer",
        minimum: 64,
        maximum: 4096,
        description: `For a code model: the most memory its code may use, in MB. Default ${MODEL_CODE_DEFAULTS.memoryMb}. Past it, the run fails.`,
      },
      retries: {
        type: "object",
        description:
          "For a code model: how many more times its code is run when it fails, and how long between. A try runs the code again from nothing. Left out, a failure is not tried again.",
        properties: {
          limit: {
            type: "integer",
            minimum: 0,
            maximum: 10,
            description: "How many more times a failed run of the code is tried. 0 tries it once.",
          },
          delaySeconds: {
            type: "integer",
            minimum: 0,
            maximum: 3600,
            description: `How long to wait before a try, in seconds. Default ${MODEL_CODE_DEFAULTS.retries.delaySeconds}.`,
          },
          backoff: {
            type: "boolean",
            description: "Whether the wait doubles with each try. Default true.",
          },
        },
        required: ["limit"],
        additionalProperties: false,
      },
      source: sourceCode,
      writeMode: {
        enum: [...MODEL_WRITE_MODES],
        description:
          "How a run writes. `replace` puts the SELECT's rows in place of all the rows there were, `append` adds them to the rows there are, `merge` adds a row whose `mergeKey` is new and changes the row that has it, and `history` keeps each version of a key's row: when its values change, its current row is closed and a new one opened. Default `replace`.",
      },
      mergeKey: {
        type: "array",
        minItems: 1,
        maxItems: 5,
        uniqueItems: true,
        items: modelColumn,
        description:
          "For `merge` and `history`: the columns that say which row a row of the SELECT is. With `merge`, a row with the same values in them is changed, not added; with `history`, its current version is closed and a new one opened. Only `merge` and `history` take a key.",
      },
      history: {
        type: "object",
        description:
          "For `history`: how versions are kept. Volvel adds three columns to the table: `valid_from`, `valid_to` (empty while the version is current) and `is_current`. A reader that wants only what is true now adds `where is_current`.",
        properties: {
          at: {
            ...modelColumn,
            description:
              "A timestamp or date column the SELECT gives that says when a row's values changed: a new version is valid from it, and the version it closes is valid to it. Left out, the time of the run.",
          },
          track: {
            type: "array",
            minItems: 1,
            maxItems: 200,
            uniqueItems: true,
            items: modelColumn,
            description:
              "The columns whose change opens a new version. A change to another column is made in place on the current version. Left out, every column but the key, `at` and an incremental model's `by`.",
          },
          gone: {
            enum: [...HISTORY_GONE],
            description:
              "What a run that reads every row does with a key the SELECT no longer gives: `close` its current version (the default), or `keep` it current. A run that reads a window never closes a key for being absent.",
          },
        },
        additionalProperties: false,
      },
      incremental: {
        type: "object",
        description:
          "Read only new rows. A run reads the rows whose `by` is from the highest value the table holds, less `lookback`, up to when the run starts, and merges them, or with `replace` replaces the rows of that window. The first run, and a full refresh, read every row. Not with `append`.",
        properties: {
          by: {
            ...modelColumn,
            description:
              "The column the SELECT gives that says how new a row is: a timestamp, a date or an integer. An input's `updated_at` is given another name, as `o.updated_at as changed_at`. Volvel keeps an index on it.",
          },
          lookback: {
            oneOf: [
              { type: "string", pattern: MODEL_LOOKBACK_PATTERN },
              { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
            ],
            description:
              "How far below the highest value a run reads again, for rows that arrive late: a duration for a timestamp (`6 hours`, `2 days`), days for a date (`3 days`), a number for an integer. Default `1 day` for a timestamp or a date; an integer must say one.",
          },
        },
        required: ["by"],
        additionalProperties: false,
      },
      partition: {
        enum: [...MODEL_PARTITION_GRAINS],
        description:
          "Cut the derived table into partitions by `incremental.by`, which must be a date or a timestamp: a `day`, a `week` (Monday to Sunday) or a `month`, at midnight UTC. A run rewrites whole partitions, from the start of the one that holds the highest `by` less `lookback`, and a backfill runs one partition at a time. Volvel records each partition's last run. The table stays one table. Needs `incremental`, and `writeMode` `replace` or `merge`.",
      },
      keep: {
        type: "string",
        pattern: MODEL_KEEP_PATTERN,
        description:
          "With `partition`: keep only recent partitions, as `24 months`, `8 weeks` or `90 days`. Each run deletes the rows before the first day of the oldest partition kept. Taking it out deletes nothing more.",
      },
      columns: {
        type: "object",
        description:
          "Notes about the derived table's columns, by name. Each must be a column the SELECT gives. The columns themselves, and their types, are the SELECT's.",
        propertyNames: { pattern: columnName, maxLength: 55 },
        maxProperties: 200,
        additionalProperties: {
          type: "object",
          properties: {
            description: {
              type: "string",
              maxLength: 500,
              description:
                "What the column holds, in plain text. Shown on the column's heading and wherever a page of documentation names the column.",
            },
            references: {
              ...path,
              description:
                "For a `uuid` column: the table whose rows it holds the IDs of, so that pickers and labels show the row. When that row is deleted, the column is emptied. It may not name a derived table.",
            },
          },
          additionalProperties: false,
        },
      },
      display: {
        type: "string",
        pattern: columnName,
        description:
          "The column that stands for a row where it is shown in place of its ID. Left out, its `name`, else its `title`, else its first text column.",
      },
      rules: {
        ...policyOf(0),
        description:
          "Who may read the rows of the derived table, beyond what a role gives, in the shapes of a table's `policy`. Its rules allow `read`: only the model writes the table. `rules: []` lets only people with the all-rows permission see a row. Left out, the rows are open to whoever the roles allow, whatever the rules of the tables it reads.",
      },
      indexes: {
        ...tableIndexes,
        description:
          "Indexes to keep on the derived table, each a list of the columns it covers, to make a lookup by them fast. A merge's key has one of its own.",
      },
      triggers: {
        type: "array",
        maxItems: 10,
        description:
          "What starts a run, beside a person, the CLI or the API asking for one. A run of a model runs the models that read its table after it. Left out, the model runs only when asked.",
        items: {
          oneOf: [
            {
              type: "object",
              description: "At the times a cron expression gives.",
              properties: {
                type: { const: "schedule", description: "Always `schedule`." },
                cron: {
                  type: "string",
                  maxLength: 120,
                  description: "Five-field cron expression.",
                },
                timezone: {
                  type: "string",
                  maxLength: 64,
                  description: "IANA time zone. Default UTC.",
                },
              },
              required: ["type", "cron"],
              additionalProperties: false,
            },
            {
              type: "object",
              description:
                "Only when a person, the CLI or the API asks. Said to make plain that nothing else starts it.",
              properties: { type: { const: "manual", description: "Always `manual`." } },
              required: ["type"],
              additionalProperties: false,
            },
            {
              type: "object",
              description:
                "When a table it reads has changed, once the changes have stopped for a while, or have gone on for the longest it waits.",
              properties: {
                type: { const: "inputs", description: "Always `inputs`." },
                quietSeconds: {
                  type: "integer",
                  minimum: 0,
                  maximum: 86400,
                  description: `How long its inputs must have been unchanged before it runs, in seconds. Default ${MODEL_INPUTS_QUIET_SECONDS}.`,
                },
                longestWaitSeconds: {
                  type: "integer",
                  minimum: 1,
                  maximum: 86400,
                  description: `The longest it waits for its inputs to be quiet, in seconds. Past it, it runs. Default ${MODEL_INPUTS_LONGEST_WAIT_SECONDS}.`,
                },
              },
              required: ["type"],
              additionalProperties: false,
            },
          ],
        },
      },
      freshness: {
        type: "object",
        description:
          "How old the derived table may be. Past it since its last run that succeeded, the table is stale, and an alert is sent.",
        properties: {
          withinSeconds: {
            type: "integer",
            minimum: 60,
            maximum: 31536000,
            description: "The most time since its last run that succeeded, in seconds.",
          },
        },
        required: ["withinSeconds"],
        additionalProperties: false,
      },
      tests: {
        type: "array",
        maxItems: 50,
        description:
          "What the rows of every run must hold to. They are tested after the rows are written and before they are kept: a test that fails keeps the rows there were.",
        items: {
          oneOf: [
            {
              type: "object",
              description: "No row leaves the column empty.",
              properties: {
                type: { const: "not_null", description: "Always `not_null`." },
                column: { ...modelColumn, description: "The column." },
              },
              required: ["type", "column"],
              additionalProperties: false,
            },
            {
              type: "object",
              description: "No two rows hold the same values in the columns.",
              properties: {
                type: { const: "unique", description: "Always `unique`." },
                columns: {
                  type: "array",
                  minItems: 1,
                  maxItems: 5,
                  uniqueItems: true,
                  items: modelColumn,
                  description: "The column, or the columns taken together.",
                },
              },
              required: ["type", "columns"],
              additionalProperties: false,
            },
            {
              type: "object",
              description: "Every value in the column is one of a list. An empty one passes.",
              properties: {
                type: { const: "accepted_values", description: "Always `accepted_values`." },
                column: { ...modelColumn, description: "The column." },
                values: {
                  type: "array",
                  minItems: 1,
                  maxItems: 200,
                  uniqueItems: true,
                  items: { type: ["string", "number", "boolean"] },
                  description: "The values a row may hold.",
                },
              },
              required: ["type", "column", "values"],
              additionalProperties: false,
            },
            {
              type: "object",
              description:
                "Every value in the column is in a column of another table. An empty one passes.",
              properties: {
                type: { const: "references", description: "Always `references`." },
                column: { ...modelColumn, description: "The column." },
                table: {
                  ...path,
                  description: "The table, or the derived table, whose column holds the values.",
                },
                to: { ...modelColumn, description: "The column of that table. Default `id`." },
              },
              required: ["type", "column", "table"],
              additionalProperties: false,
            },
            {
              type: "object",
              description:
                "A rule in SQL: a SELECT of the rows that break it, from `this`, the rows the run is writing. It passes when it gives none.",
              properties: {
                type: { const: "sql", description: "Always `sql`." },
                name: {
                  type: "string",
                  pattern: "^[a-z][a-z0-9_]*$",
                  maxLength: 63,
                  description:
                    "Its name, unique among the model's tests: small letters, digits and `_`, as `completed_not_over_visits`.",
                },
                description: {
                  type: "string",
                  minLength: 1,
                  maxLength: 500,
                  description: "What the rule means, said on the run's page when it fails.",
                },
                sql: {
                  type: "string",
                  minLength: 1,
                  maxLength: MAX_MODEL_TEST_SQL_LENGTH,
                  description:
                    "One SELECT of the rows that break the rule. `this` names the rows the run is writing: every row for a replace, the rows added or changed for an append or a merge, and only the window's for an incremental or partitioned model. It may read the tables the model may read, by path. It is checked as a model's SQL is.",
                },
              },
              required: ["type", "name", "sql"],
              additionalProperties: false,
            },
          ],
        },
      },
      renamedFrom: {
        ...path,
        description:
          "The model's previous path. Its derived table and the rows it holds go with it.",
      },
      extract: {
        type: "object",
        description:
          "For an extract model: a table of a data source, copied into the derived table, so that SQL models can join it. A worker reads the source (decision 0018), and the deploy makes the derived table's columns from what a worker last read of the source table. An extract has no `sql`.",
        properties: {
          source: {
            ...path,
            description: "The data source, by path. It must be bound in the workspace.",
          },
          table: {
            ...sourceName,
            description:
              "The table of the source to copy, by its name in the schema the source is bound to: `visit`.",
          },
          columns: {
            type: "array",
            minItems: 1,
            maxItems: 200,
            uniqueItems: true,
            items: sourceName,
            description:
              "The source table's columns to copy, by their names there. Left out, every column a table's column can hold: a column of a type none can (`bytea`) is left out, and the deploy review says so.",
          },
          rename: {
            type: "object",
            propertyNames: sourceName,
            additionalProperties: modelColumn,
            maxProperties: 200,
            description:
              "A name in the derived table for a source column, by the source's name: `updated_at: changed_at`. `id`, `created_at` and `updated_at` are the derived table's own columns, so a source column with one of those names is given another here. Every other name of the model (`mergeKey`, `incremental.by`, tests, notes) is the derived table's.",
          },
          zones: {
            type: "object",
            propertyNames: sourceName,
            additionalProperties: { type: "string", minLength: 1, maxLength: 64 },
            maxProperties: 200,
            description:
              "The time zone a source column of times without a time zone (`timestamp`) is in, by the source's name: `seen_at: America/Los_Angeles`. Left out, such a column is read as UTC, and the deploy review says so.",
          },
        },
        required: ["source", "table"],
        additionalProperties: false,
      },
    },
    // `sql`, code or `extract`: which one, and the words when it is none or more than one, are
    // `checkModels`'s, so that the problem is said on the line of the file it is on.
    additionalProperties: false,
  },
};

/**
 * A folder's own file (decision 0031). A folder is a part of a path: the resource
 * `inventory/reorder` is in the folder `inventory`, and the folder is there because something is
 * in it. Its file is optional. It gives the folder a title, a description, an icon and an order,
 * for people to read in place of the path. It is kept in the folder as `folder.yaml`, and its
 * resource path is `<folder>/folder`: `inventory/folder.yaml` is the resource `inventory/folder`,
 * since the folder's own path is often another resource's (the table `inventory`). A folder of
 * pages only keeps it beside them, under the docs root (`pagesOnlyFolders`). A folder file over an empty folder is refused
 * at deploy. It replaces a pipeline's `pipeline.yaml` (decision 0027): a folder of models is a
 * pipeline, and its folder file says what the pipeline is.
 */
export const folderKind: KindDefinition = {
  kind: "folder",
  schemaVersion: 1,
  body: {
    type: "object",
    description:
      "What a folder is called and holds. A folder is a part of a path: `inventory/reorder` is in the folder `inventory`. Its optional file, `folder.yaml` in that folder, gives it a title (the file's `title`), a description, an icon and an order. The file's path is `<folder>/folder`, so no other resource's path can end in `folder`. A folder that holds only pages keeps its `folder.yaml` beside them, under the docs root: `docs/guide/folder.yaml`. A `folder.yaml` in a folder with nothing in it is refused, and so is one at the top of the workspace, which is not a folder. A folder of models is a pipeline, and its `folder.yaml` says what the pipeline is.",
    properties: {
      description: {
        ...aboutIt,
        description:
          'What the folder holds, in a sentence a person reads beside its title: "Stock levels at each clinic, and the orders that refill them." Plain text.',
      },
      icon: {
        type: "string",
        pattern: "^[a-z0-9][a-z0-9_-]*$",
        maxLength: 40,
        description:
          "The name of the icon shown beside the folder, as a folder of pages names one: `package`, `book-open`.",
      },
      order: {
        type: "array",
        maxItems: 500,
        items: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]*$", maxLength: 255 },
        description:
          "The order of what is in the folder, by name: a sub-folder by its name, and anything else by the last part of its path. What the list leaves out comes after it, by title, then by name. Without the list, the order is by title.",
      },
    },
    additionalProperties: false,
  },
};

/** One of a model's triggers. */
export type ModelTrigger =
  | { type: "schedule"; cron: string; timezone?: string }
  | { type: "manual" }
  | { type: "inputs"; quietSeconds?: number; longestWaitSeconds?: number };

/** One of a model's tests. */
export type ModelTest =
  | { type: "not_null"; column: string }
  | { type: "unique"; columns: string[] }
  | { type: "accepted_values"; column: string; values: (string | number | boolean)[] }
  | { type: "references"; column: string; table: string; to?: string }
  | { type: "sql"; name: string; description?: string; sql: string };

/** How a history model keeps versions (decision 0020 §1). */
export interface ModelHistory {
  /** A timestamp or date column of the SELECT that dates a change. Left out, the run's time. */
  at?: string;
  /** The columns whose change opens a version. Left out, every column but the key, `at` and `by`. */
  track?: string[];
  /** What a full read does with a key no longer given. Left out, `close`. */
  gone?: (typeof HISTORY_GONE)[number];
}

/** How an incremental model reads (decision 0019 §1). */
export interface ModelIncremental {
  /** A column the SELECT gives: a timestamp, a date or an integer. */
  by: string;
  /** A duration (`2 days`) for a timestamp or a date, a number for an integer. */
  lookback?: string | number;
}

/** The body of a `model` manifest, version 1. */
export interface ModelBody {
  description?: string;
  /** Left out, `sql`. */
  language?: ModelLanguage;
  /** A SQL model's SELECT. A code model and an extract have none. */
  sql?: string;
  /** A code model's export in the bundle. */
  entry?: string;
  /** A code model's row, as JSON Schema: its properties are the derived table's columns. */
  output?: Record<string, unknown>;
  schemaSource?: "code";
  /** The tables and derived tables a code model's code reads, by path. */
  reads?: string[];
  uses?: {
    connections?: string[];
    connectionGroups?: string[];
    secrets?: string[];
    variables?: string[];
    sources?: string[];
  };
  worker?: string;
  timeoutSeconds?: number;
  memoryMb?: number;
  retries?: { limit: number; delaySeconds?: number; backoff?: boolean };
  /** A code model written in the console: its TypeScript. */
  source?: { language: "typescript"; code: string };
  /** Left out, `replace`. */
  writeMode?: ModelWriteMode;
  /** For `merge` and `history` only. */
  mergeKey?: string[];
  /** For `history` only: how versions are kept (decision 0020). */
  history?: ModelHistory;
  /** Read only new rows: past the highest `by`, less `lookback` (decision 0019). */
  incremental?: ModelIncremental;
  /** Partitions of the derived table, on `incremental.by` (decision 0021). */
  partition?: ModelPartitionGrain;
  /** With `partition`: how much is kept, as `24 months` (decision 0021 §7). */
  keep?: string;
  columns?: Record<string, { description?: string; references?: string }>;
  display?: string;
  /** The derived table's row rules, in the shapes of a table's `policy`. */
  rules?: TablePolicy;
  indexes?: string[][];
  triggers?: ModelTrigger[];
  freshness?: { withinSeconds: number };
  tests?: ModelTest[];
  renamedFrom?: string;
  /** An extract model's source table (decision 0018). An extract has no `sql`. */
  extract?: ModelExtract;
}

/** An extract model's source table, and how its columns are copied (decision 0018). */
export interface ModelExtract {
  /** The data source, by path. */
  source: string;
  /** The table, in the schema the source is bound to. */
  table: string;
  /** The source columns copied, by their names there. Left out, all a column can hold. */
  columns?: string[];
  /** A derived table's name for a source column, by the source's name. */
  rename?: Record<string, string>;
  /** The time zone of a source column of times without a zone, by the source's name. UTC by default. */
  zones?: Record<string, string>;
}

/** Whether a model is an extract: its rows are a data source's table, read by a worker. */
export const isExtractModel = <T extends Pick<ModelBody, "extract">>(
  body: T,
): body is T & { extract: ModelExtract } => body.extract !== undefined;

export const dataSourceKind: KindDefinition = {
  kind: "data_source",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      connector: {
        enum: [...SOURCE_CONNECTOR_NAMES],
        description:
          "What kind of database it is: `postgres` (PostgreSQL), `mysql` (MySQL 8.4 and later) or `sqlserver` (SQL Server 2017 and later). Its binding in each workspace is checked against it. Volvel reads MySQL and SQL Server sources and never writes to them.",
      },
      worker: {
        type: "string",
        pattern: "^[a-z0-9]+(-[a-z0-9]+)*$",
        maxLength: 40,
        description:
          "The worker pool that reads this source for extract models, for a database only a worker in a particular place can reach, such as inside a client's network. Without it, a worker of the default pool; a workspace's binding may name another. Where the binding says only workers reach the source, every read of it (its tables, Test, its rows and scripts' `uses.sources`) is a task on a worker of this pool, and nothing writes to it. Otherwise apps, its pages and scripts' `uses.sources` reach it from the control plane.",
      },
      description: aboutIt,
    },
    required: ["connector"],
    additionalProperties: false,
  },
};

/**
 * The theme tokens a tenant or a workspace may set. The component kit's
 * stylesheet defines the same names, each as a CSS variable `--vx-<name>`.
 */
export const THEME_TOKENS = [
  "canvas",
  "surface",
  "sunken",
  "line",
  "ink",
  "ink-muted",
  "action",
  "action-ink",
  "action-soft",
  "attention",
  "attention-soft",
  "danger",
  "danger-soft",
  "success",
  "success-soft",
  "structure",
  "raised",
  "selected",
  "line-strong",
  "line-control",
  "ink-subtle",
  "code-bg",
  "focus",
  "radius-control",
  "radius-panel",
  "font",
  "font-code",
] as const;

/** What each theme token colors, sizes or sets. */
export const THEME_TOKEN_WORDS: Record<(typeof THEME_TOKENS)[number], string> = {
  canvas: "The color behind everything: the page's background.",
  surface: "The color of cards, panels and the body of a page.",
  sunken: "The color of what is set into a surface, such as a well or a field's background.",
  line: "The hairlines between things: dividers and the edges of a card.",
  ink: "The color of text.",
  "ink-muted": "The color of secondary text, such as a description under a heading.",
  action: "The color of the main button, of links and of what is chosen.",
  "action-ink": "The color of text on the `action` color.",
  "action-soft": "A pale tint of `action`, for a background that points at something chosen.",
  attention: "The color that asks to be noticed without being an error, such as a warning.",
  "attention-soft": "A pale tint of `attention`, for the background of a warning.",
  danger: "The color of an error and of what cannot be undone.",
  "danger-soft": "A pale tint of `danger`, for the background of an error.",
  success: "The color of what went well.",
  "success-soft": "A pale tint of `success`, for the background of a good result.",
  structure: "The color that gives a page its frame, such as the track behind a progress bar.",
  raised: "The color of what lies above the page, such as a menu or a dialog.",
  selected: "The background of a row or an item that is chosen.",
  "line-strong": "A stronger line, where an edge must be seen, such as under a heading.",
  "line-control":
    "The edge of a control such as an input, which must be seen against what is around it.",
  "ink-subtle": "The color of the faintest text that is still read, such as a hint.",
  "code-bg": "The background of code.",
  focus: "The ring drawn around what the keyboard is on.",
  "radius-control": "How round the corners of a button or a field are, as a length.",
  "radius-panel": "How round the corners of a card or a panel are, as a length.",
  font: "The typeface of text, as a list of fonts to try in order.",
  "font-code": "The typeface of code, as a list of fonts to try in order.",
};

/**
 * What a token's value may be made of: enough for a color, a length or a list
 * of fonts, and nothing that could end the declaration it is written into or
 * make a browser fetch something.
 */
export const THEME_VALUE_PATTERN = "^[A-Za-z0-9#(),.%\"' -]{1,200}$";
const FORBIDDEN_IN_THEME_VALUE = /url|image|expression|var\(|env\(|attr\(/i;

/** Whether a string is acceptable as a theme token's value. */
export function isThemeValue(value: unknown): value is string {
  return (
    typeof value === "string" &&
    new RegExp(THEME_VALUE_PATTERN).test(value) &&
    !FORBIDDEN_IN_THEME_VALUE.test(value)
  );
}

const themeValues = {
  type: "object",
  properties: Object.fromEntries(
    THEME_TOKENS.map((token) => [
      token,
      { type: "string", pattern: THEME_VALUE_PATTERN, description: THEME_TOKEN_WORDS[token] },
    ]),
  ),
  additionalProperties: false,
};

export const themeKind: KindDefinition = {
  kind: "theme",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      description: {
        type: "string",
        maxLength: 500,
        description: "What the theme is for, in plain text.",
      },
      tokens: { ...themeValues, description: "Values that replace the tenant's, by token name." },
      dark: { ...themeValues, description: "The same, for when the viewer prefers a dark scheme." },
    },
    additionalProperties: false,
  },
};

export const appKind: KindDefinition = {
  kind: "app",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      title: {
        type: "string",
        minLength: 1,
        maxLength: 100,
        description: "What the app is called where people choose it.",
      },
      description: aboutIt,
      entry: {
        type: "string",
        maxLength: 500,
        description: "The file, among the app's files in the bundle, that is the page itself.",
      },
      interface: {
        type: "string",
        pattern: PATH_PATTERN,
        maxLength: 255,
        description:
          "An interface of the workspace to serve as this app, in place of files of its own. " +
          "An app has an entry, an interface or docs, and only one of them.",
      },
      docs: {
        type: "string",
        pattern: PATH_PATTERN,
        maxLength: 255,
        description:
          "A top-level folder of the workspace's pages of documentation to serve as this app: " +
          "every page whose path is under it. Its `index` page is the home page, each folder " +
          "directly under it is a collection, and folders go as deep as they are written.",
      },
      feedback: {
        type: "object",
        description:
          "For an app that serves documentation: ask readers whether a page helped, and keep each " +
          "answer as a row of a table of the workspace's. The table has exactly the columns " +
          "`site_key` (text, the key of the site's app), `site` (text), `page` (text), `helpful` " +
          "(boolean), `version` (text) and `at` (timestamp). A reader answers once for each " +
          "page, and nothing about who they are is kept.",
        properties: {
          table: { ...path, description: "The table the answers are kept in." },
        },
        required: ["table"],
        additionalProperties: false,
      },
      published: {
        type: "boolean",
        description:
          "For an app that serves documentation: false stops serving it, and keeps its pages and " +
          "the app. It is served again once this is left out or true, from the next deploy. Default true.",
      },
      fallback: {
        type: "boolean",
        description:
          "Whether an address under the app that names no file answers with the entry page, " +
          "for apps that route in the browser. Default true.",
      },
      reads: {
        type: "array",
        maxItems: 100,
        uniqueItems: true,
        items: { type: "string", pattern: PATH_PATTERN, maxLength: 255 },
        description:
          "The tables the app's code reads, so that whoever shares it can see what it reaches. " +
          "It informs; the tables' policies and the app's bindings are what decide access.",
      },
    },
    required: ["title"],
    oneOf: [{ required: ["entry"] }, { required: ["interface"] }, { required: ["docs"] }],
    // Only documentation asks its readers whether it helped.
    dependentRequired: { feedback: ["docs"], published: ["docs"] },
    additionalProperties: false,
  },
};

/** Where a widget's view is, in the repository: a path that stays inside it. */
export const WIDGET_ENTRY_PATTERN = "^(?!.*\\.\\.)[A-Za-z0-9_@.-]+(/[A-Za-z0-9_@.-]+)*$";

const cellSize = (what: string) => ({
  type: "object",
  description: what,
  properties: {
    w: {
      type: "integer",
      minimum: 1,
      maximum: 12,
      description: "Columns wide, of the page's twelve.",
    },
    h: { type: "integer", minimum: 1, maximum: 40, description: "Rows high, of 40 pixels each." },
  },
  required: ["w", "h"],
  additionalProperties: false,
});

const rangeOf = (what: string) => ({
  type: "object",
  description: what,
  properties: {
    min: { type: "integer", minimum: 0, description: "The fewest." },
    max: { type: "integer", minimum: 0, description: "The most." },
  },
  required: ["min", "max"],
  additionalProperties: false,
});

/**
 * A widget a tenant wrote: what the page builder draws its inspector and "Add to page" from
 * (the same declaration the platform's own widgets make, decision 0005), and the file of its
 * view. The view runs in a sandboxed frame with no network; the definition is data.
 */
export const widgetKind: KindDefinition = {
  kind: "widget",
  schemaVersion: 1,
  body: {
    type: "object",
    properties: {
      type: {
        type: "string",
        pattern: "^x/[a-z][a-z0-9-]{0,40}$",
        description:
          "The widget's type, in the tenant's own namespace: `x/<name>`. The other namespaces are Volvel's. A resource's path is its type.",
      },
      version: {
        type: "string",
        pattern: "^\\d+\\.\\d+\\.\\d+$",
        description:
          "Semver. A page records the version it was placed with and keeps drawing that version until someone updates it. A version's files never change once deployed: change the widget, raise the version.",
      },
      title: { type: "string", minLength: 1, maxLength: 100, description: "What it is called." },
      description: {
        type: "string",
        minLength: 1,
        maxLength: 200,
        description: 'One line, said in "Add to page".',
      },
      category: {
        enum: [...WIDGET_CATEGORIES],
        description: 'The group "Add to page" lists it under.',
      },
      icon: {
        type: "string",
        minLength: 1,
        maxLength: 40,
        description:
          "The name of an icon from the kit's set. Any other name is drawn as a puzzle piece.",
      },
      surfaces: {
        type: "array",
        minItems: 1,
        uniqueItems: true,
        items: { enum: [...WIDGET_SURFACES], description: "`app` or `dashboard`." },
        description: "Where it may be put: an app's page, a dashboard.",
      },
      data: {
        type: "object",
        description:
          "What it reads, by input name: Volvel reads it under the viewer's permissions and gives it to the view.",
        additionalProperties: {
          type: "object",
          properties: {
            shape: {
              enum: [...WIDGET_DATA_SHAPES],
              description: "What it is given: `rows`, `summary`, `record` or `approvals`.",
            },
            label: {
              type: "string",
              maxLength: 100,
              description:
                'What the inspector calls it when there is more than one. Left out: "Source".',
            },
            required: {
              type: "boolean",
              description: "Whether the widget cannot be drawn without it. Default true.",
            },
            sources: {
              type: "array",
              items: { enum: [...WIDGET_SOURCE_KINDS], description: "Where it may come from." },
              description: "Where it may come from: a table, a query, SQL, approvals or figures.",
            },
            values: rangeOf("For a summary: how many values it may work out."),
            breakdowns: rangeOf("For a summary: how many ways it may be broken down."),
          },
          required: ["shape"],
          additionalProperties: false,
        },
      },
      dataHints: {
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          description: "One data input's controls, by `of` and `controls`.",
        },
        description: "The Data tab's controls for each input.",
      },
      config: {
        ...jsonSchema,
        description:
          "A JSON Schema (draft 2020-12) for the widget's settings, an object with `properties`, each with an `x-volvel` hint saying how the inspector draws it from the fixed set of controls.",
        properties: {
          type: { const: "object", description: "Always `object`." },
          properties: {
            type: "object",
            description: "Each setting by name: its JSON Schema with an `x-volvel` hint.",
          },
        },
        required: ["type", "properties"],
      },
      words: {
        type: "object",
        description:
          "What each setting is, by its path in `config`, where the schema does not say.",
        additionalProperties: { type: "string", description: "What the setting is." },
      },
      defaults: {
        type: "object",
        description: "What the widget is when it is added, before anyone changes it.",
      },
      events: {
        type: "object",
        description: "What can happen to the widget that an action may be attached to, by name.",
        additionalProperties: {
          type: "object",
          properties: {
            gives: {
              enum: [...WIDGET_EVENT_GIVES],
              description:
                "What it gives the action attached to it: a `record`, a `group` or `nothing`.",
            },
            label: {
              type: "string",
              minLength: 1,
              maxLength: 100,
              description: 'Said in the Actions tab: "When a row is clicked".',
            },
            payload: {
              ...jsonSchema,
              description:
                "A JSON Schema for what the frame sends with it. The host drops what does not fit.",
            },
          },
          required: ["gives", "label"],
          additionalProperties: false,
        },
      },
      layout: {
        type: "object",
        description: "Its size in the page's grid, and what it does on a phone.",
        properties: {
          min: cellSize("The smallest it may be made."),
          default: cellSize("The size it is added with."),
          max: cellSize("The largest it may be made."),
          phone: {
            enum: ["stack", "list", "hide"],
            description: "On a narrow screen: full width, drawn as a list, or not shown.",
          },
          frame: {
            enum: ["card", "none"],
            description:
              "Whether the page draws it on a card with its title (the default) or as it is.",
          },
        },
        required: ["min", "default"],
        additionalProperties: false,
      },
      entry: {
        type: "string",
        pattern: WIDGET_ENTRY_PATTERN,
        maxLength: 500,
        description:
          "The file in the repository that is the view: a module that draws it with `@volvel/widget-frame`. Built into one script at deploy.",
      },
    },
    required: [
      "type",
      "version",
      "title",
      "description",
      "category",
      "icon",
      "surfaces",
      "data",
      "config",
      "events",
      "layout",
      "entry",
    ],
    additionalProperties: false,
  },
};

/**
 * One page of documentation. Its body is its file, as it is: a few lines of
 * frontmatter, then Markdown. Nothing in it is code and nothing in it runs.
 * What it says is checked when it is deployed, together with the pages
 * around it, since a link is only right or wrong beside what it leads to.
 */
export const docKind: KindDefinition = {
  kind: "doc",
  schemaVersion: 1,
  body: {
    type: "object",
    description:
      "A page of documentation. Kept in a repository as a Markdown file, `<path>.md`, in a folder of pages, and not as YAML.",
    properties: {
      source: {
        type: "string",
        maxLength: MAX_SOURCE_LENGTH,
        description:
          "The page as its file holds it: its title and what else it says of itself between two lines of `---`, then its Markdown.",
      },
    },
    required: ["source"],
    additionalProperties: false,
  },
};

/** Every kind the platform ships, in the order a deploy applies them. */
export const platformKinds: KindDefinition[] = [
  roleKind,
  connectorKind,
  connectionKind,
  connectionGroupKind,
  variableKind,
  tableKind,
  // After the tables a model reads, and before the queries that may read the table it builds.
  modelKind,
  // Beside what is in it: nothing refers to it, and it refers to nothing.
  folderKind,
  queryKind,
  dataSourceKind,
  eventKind,
  scriptKind,
  triggerSourceKind,
  scheduleKind,
  triggerKind,
  flowKind,
  themeKind,
  widgetKind,
  interfaceKind,
  dashboardKind,
  docKind,
  appKind,
  bindingKind,
];

export function registerPlatformKinds(registry: KindRegistry): KindRegistry {
  for (const kind of platformKinds) registry.register(kind);
  return registry;
}
