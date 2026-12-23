// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GitPanel, RepositorySettings } from "./screens/Git.tsx";
import { GitSync } from "./screens/GitSync.tsx";
import { answer, show } from "./testing.tsx";

const root = "/tenants/t1/workspaces/w1";
const repository = {
  url: "https://git.example/acme.git",
  defaultBranch: "main",
  folder: "platform",
  paused: false,
};
let calls: { method: string; url: string; body: unknown }[];
let routes: Record<string, (body: unknown) => [number, unknown]>;

beforeEach(() => {
  calls = [];
  routes = {};
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url: address, body });
    const [status, answer] = routes[`${method} ${address}`]?.(body) ?? [404, { detail: "No mock" }];
    return new Response(answer === null ? null : JSON.stringify(answer), { status });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const sent = (method: string) => calls.filter((call) => call.method === method);

test("a repository is connected with a token, which is sent once and not kept on the page", async () => {
  let stored: object | null = null;
  routes["GET /api/v1/tenants/t1/git-repository"] = () => [200, { repository: stored }];
  routes["PUT /api/v1/tenants/t1/git-repository"] = () => {
    stored = repository;
    return [200, repository];
  };
  show(<RepositorySettings base="/tenants/t1" />);
  fireEvent.change(await screen.findByLabelText("Address"), { target: { value: repository.url } });
  fireEvent.change(screen.getByLabelText("Access token"), { target: { value: "tok-123" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await screen.findByText("Connected. The repository was reached with the token.");
  expect(sent("PUT")[0]?.body).toEqual({
    url: repository.url,
    defaultBranch: "main",
    folder: "platform",
    token: "tok-123",
  });
  // Once stored, the token is said to be there, and is never shown: it can only be replaced.
  expect(screen.queryByLabelText("Access token")).toBeNull();
  expect(screen.getByText("Stored encrypted. It is never shown.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Replace the access token" })).toBeTruthy();

  // Saving again without typing a token keeps the stored one.
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("PUT")).toHaveLength(2));
  expect(sent("PUT")[1]?.body).toEqual({
    url: repository.url,
    defaultBranch: "main",
    folder: "platform",
  });
});

test("a folder volvel.yaml names is shown as read-only, and says where it is set (D65)", async () => {
  const stored = {
    ...repository,
    folderInForce: "conf",
    folderFrom: "volvel.yaml",
    fileReadAt: "2026-11-22T10:00:00Z",
  };
  routes["GET /api/v1/tenants/t1/git-repository"] = () => [200, { repository: stored }];
  routes["PUT /api/v1/tenants/t1/git-repository"] = () => [200, stored];
  show(<RepositorySettings base="/tenants/t1" />);
  const field = (await screen.findByLabelText("Folder")) as HTMLInputElement;
  expect(field.value).toBe("conf");
  expect(field.readOnly).toBe(true);
  expect(screen.getByText(/Set in volvel\.yaml/)).toBeTruthy();
  // Saving keeps the setting as it was: the file's folder is not copied into it.
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("PUT")).toHaveLength(1));
  expect(sent("PUT")[0]?.body).toMatchObject({ folder: "platform" });
});

test("a folder is edited here until a volvel.yaml has been read, and says so", async () => {
  routes["GET /api/v1/tenants/t1/git-repository"] = () => [
    200,
    {
      repository: {
        ...repository,
        folderInForce: "platform",
        folderFrom: "setting",
        fileReadAt: null,
      },
    },
  ];
  show(<RepositorySettings base="/tenants/t1" />);
  const field = (await screen.findByLabelText("Folder")) as HTMLInputElement;
  expect(field.readOnly).toBe(false);
  expect(screen.getByText(/volvel\.yaml has not been read yet/)).toBeTruthy();
});

test("a refused token is said, and a paused sync is explained", async () => {
  routes["GET /api/v1/tenants/t1/git-repository"] = () => [
    200,
    { repository: { ...repository, paused: true } },
  ];
  routes["PUT /api/v1/tenants/t1/git-repository"] = () => [
    409,
    {
      status: 409,
      code: "repository_unreachable",
      detail: "The repository refused the access token.",
    },
  ];
  show(<RepositorySettings base="/tenants/t1" />);
  expect(
    (await screen.findByText("Sync is paused.")).closest("[role=status]")?.textContent,
  ).toContain("imported from another instance");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toContain("refused the access token");
});

