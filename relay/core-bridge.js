"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_CONFIG_PATH = "fixtures/config/slice1.seed.json";
const DEFAULT_TARGETS_PATH = "fixtures/config/slice2.targets.json";

function readJson(cwd, filePath) {
  return JSON.parse(fs.readFileSync(path.resolve(cwd, filePath), "utf8"));
}

function alertGroupTitle(alert = {}) {
  return String(alert.match?.group_title || "").trim().toLowerCase();
}

function contextForAlert(config, alert, env = process.env) {
  const workspaceId = env.GROUPALERT_WORKSPACE_ID ||
    config.workspaces.find((workspace) => workspace.enabled)?.workspace_id;
  const title = alertGroupTitle(alert);
  const matchingGroup = title
    ? config.groups.find((group) => (
      group.enabled &&
      group.workspace_id === workspaceId &&
      group.group_name.trim().toLowerCase() === title
    ))
    : null;
  const groupId = env.GROUPALERT_GROUP_ID ||
    matchingGroup?.group_id ||
    config.groups.find((group) => group.enabled && group.workspace_id === workspaceId)?.group_id;
  if (!workspaceId || !groupId) throw new Error("core_bridge_context_missing");
  return { workspace_id: workspaceId, group_id: groupId };
}

function createDisabledBridge(error) {
  const disabledError = String(error?.message || error || "core_bridge_disabled");
  return {
    enabled: false,
    error: disabledError,
    snapshot() {
      return { enabled: false, error: disabledError };
    },
    async ingestLegacyAlert() {
      return { enabled: false, error: disabledError };
    },
    async close() {},
  };
}

function loadTsRuntime() {
  require("ts-node/register/transpile-only");
  return {
    core: require("../packages/core/src"),
    db: require("../packages/db/src"),
    observability: require("../packages/observability/src"),
  };
}

