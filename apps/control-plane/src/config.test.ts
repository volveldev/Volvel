import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { ConfigError, loadConfig } from "./config.js";
import { CONFIG_VARS, type ConfigVar } from "./config-vars.js";

const valid = {
  DATABASE_URL: "postgres://user:pass@db:5432/platform",
  S3_BUCKET: "platform",
  S3_ACCESS_KEY_ID: "key",
  S3_SECRET_ACCESS_KEY: "secret",
  PUBLIC_URL: "https://platform.example.com/",
  AUTH_SECRET: "a".repeat(32),
  MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
};

function problems(env: Record<string, string | undefined>) {
  try {
    loadConfig(env);
    return [];
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
}

describe("configuration", () => {
  test("a malformed OTEL_EXPORTER_OTLP_HEADERS is a problem, listed with the others (HOST-16)", () => {
    expect(problems({ ...valid, OTEL_EXPORTER_OTLP_HEADERS: "a=50%", PORT: "x" })).toEqual([
      "PORT must be a number from 1 to 65535.",
      "OTEL_EXPORTER_OTLP_HEADERS must be pairs like name=value, with a value percent-encoded (write a literal % as %25).",
    ]);
  });

  test("applies defaults", () => {
    expect(loadConfig(valid)).toEqual({
      databaseUrl: valid.DATABASE_URL,
      s3: {
        endpoint: undefined,
        region: "us-east-1",
        bucket: "platform",
        accessKeyId: "key",
        secretAccessKey: "secret",
        forcePathStyle: true,
      },
      host: "0.0.0.0",
      port: 8080,
      logLevel: "info",
      publicUrl: "https://platform.example.com",
      authSecret: "a".repeat(32),
      masterKey: Buffer.alloc(32, 7),
      bootstrapAdmin: undefined,
      managedWorkers: "process",
      workerHostToken: undefined,
      metricsWorkspaceLabels: true,
      metricsToken: undefined,
      telemetry: {
        endpoint: undefined,
        headers: {},
        serviceName: "volvel",
        traces: true,
        metrics: true,
        metricsIntervalMs: 60000,
      },
      managedWorkerUser: { uid: 10001, gid: 10001 },
      retention: {
        runsDays: 30,
        eventsDays: 30,
        refusalsDays: 7,
        auditDays: 400,
        figuresDays: 90,
        assistantDays: 90,
      },
      egressAllow: { networks: [], hosts: [] },
      trustedProxies: 1,
      authLimits: true,
      consoleDir: undefined,
      appsUrl: undefined,
      contentSecurityPolicy: "enforce",
      limits: {
        runSlots: undefined,
        runMemoryFloorMb: undefined,
        managedWorkersMax: undefined,
        databasePoolSize: 10,
        dataPoolSize: 10,
        dataTenantConnections: undefined,
        dataStatementTimeoutMs: 15_000,
        sqlStatementTimeoutMs: 15_000,
        modelPoolSize: 2,
        modelStatementTimeoutMs: 300_000,
        modelRowsMost: 1_000_000,
        backfillSlicesMost: 366,
        sourceSchemaReadHours: 6,
        modelTempFileLimitMb: 1024,
        modelRunsAtOnce: 2,
        modelRunsPerReplica: 2,
        landingSessionMbMost: 2048,
        landingPoolSize: 2,
        triggersPaused: false,
        scheduleBacklogLimit: 200,
        exportsAtOnce: 3,
        exportsPerTenant: 1,
        exportStallSeconds: 60,
        exportMaxMinutes: 30,
        assistantOff: false,
        assistantMaxSteps: 20,
        assistantAutoSteps: 25,
        assistantTurnSeconds: 300,
        assistantTrimAt: 40_000,
      },
    });
  });

  test("the operator may set how much runs at once, within bounds", () => {
    expect(
      loadConfig({ ...valid, RUN_SLOTS: "6", RUN_MEMORY_FLOOR_MB: "0", MANAGED_WORKERS_MAX: "20" })
        .limits,
    ).toMatchObject({ runSlots: 6, runMemoryFloorMb: 0, managedWorkersMax: 20 });
    expect(() => loadConfig({ ...valid, RUN_SLOTS: "0" })).toThrow(/RUN_SLOTS/);
    expect(() => loadConfig({ ...valid, MANAGED_WORKERS_MAX: "lots" })).toThrow(
      /MANAGED_WORKERS_MAX/,
    );
  });

  test("how many tenant exports are written at once, and for how long, are settings with bounds", () => {
    expect(
      loadConfig({
        ...valid,
        EXPORTS_AT_ONCE: "6",
        EXPORTS_PER_TENANT: "2",
        EXPORT_STALL_SECONDS: "300",
        EXPORT_MAX_MINUTES: "0",
      }).limits,
    ).toMatchObject({
      exportsAtOnce: 6,
      exportsPerTenant: 2,
      exportStallSeconds: 300,
      exportMaxMinutes: 0,
    });
    expect(() => loadConfig({ ...valid, EXPORTS_AT_ONCE: "0" })).toThrow(/EXPORTS_AT_ONCE/);
    expect(() => loadConfig({ ...valid, EXPORT_MAX_MINUTES: "soon" })).toThrow(
      /EXPORT_MAX_MINUTES/,
    );
  });

  test("the operator may let the instance reach some internal networks and hosts for tenants", () => {
    expect(loadConfig({ ...valid, EGRESS_ALLOW: "10.20.0.0/16,git.internal" }).egressAllow).toEqual(
      { networks: ["10.20.0.0/16"], hosts: ["git.internal"] },
    );
    expect(() => loadConfig({ ...valid, EGRESS_ALLOW: "10.0.0.0/99" })).toThrow(/EGRESS_ALLOW/);
  });

  test("history is kept 30, 30, 7 and 400 days unless the operator says otherwise, within bounds", () => {
    expect(
      loadConfig({ ...valid, RETENTION_RUNS_DAYS: "90", RETENTION_AUDIT_DAYS: "730" }).retention,
    ).toEqual({
      runsDays: 90,
      eventsDays: 30,
      refusalsDays: 7,
      auditDays: 730,
      figuresDays: 90,
      assistantDays: 90,
    });
    expect(() => loadConfig({ ...valid, RETENTION_AUDIT_DAYS: "30" })).toThrow(
      /RETENTION_AUDIT_DAYS must be a whole number of days from 90 to 3650/,
    );
    expect(() => loadConfig({ ...valid, RETENTION_RUNS_DAYS: "0" })).toThrow(/RETENTION_RUNS_DAYS/);
  });

  test("managed workers are started by a worker host, beside the control plane, or not at all", () => {
    const token = "t".repeat(32);
    expect(loadConfig({ ...valid, MANAGED_WORKERS: "true" }).managedWorkers).toBe("process");
    expect(loadConfig({ ...valid, MANAGED_WORKERS: "false" }).managedWorkers).toBe(false);
    expect(
      loadConfig({ ...valid, MANAGED_WORKERS: "host", WORKER_HOST_TOKEN: token }),
    ).toMatchObject({ managedWorkers: "host", workerHostToken: token });
    // The token means nothing without a host to present it.
    expect(loadConfig({ ...valid, WORKER_HOST_TOKEN: token }).workerHostToken).toBeUndefined();
    expect(problems({ ...valid, MANAGED_WORKERS: "host" })).toEqual([
      "MANAGED_WORKERS=host needs WORKER_HOST_TOKEN, of at least 32 characters.",
    ]);
    expect(problems({ ...valid, MANAGED_WORKERS: "yes" })).toEqual([
      "MANAGED_WORKERS must be host, process or false.",
    ]);
  });

  test("managed workers run as their own user unless the operator says otherwise", () => {
    expect(loadConfig({ ...valid, MANAGED_WORKER_UID: "2000" }).managedWorkerUser).toEqual({
      uid: 2000,
      gid: 10001,
    });
    expect(loadConfig({ ...valid, MANAGED_WORKER_USER: "same" }).managedWorkerUser).toBe("same");
    expect(() => loadConfig({ ...valid, MANAGED_WORKER_USER: "root" })).toThrow(
      /MANAGED_WORKER_USER must be own or same/,
    );
    expect(() => loadConfig({ ...valid, MANAGED_WORKER_UID: "-1" })).toThrow(
      /MANAGED_WORKER_UID must be a positive whole number/,
    );
  });

  test("reads every variable", () => {
    const config = loadConfig({
      ...valid,
      S3_ENDPOINT: "http://objectstore:8333",
      S3_REGION: "eu-west-1",
      S3_FORCE_PATH_STYLE: "false",
      HOST: "127.0.0.1",
      PORT: "9000",
      LOG_LEVEL: "debug",
    });
    expect(config.s3.endpoint).toBe("http://objectstore:8333");
    expect(config.s3.region).toBe("eu-west-1");
    expect(config.s3.forcePathStyle).toBe(false);
    expect(config.host).toBe("127.0.0.1");
    expect(config.port).toBe(9000);
    expect(config.logLevel).toBe("debug");
  });

  test("reports every missing value at once", () => {
    expect(problems({})).toEqual([
      "DATABASE_URL is required.",
      "PUBLIC_URL is required.",
      "AUTH_SECRET is required.",
      "MASTER_KEY is required.",
      "S3_BUCKET is required.",
      "S3_ACCESS_KEY_ID is required.",
      "S3_SECRET_ACCESS_KEY is required.",
    ]);
  });

  test("treats an empty value as missing", () => {
    expect(problems({ ...valid, S3_BUCKET: "  " })).toEqual(["S3_BUCKET is required."]);
  });

  test("checks the secrets and the bootstrap admin", () => {
    expect(
      problems({
        ...valid,
        AUTH_SECRET: "short",
        MASTER_KEY: "dG9vLXNob3J0",
        BOOTSTRAP_ADMIN_EMAIL: "Admin@Example.com",
      }),
    ).toEqual([
      "AUTH_SECRET must be at least 32 characters.",
      "MASTER_KEY must be 32 bytes, base64 encoded. Generate one with: openssl rand -base64 32",
      "BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD must be set together.",
    ]);
    expect(
      problems({
        ...valid,
        BOOTSTRAP_ADMIN_EMAIL: "a@example.com",
        BOOTSTRAP_ADMIN_PASSWORD: "short",
      }),
    ).toEqual(["BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters."]);
    const config = loadConfig({
      ...valid,
      BOOTSTRAP_ADMIN_EMAIL: "Admin@Example.com",
      BOOTSTRAP_ADMIN_PASSWORD: "a-long-password",
    });
    expect(config.bootstrapAdmin).toEqual({
      email: "admin@example.com",
      password: "a-long-password",
    });
  });

  test("reports malformed values", () => {
    expect(
      problems({
        ...valid,
        DATABASE_URL: "mysql://db/platform",
        S3_ENDPOINT: "objectstore:8333",
        S3_FORCE_PATH_STYLE: "yes",
        PORT: "80a",
        LOG_LEVEL: "loud",
      }),
    ).toEqual([
      "DATABASE_URL must be a URL starting with postgres: or postgresql://.",
      "S3_ENDPOINT must be a URL starting with http: or https://.",
      "S3_FORCE_PATH_STYLE must be true or false.",
      "PORT must be a number from 1 to 65535.",
      "LOG_LEVEL must be one of fatal, error, warn, info, debug, trace, silent.",
    ]);
  });
});

test("mail can be kept as files instead of sent, for development", () => {
  expect(loadConfig({ ...valid, MAIL_CAPTURE_DIR: "/tmp/mail" }).mailCaptureDir).toBe("/tmp/mail");
  expect(loadConfig(valid).mailCaptureDir).toBeUndefined();
});

test("#892 the console's content security policy is enforced unless the operator asks for reports only", () => {
  expect(loadConfig(valid).contentSecurityPolicy).toBe("enforce");
  expect(
    loadConfig({ ...valid, CONTENT_SECURITY_POLICY: "report-only" }).contentSecurityPolicy,
  ).toBe("report-only");
  expect(problems({ ...valid, CONTENT_SECURITY_POLICY: "off" })).toContain(
    "CONTENT_SECURITY_POLICY must be enforce or report-only.",
  );
});

test("the assistant's scripted provider is offered only when a folder of scripts is named", () => {
  expect(loadConfig({ ...valid, ASSISTANT_SCRIPTS_DIR: "/tmp/scripts" }).assistantScriptsDir).toBe(
    "/tmp/scripts",
  );
  expect(loadConfig(valid).assistantScriptsDir).toBeUndefined();
});

test("ASSISTANT_OFF turns the assistant off for every tenant, and is true or false", () => {
  expect(loadConfig({ ...valid, ASSISTANT_OFF: "true" }).limits.assistantOff).toBe(true);
  expect(loadConfig(valid).limits.assistantOff).toBe(false);
  expect(() => loadConfig({ ...valid, ASSISTANT_OFF: "yes" })).toThrow(
    /ASSISTANT_OFF must be true or false/,
  );
});

test("ASSISTANT_MAX_STEPS and ASSISTANT_TURN_SECONDS bound one reply, within bounds", () => {
  const set = loadConfig({
    ...valid,
    ASSISTANT_MAX_STEPS: "8",
    ASSISTANT_AUTO_STEPS: "12",
    ASSISTANT_TURN_SECONDS: "60",
  });
  expect(set.limits.assistantAutoSteps).toBe(12);
  expect(() => loadConfig({ ...valid, ASSISTANT_AUTO_STEPS: "201" })).toThrow(
    /ASSISTANT_AUTO_STEPS must be a whole number from 1 to 200/,
  );
  expect(set.limits.assistantMaxSteps).toBe(8);
  expect(set.limits.assistantTurnSeconds).toBe(60);
  expect(loadConfig({ ...valid, ASSISTANT_TRIM_AT: "20000" }).limits.assistantTrimAt).toBe(20_000);
  expect(() => loadConfig({ ...valid, ASSISTANT_TRIM_AT: "999" })).toThrow(
    /ASSISTANT_TRIM_AT must be a whole number from 1000 to 1000000/,
  );
  expect(() => loadConfig({ ...valid, ASSISTANT_MAX_STEPS: "0" })).toThrow(
    /ASSISTANT_MAX_STEPS must be a whole number from 1 to 200/,
  );
  expect(() => loadConfig({ ...valid, ASSISTANT_TURN_SECONDS: "5" })).toThrow(
    /ASSISTANT_TURN_SECONDS must be a whole number from 10 to 3600/,
  );
});

describe("the table of settings", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const loader = readFileSync(join(here, "config.ts"), "utf8");
  const sources = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? sources(join(folder, entry.name))
        : /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)
          ? [join(folder, entry.name)]
          : [],
    );

  test("every setting declared is one the loader reads, so the page lists nothing that does nothing", () => {
    for (const name of Object.keys(CONFIG_VARS)) {
      expect(loader.includes(`"${name}"`), name).toBe(true);
    }
  });

  test("every setting says what it is for, and a required one has no default", () => {
    for (const [name, setting] of Object.entries(CONFIG_VARS) as [string, ConfigVar][]) {
      expect(setting.description.length, name).toBeGreaterThan(10);
      if (setting.required) expect(setting.default, name).toBeUndefined();
    }
  });

  test("the environment is read in one place: nothing else reaches for a variable of its own", () => {
    const reaching = sources(here)
      // `main.ts` hands the environment to the loader. The supervisor copies a named few
      // of the machine's own variables, such as PATH, to the workers it starts: it reads
      // no setting.
      .filter((file) => !/(^|\/)(main|testing|kernel\/execution\/supervisor)\.ts$/.test(file))
      .filter((file) => /process\.env\b(?!\.NODE_ENV)/.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(here.length + 1));
    expect(reaching).toEqual([]);
  });

  test("the documentation's address is a web address, without its last slash", () => {
    expect(loadConfig({ ...valid, DOCS_URL: "https://docs.example.com/" }).docsUrl).toBe(
      "https://docs.example.com",
    );
    expect(loadConfig(valid).docsUrl).toBeUndefined();
    expect(problems({ ...valid, DOCS_URL: "docs.example.com" })).toEqual([
      "DOCS_URL must be a URL starting with http: or https://.",
    ]);
  });
});