test("a workspace with no repository, or no branch, is told what to do", async () => {
  routes[`GET /api/v1${root}/git`] = () => [200, { repository: null, branch: null, state: null }];
  const { unmount } = show(<GitPanel root={root} tenantLink="/t/t1" />);
  expect(
    (await screen.findByRole("link", { name: "Connect the tenant's repository" })).getAttribute(
      "href",
    ),
  ).toBe("/t/t1/repository");
  unmount();
  let branch: string | null = null;
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    { repository, branch, state: branch ? "never" : null, syncedCommit: null, lastError: null },
  ];
  routes[`PUT /api/v1${root}/git`] = (body) => {
    branch = (body as { branch: string }).branch;
    return [200, {}];
  };
  show(<GitPanel root={root} tenantLink="/t/t1" />);
  fireEvent.change(await screen.findByLabelText("Branch"), { target: { value: "console/dev" } });
  fireEvent.click(screen.getByRole("button", { name: "Follow this branch" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Follow this branch" })).toBeNull(),
  );
  expect(sent("PUT")[0]?.body).toEqual({ branch: "console/dev" });
});

const compare = (conflicts: boolean) => ({
  branch: "console/dev",
  exists: true,
  head: { commit: "abc1234def", message: "Tidy", author: "Ana", at: "2026-01-01T00:00:00Z" },
  syncedCommit: "abc1234def",
  ahead: 1,
  behind: 1,
  conflicts: conflicts ? 1 : 0,
  files: conflicts
    ? [
        {
          path: "orders/sync.script.yaml",
          resource: "orders/sync.script",
          here: true,
          branch: true,
          conflict: true,
          mine: "a: 1",
          theirs: "a: 2",
        },
      ]
    : [],
});

test("Git sync is where a push takes its message, and a followed branch brings no second set of controls", async () => {
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    {
      repository,
      branch: "console/dev",
      state: "ahead",
      syncedCommit: "abc1234def",
      updatedAt: null,
    },
  ];
  routes[`GET /api/v1${root}/git/compare`] = () => [200, compare(false)];
  routes[`POST /api/v1${root}/git/push`] = () => [200, { status: "done" }];
  show(<GitSync root={root} link="/t/t1/workspaces/w1" />);
  const message = (await screen.findByLabelText("Commit message")) as HTMLInputElement;
  expect(message.value).toBe("Deploy from the console");
  // One Push, and Push with drafts: the embedded panel adds none.
  expect(screen.getAllByRole("button", { name: /^Push/ })).toHaveLength(2);
  fireEvent.change(message, { target: { value: "Send large orders for approval" } });
  fireEvent.click(screen.getByRole("button", { name: /^Push 1 change/ }));
  await screen.findByText("Committed what is deployed here to the branch.");
  expect(sent("POST")[0]?.body).toEqual({ message: "Send large orders for approval" });
});