function createCoreBridge(options = {}) {
  if (String(process.env.GROUPALERT_CORE_BRIDGE || "on").toLowerCase() === "off") {
    return createDisabledBridge("core_bridge_disabled_by_env");
  }

  try {
    const cwd = options.cwd || path.resolve(__dirname, "..");
    const runtime = loadTsRuntime();
    const configPath = process.env.GROUPALERT_CORE_CONFIG_PATH || DEFAULT_CONFIG_PATH;
    const targetsPath = process.env.GROUPALERT_CORE_TARGETS_PATH || DEFAULT_TARGETS_PATH;
    const config = runtime.core.fixtureConfigSchema.parse(readJson(cwd, configPath));
    const deliveryTargets = runtime.core.deliveryTargetsSchema.parse(readJson(cwd, targetsPath));
    const databaseUrl = String(process.env.SIGNAL_DATABASE_URL || "").trim();
    const pgPool = databaseUrl ? runtime.db.createPool(databaseUrl) : null;
    const repository = pgPool
      ? new runtime.db.PgSignalRepository(pgPool)
      : new runtime.db.MemorySignalRepository({ ...config, deliveryTargets });
    const repositoryMode = pgPool ? "postgres" : "memory";
    const logger = new runtime.observability.MemoryLogger();
    const metrics = new runtime.observability.MetricsRegistry();
    const legacyDedupeResults = new Map();
    const legacyDedupeInFlight = new Map();
    const bridgeCounts = {
      observations: 0,
      alert_envelopes: 0,
      delivery_tasks: 0,
    };
    let repositoryReady = null;
    let runSequence = 0;
    let lastResult = null;

    function ensureRepositoryReady() {
      if (!repositoryReady) {
        repositoryReady = pgPool ? runtime.db.runMigrations(pgPool) : Promise.resolve();
      }
      return repositoryReady;
    }

    function acceptedObservationCount(counts) {
      return Math.max(
        0,
        Number(counts.observations_received || 0) -
          Number(counts.observations_rejected || 0) -
          Number(counts.observations_deduped || 0)
      );
    }

    function duplicateResultFor(legacyDedupeKey, observed, context, completed) {
      return {
        enabled: true,
        duplicate: true,
        dedupe_key: legacyDedupeKey,
        duplicate_of_fixture_run_id: completed?.fixture_run_id || null,
        observation_id: observed.observation_id,
        workspace_id: context.workspace_id,
        group_id: context.group_id,
        platform: observed.chat_identity.platform,
        rejected: [],
        envelopes_created: 0,
        delivery_tasks_inserted: 0,
        counts: {
          observations_received: 0,
          observations_rejected: 0,
          observations_degraded: 0,
          observations_deduped: 0,
          matches_created: 0,
          envelopes_created: 0,
        },
      };
    }

    async function performIngest(alert, observed, context, legacyDedupeKey) {
      await ensureRepositoryReady();
      const fixtureRunId = `relay_bridge_${Date.now().toString(36)}_${runSequence++}`;
      const observer = runtime.observability.createObserver(logger, metrics);
      const result = await runtime.core.runCorePipeline({
        fixture_run_id: fixtureRunId,
        config,
        messages: [observed],
        repository,
        observer,
      });
      const planned = runtime.core.planLeadDeliveryTasks(
        result.envelopes,
        deliveryTargets,
        fixtureRunId
      );
      let deliveryTasksInserted = 0;
      for (const task of planned) {
        const inserted = await repository.insertDeliveryTask(task);
        if (inserted.inserted) deliveryTasksInserted += 1;
      }
      lastResult = {
        enabled: true,
        duplicate: false,
        dedupe_key: legacyDedupeKey || null,
        fixture_run_id: fixtureRunId,
        observation_id: observed.observation_id,
        workspace_id: context.workspace_id,
        group_id: context.group_id,
        platform: observed.chat_identity.platform,
        rejected: result.rejected,
        envelopes_created: result.envelopes.length,
        delivery_tasks_inserted: deliveryTasksInserted,
        counts: result.fixture_run.counts,
      };
      bridgeCounts.observations += acceptedObservationCount(result.fixture_run.counts);
      bridgeCounts.alert_envelopes += result.envelopes.length;
      bridgeCounts.delivery_tasks += deliveryTasksInserted;
      return lastResult;
    }

    async function ingestLegacyAlert(alert) {
      const context = contextForAlert(config, alert);
      const observed = runtime.core.legacyRelayAlertToObservedMessage(alert, {
        ...context,
        source_instance_id: "relay_legacy_alert_bridge",
        observed_at: alert?.created_at,
      });
      const legacyDedupeKey = String(alert?.dedupe_key || "").trim();
      if (legacyDedupeKey) {
        const completed = legacyDedupeResults.get(legacyDedupeKey);
        if (completed) {
          lastResult = duplicateResultFor(legacyDedupeKey, observed, context, completed);
          return lastResult;
        }
        const pending = legacyDedupeInFlight.get(legacyDedupeKey);
        if (pending) {
          const completedPending = await pending;
          lastResult = duplicateResultFor(legacyDedupeKey, observed, context, completedPending);
          return lastResult;
        }
      }

      const pending = performIngest(alert, observed, context, legacyDedupeKey);
      if (legacyDedupeKey) legacyDedupeInFlight.set(legacyDedupeKey, pending);
      try {
        const completed = await pending;
        if (legacyDedupeKey) legacyDedupeResults.set(legacyDedupeKey, completed);
        return completed;
      } finally {
        if (legacyDedupeKey && legacyDedupeInFlight.get(legacyDedupeKey) === pending) {
          legacyDedupeInFlight.delete(legacyDedupeKey);
        }
      }
    }

    return {
      enabled: true,
      ingestLegacyAlert,
      async close() {
        if (repositoryReady) await repositoryReady.catch(() => undefined);
        if (pgPool) await pgPool.end();
      },
      snapshot() {
        return {
          enabled: true,
          config_path: configPath,
          targets_path: targetsPath,
          repository_mode: repositoryMode,
          database_configured: Boolean(databaseUrl),
          workspaces: config.workspaces.length,
          groups: config.groups.length,
          rules: config.rules.length,
          observations: bridgeCounts.observations,
          alert_envelopes: bridgeCounts.alert_envelopes,
          delivery_tasks: bridgeCounts.delivery_tasks,
          legacy_dedupe_keys: legacyDedupeResults.size,
          legacy_dedupe_in_flight: legacyDedupeInFlight.size,
          last_result: lastResult,
        };
      },
    };
  } catch (error) {
    return createDisabledBridge(error);
  }
}

module.exports = {
  createCoreBridge,
};
