/**
 * Tasks: what one of the workspace's workers does for the platform, such as
 * reading a script's schema from its code, or trying a connection. The
 * console follows one until it ends.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "./api.ts";
import { useStreamConnected, useStreamEvents } from "./stream.ts";

/** How long a task may wait for a worker before the person is told why. */
const PATIENCE_MS = 20_000;

export interface TaskState {
  status: "queued" | "running" | "succeeded" | "failed";
  result: unknown;
  error: { message: string } | null;
}

/** What a task ends with when the server says it is not there, or not for this person to see. */
const GONE: TaskState = {
  status: "failed",
  result: null,
  error: { message: "The result cannot be found. Try again." },
};

/**
 * Follows a task until it ends: on the stream, or every two seconds while the
 * stream is down or the last read of the task failed (its end is said once on the
 * stream). `ended` is called once, with how it ended: as failed when its result cannot be found.
 */
export function useTaskEnd(
  root: string,
  taskId: string | undefined,
  ended: (task: TaskState) => void,
): { waiting: boolean; slow: boolean } {
  const [slow, setSlow] = useState(false);
  const streaming = useStreamConnected();
  const latest = useRef(ended);
  latest.current = ended;
  /** The task whose end was told: two reads at once can both see it. */
  const told = useRef<string>(undefined);
  const [missed, setMissed] = useState(false);
  /** The task followed now: an answer about another one, or after the page is left, is dropped. */
  const followed = useRef<string>(undefined);
  useEffect(() => {
    followed.current = taskId;
    return () => {
      followed.current = undefined;
    };
  }, [taskId]);
  const check = useCallback(async () => {
    if (!taskId || told.current === taskId) return;
    const task = await api
      .get<TaskState>(`${root}/tasks/${taskId}`)
      .catch((error) =>
        error instanceof ApiError && (error.status === 404 || error.status === 403)
          ? GONE
          : undefined,
      );
    if (followed.current !== taskId || told.current === taskId) return;
    setMissed(task === undefined);
    if (task?.status !== "succeeded" && task?.status !== "failed") return;
    told.current = taskId;
    latest.current(task);
  }, [root, taskId]);
  useEffect(() => {
    setSlow(false);
    if (!taskId) return;
    const patience = setTimeout(() => setSlow(true), PATIENCE_MS);
    return () => clearTimeout(patience);
  }, [taskId]);
  useEffect(() => {
    if (!taskId) return;
    void check();
    if (streaming && !missed) return;
    const poll = setInterval(() => void check(), 2000);
    return () => clearInterval(poll);
  }, [taskId, check, streaming, missed]);
  useStreamEvents(
    (event) => event.k === "task" && event.id === taskId,
    () => void check(),
  );
  return { waiting: taskId !== undefined, slow };
}