test("a pull stays disabled until every conflict is chosen, and none is chosen for you", async () => {
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    { repository, branch: "console/dev", state: "conflict", syncedCommit: "abc1234def" },
  ];
  routes[`GET /api/v1${root}/git/compare`] = () => [200, compare(true)];
  routes[`POST /api/v1${root}/git/pull`] = () => [
    200,
    { status: "done", state: "synced", conflicts: [], applied: ["orders/sync.script"] },
  ];
  show(<GitSync root={root} link="/t/t1/workspaces/w1" />);
  const pull = (await screen.findByRole("button", { name: /^Pull 1 change/ })) as HTMLButtonElement;
  expect(pull.disabled).toBe(true);
  expect(screen.getByRole("button", { name: "Keep workspace" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
  fireEvent.click(screen.getByRole("button", { name: "Take branch" }));
  await waitFor(() => expect(pull.disabled).toBe(false));
  fireEvent.click(pull);
  await screen.findByText("Deployed what changed on the branch.");
  expect(sent("POST")[0]?.body).toEqual({ resolutions: { "orders/sync.script": "theirs" } });
});

const prodRepository = { ...repository, releaseBranch: "release" };

test("production shows its release branch and its last result, not a form that follows a branch (REL-08)", async () => {
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    { repository: prodRepository, branch: null, state: null, syncedCommit: null },
  ];
  routes[`GET /api/v1${root}/git/operations`] = () => [
    200,
    {
      items: [
        {
          id: "o2",
          kind: "push",
          status: "failed",
          commit: null,
          message: "The remote refused the push.",
          detail: { release: "release/main" },
          createdAt: "2026-11-20T10:00:00Z",
        },
      ],
    },
  ];
  show(<GitSync root={root} link="/t/t1/workspaces/w1" production={{ slug: "main" }} />);
  expect(await screen.findByText("release/main")).toBeTruthy();
  expect(await screen.findByText(/failed .*The remote refused the push/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Follow this branch" })).toBeNull();
  expect(screen.queryByLabelText("Branch")).toBeNull();
});

test("a failed release commit is tried again from Git sync (REL-06)", async () => {
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    { repository: prodRepository, branch: null, state: null, syncedCommit: null },
  ];
  routes[`GET /api/v1${root}/git/operations`] = () => [200, { items: [] }];
  routes[`POST /api/v1${root}/git/release`] = () => [
    200,
    { status: "done", branch: "release/main" },
  ];
  show(<GitSync root={root} link="/t/t1/workspaces/w1" production={{ slug: "main" }} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Commit to the release branch again" }),
  );
  await screen.findByText("Committed what runs here to release/main.");
  expect(sent("POST")).toHaveLength(1);
});

test("a followed branch can be changed or let go (REL-09, D48)", async () => {
  let branch: string | null = "console/dev";
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    {
      repository,
      branch,
      state: branch ? "synced" : null,
      syncedCommit: null,
      updatedAt: null,
    },
  ];
  routes[`GET /api/v1${root}/git/compare`] = () => [
    200,
    { ...compare(false), ahead: 0, behind: 0 },
  ];
  routes[`PUT /api/v1${root}/git`] = (body) => {
    branch = (body as { branch: string }).branch;
    return [200, {}];
  };
  routes[`DELETE /api/v1${root}/git`] = () => {
    branch = null;
    return [200, {}];
  };
  show(<GitSync root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Change branch" }));
  const said = await answer("Follow it", "console/other");
  expect(said).toContain("Nothing on either branch is changed.");
  await waitFor(() => expect(sent("PUT")[0]?.body).toEqual({ branch: "console/other" }));
  fireEvent.click(await screen.findByRole("button", { name: "Stop following" }));
  await answer("Stop following");
  await waitFor(() => expect(sent("DELETE")).toHaveLength(1));
  // With no branch the form to follow one is back.
  expect(await screen.findByRole("button", { name: "Follow this branch" })).toBeTruthy();
});

test("a pull that stopped at what looks like a rename offers to delete those paths, and asks again with them (REL-10)", async () => {
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    { repository, branch: "console/dev", state: "behind", syncedCommit: "abc1234def" },
  ];
  routes[`GET /api/v1${root}/git/compare`] = () => [
    200,
    { ...compare(false), ahead: 0, behind: 1 },
  ];
  let asked = 0;
  routes[`POST /api/v1${root}/git/pull`] = () => {
    asked += 1;
    return asked === 1
      ? [
          200,
          {
            status: "failed",
            state: "error",
            conflicts: [],
            applied: [],
            suspected: ["orders/old"],
            problem: "What is on the branch cannot be deployed. The script orders/old has runs.",
          },
        ]
      : [200, { status: "done", state: "synced", conflicts: [], applied: ["orders/new"] }];
  };
  show(<GitSync root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: /^Pull 1 change/ }));
  await screen.findByText(/The script orders\/old has runs\./);
  fireEvent.click(await screen.findByRole("button", { name: "Delete them anyway" }));
  expect(await answer("Delete them and look again")).toContain("Delete orders/old");
  await screen.findByText("Deployed what changed on the branch.");
  expect(sent("POST").map((call) => call.body)).toEqual([{}, { allowDelete: ["orders/old"] }]);
});

