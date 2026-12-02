/**
 * `ask_person` (#288, decision 0010, 3): when the assistant is not sure what the person meant, it
 * asks rather than guesses. The loop pauses on the question, as on a card, until the person
 * answers, and the answer is the call's result. It changes nothing, and is offered in both modes.
 */
import type { JSONValue } from "@volvel/assistant";
import type { AssistantTool, ToolSource } from "./tools.js";

export const ASK_PERSON = "ask_person";

/** The longest question, choice and answer. */
export const QUESTION_MAX = 500;
export const CHOICE_MAX = 100;
export const CHOICES_MAX = 6;
export const ANSWER_MAX = 2000;

/** What a question's card carries: the question, and the choices offered, if any. */
export interface Question {
  kind: "question";
  question: string;
  choices: string[];
}

/** The question a call asks, from its input, as its card draws it. */
export function questionOf(input: Record<string, unknown>): Question {
  const choices = Array.isArray(input.choices)
    ? input.choices.filter((one): one is string => typeof one === "string" && one.trim() !== "")
    : [];
  return {
    kind: "question",
    question: String(input.question ?? "").trim(),
    choices: [...new Set(choices.map((one) => one.trim()))].slice(0, CHOICES_MAX),
  };
}

/** What the model is told of the person's answer. */
export const answerResult = (answer: string): JSONValue => ({
  answer,
  said: "The person answered your question. Go on from their answer.",
});

/** What the model is told when the person went on without answering. */
export const SKIPPED_RESULT =
  "The person did not answer this question. Do not guess: go on only with what they said, or ask in other words if you must.";

const askPerson: AssistantTool = {
  name: ASK_PERSON,
  description:
    "Ask the person a question when you are not sure what they meant, rather than guess: which flow, which table, what a name should be, which of two ways. Give `choices` when the answer is one of a few. The person's answer is this call's result. Ask one thing at a time, and only what you need to go on.",
  effect: "ask",
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string", minLength: 1, maxLength: QUESTION_MAX },
      choices: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: CHOICE_MAX },
        maxItems: CHOICES_MAX,
        description:
          "The answers to offer, if the answer is one of a few. The person may still write their own.",
      },
    },
    required: ["question"],
    additionalProperties: false,
  },
  describe: (input) => {
    const question = questionOf(input);
    return { summary: question.question, diff: question as unknown as JSONValue };
  },
  // The loop never runs a question: it waits for the person, and their answer is the result.
  call: async (_input, options) => {
    const answer = (options?.proposal as { answer?: unknown } | undefined)?.answer;
    return answerResult(typeof answer === "string" ? answer : "");
  },
};

/** The question tool, to every person who may use the assistant, in or out of a workspace. */
export const askTools: ToolSource = async () => [askPerson];