test("a pull that would delete what the branch still holds asks in words of its own, and keeps what was allowed (#1113)", async () => {
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    { repository, branch: "console/dev", state: "synced", syncedCommit: "abc1234def" },
  ];
  routes[`GET /api/v1${root}/git/compare`] = () => [200, compare(false)];
  const stop = { status: "failed", state: "error", conflicts: [], applied: [] };
  routes[`POST /api/v1${root}/git/pull`] = (body) => {
    const allowed = (body as { allowDelete?: string[] }).allowDelete ?? [];
    if (!allowed.includes("orders/limit"))
      return [200, { ...stop, problem: "Still there.", suspected: ["orders/limit"], unread: true }];
    if (!allowed.includes("orders/old"))
      return [200, { ...stop, problem: "It has runs.", suspected: ["orders/old"] }];
    return [200, { status: "done", state: "synced", conflicts: [], applied: ["orders/new"] }];
  };
  show(<GitSync root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: /^Pull 1 change/ }));
  await screen.findByText("Still there.");
  fireEvent.click(await screen.findByRole("button", { name: "Delete them anyway" }));
  const asked = await answer("Delete and pull");
  expect(asked).toContain("Delete 1 resource in this workspace?");
  expect(asked).toContain("This deletes orders/limit. The files stay on the branch.");
  await screen.findByText("It has runs.");
  fireEvent.click(await screen.findByRole("button", { name: "Delete them anyway" }));
  expect(await answer("Delete them and look again")).toContain("Delete orders/old");
  await screen.findByText("Deployed what changed on the branch.");
  expect(sent("POST").map((call) => call.body)).toEqual([
    {},
    { allowDelete: ["orders/limit"] },
    { allowDelete: ["orders/limit", "orders/old"] },
  ]);
});

test("WLK-17h: the branch is shown as it is written, not in capitals", async () => {
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    { repository, branch: "console/dev", state: "synced", syncedCommit: "abc1234def" },
  ];
  routes[`GET /api/v1${root}/git/compare`] = () => [200, compare(false)];
  show(<GitSync root={root} link="/t/t1/workspaces/w1" />);
  const branch = await screen.findByText("console/dev", { selector: "span" });
  expect(branch.className).not.toContain("uppercase");
});

test("REL-MP3: the repository form has the user name, the release and access branches, and a check that reaches it again", async () => {
  const stored = {
    ...repository,
    releaseBranch: null,
    tenantBranch: "volvel/access",
    verifiedAt: "2026-11-20T10:00:00.000Z",
  };
  routes["GET /api/v1/tenants/t1/git-repository"] = () => [200, { repository: stored }];
  routes["PUT /api/v1/tenants/t1/git-repository"] = () => [200, stored];
  routes["POST /api/v1/tenants/t1/git-repository/check"] = () => [
    200,
    { ok: false, problem: "The repository refused the access token.", repository: stored },
  ];
  show(<RepositorySettings base="/tenants/t1" />);
  expect(((await screen.findByLabelText("Access branch")) as HTMLInputElement).value).toBe(
    "volvel/access",
  );
  fireEvent.change(screen.getByLabelText("Release branch"), { target: { value: "releases" } });
  fireEvent.change(screen.getByLabelText("User name"), { target: { value: "ci-bot" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("PUT")).toHaveLength(1));
  expect(sent("PUT")[0]?.body).toEqual({
    url: repository.url,
    defaultBranch: "main",
    folder: "platform",
    username: "ci-bot",
    releaseBranch: "releases",
  });
  fireEvent.click(screen.getByRole("button", { name: "Check the connection" }));
  expect((await screen.findByText(/refused the access token/)).textContent).toBeTruthy();
  expect(sent("POST")).toHaveLength(1);
});

test("REL-MP4: Git sync lists the workspace's pushes and pulls and every branch of the tenant", async () => {
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    { repository, branch: "console/dev", state: "synced", syncedCommit: "abc1234def" },
  ];
  routes[`GET /api/v1${root}/git/compare`] = () => [200, compare(false)];
  routes[`GET /api/v1${root}/git/operations`] = () => [
    200,
    {
      items: [
        {
          id: "o3",
          kind: "pull",
          status: "failed",
          commit: null,
          message: "The branch was not reachable.",
          detail: {},
          createdByType: "user",
          createdById: "u1",
          createdAt: "2026-11-21T10:00:00.000Z",
        },
        {
          id: "o2",
          kind: "push",
          status: "done",
          commit: "9f8e7d6c5b",
          message: "Deploy from the console",
          detail: {},
          createdByType: "user",
          createdById: "u1",
          createdAt: "2026-11-20T10:00:00.000Z",
        },
      ],
    },
  ];
  routes["GET /api/v1/tenants/t1/git-branches"] = () => [
    200,
    {
      items: [
        {
          workspaceId: "w1",
          workspace: "Dev",
          type: "dev",
          branch: "console/dev",
          mode: "follows",
          state: "synced",
          lastError: null,
        },
        {
          workspaceId: "w2",
          workspace: "Main",
          type: "production",
          branch: "release/main",
          mode: "release",
          state: null,
          lastError: null,
        },
      ],
    },
  ];
  show(<GitSync root={root} link="/t/t1/workspaces/w1" />);
  const history = await screen.findByRole("region", { name: "History" });
  await waitFor(() => expect(history.textContent).toContain("The branch was not reachable."));
  expect(history.textContent).toContain("9f8e7d6");
  const branches = await screen.findByRole("region", { name: "Branches" });
  await waitFor(() => expect(branches.textContent).toContain("release/main"));
  expect(branches.textContent).toContain("Dev");
  // A narrow screen wraps a workspace's name before it cuts it, and shows it whole as the tooltip (#845).
  const name = within(branches).getByText("Dev");
  expect(name.className).toContain("line-clamp-2");
  expect(name.getAttribute("title")).toBe("Dev");
});

test("Files that differ wraps a long path before it cuts it, and shows it whole as the tooltip (#845)", async () => {
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    { repository, branch: "console/dev", state: "ahead", syncedCommit: "abc1234def" },
  ];
  const path = "platform/clinic-reorder-thresholds-for-every-site/reorder-limit.variable.yaml";
  routes[`GET /api/v1${root}/git/compare`] = () => [
    200,
    {
      ...compare(false),
      files: [{ path, resource: null, here: true, branch: false, conflict: false }],
    },
  ];
  show(<GitSync root={root} link="/t/t1/workspaces/w1" />);
  const shown = await screen.findByText(path);
  expect(shown.className).toContain("line-clamp-2");
  expect(shown.className).not.toContain("truncate");
  expect(shown.getAttribute("title")).toBe(path);
});

test("a release branch whose history could not be read is not said to have no commit (#1055)", async () => {
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    { repository: prodRepository, branch: null, state: null, syncedCommit: null },
  ];
  routes[`GET /api/v1${root}/git/operations`] = () => [500, { detail: "It did not answer." }];
  show(<GitSync root={root} link="/t/t1/workspaces/w1" production={{ slug: "main" }} />);
  await screen.findByText(/Could not load the last commit to it/);
  expect(screen.queryByText(/Nothing has been committed to it yet/)).toBeNull();
});

test("a file that is on the branch and not read is not called removed, and says what to change (#1253)", async () => {
  routes[`GET /api/v1${root}/git`] = () => [
    200,
    { repository, branch: "console/dev", state: "behind", syncedCommit: "abc1234def" },
  ];
  const unreadAdvice = "The list ignore: in volvel.yaml on the branch names platform/stock.";
  const at = (conflict: boolean) => ({
    ...compare(false),
    unreadAdvice,
    files: [
      {
        path: "platform/stock/limit.variable.yaml",
        resource: "platform/stock/limit.variable",
        here: conflict,
        branch: true,
        conflict,
        change: "unread_there",
        ...(conflict ? { mine: "mine", theirs: null } : {}),
      },
    ],
  });
  routes[`GET /api/v1${root}/git/compare`] = () => [200, at(false)];
  const list = show(<GitSync root={root} link="/t/t1/workspaces/w1" />);
  expect(await screen.findByText("Not read there")).toBeTruthy();
  expect(screen.queryByText("Removed there")).toBeNull();
  expect(screen.getByText(/still on the branch/).textContent).toContain(
    `A pull asks before it deletes what the file holds. ${unreadAdvice} Then pull.`,
  );
  list.unmount();

  // Changed here too, the branch's side to choose from does not say that it is gone.
  routes[`GET /api/v1${root}/git/compare`] = () => [200, at(true)];
  show(<GitSync root={root} link="/t/t1/workspaces/w1" />);
  expect(await screen.findByText("(on the branch, but not read)")).toBeTruthy();
  expect(screen.queryByText("(removed)")).toBeNull();
  expect(screen.getByText(/still on the branch/)).toBeTruthy();
});
