#!/usr/bin/env node

/*
 * Offline smoke test for relay pairing.
 *
 * Starts relay/server.js on a temporary localhost port with dummy environment,
 * exercises the in-memory pairing flow, then shuts the child process down. It
 * does not use the live 8787 relay, a real Telegram bot token, or network
 * calls outside localhost.
 */

const assert = require("assert").strict;
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");

const SERVER = path.join(__dirname, "..", "server.js");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findOpenPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function httpJson(baseUrl, method, pathname, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const payload = body == null ? null : JSON.stringify(body);
    const request = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          ...(payload ? {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(payload),
          } : {}),
          ...headers,
        },
      },
      (response) => {
        let raw = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          raw += chunk;
        });
        response.on("end", () => {
          let json = {};
          try {
            json = raw ? JSON.parse(raw) : {};
          } catch (error) {
            error.message = `${error.message}\nraw response:\n${raw}`;
            reject(error);
            return;
          }
          resolve({ status: response.statusCode, json, raw });
        });
      }
    );
    request.on("error", reject);
    if (payload) request.write(payload);
    request.end();
  });
}

function authHeaders(session) {
  return {
    authorization: `Bearer ${session.session_token}`,
    "x-groupalert-install-id": session.install_id,
  };
}

function sampleAlert(id = "smoke") {
  return {
    dedupe_key: `telegram:#smoke:${id}`,
    alert_id: `alert_${id}`,
    created_at: "2026-05-24T12:00:00.000Z",
    match: {
      group_title: "Smoke Test",
      monitor_hash: "#smoke",
      matched_keyword: "price",
      text: "Smoke test price message",
      observed_at: "2026-05-24T12:00:00.000Z",
      payload: {
        message_id: id,
        public_message_link: "https://t.me/smoke/1",
      },
    },
  };
}

async function waitForHealth(child, baseUrl, output) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 5000) {
    if (child.exitCode != null) {
      throw new Error(`relay exited before health check\n${output()}`);
    }
    try {
      const response = await httpJson(baseUrl, "GET", "/health");
      if (response.status === 200 && response.json.ok) return response;
    } catch { }
    await sleep(100);
  }
  throw new Error(`relay did not become healthy\n${output()}`);
}

async function stopRelay(child) {
  if (child.exitCode != null) return;
  child.kill("SIGTERM");
  const stopped = await new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(false), 2000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve(true);
    });
  });
  if (!stopped) child.kill("SIGKILL");
}

async function withRelay(callback, extraEnv = {}) {
  const port = await findOpenPort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let stdout = "";
  let stderr = "";
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      GROUPALERT_RELAY_HOST: "127.0.0.1",
      GROUPALERT_RELAY_PORT: String(port),
      GROUPALERT_BOT_TOKEN: "",
      GROUPALERT_DEV_CHAT_ID: "",
      GROUPALERT_BOT_USERNAME: "GroupAlertSmokeBot",
      GROUPALERT_DISPLAY_TIME_ZONE: "Asia/Tbilisi",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  const output = () => [
    "stdout:",
    stdout.trim() || "(empty)",
    "stderr:",
    stderr.trim() || "(empty)",
  ].join("\n");

  try {
    await waitForHealth(child, baseUrl, output);
    await callback(baseUrl);
  } finally {
    await stopRelay(child);
  }
}

async function main() {
  await withRelay(async (baseUrl) => {
    const health = await httpJson(baseUrl, "GET", "/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.bot_configured, false);
    assert.equal(health.json.dev_chat_configured, false);
    assert.equal(health.json.bot_username_configured, true);
    assert.equal(health.json.telegram_webhook_configured, false);
    assert.equal(health.json.installs, 0);
    assert.equal(health.json.pending_pairing_nonces, 0);
    assert.equal(health.json.billing.billing_required, false);
    assert.equal(health.json.billing.plan.monthly_unit_amount, 400);
    assert.equal(health.json.billing.plan.annual_monthly_unit_amount, 199);
    assert.equal(health.json.billing.plan.annual_unit_amount, 2388);
    assert.equal(health.json.billing.plan.trial_period_days, 7);

    const billingConfig = await httpJson(baseUrl, "GET", "/billing/config");
    assert.equal(billingConfig.status, 200);
    assert.equal(billingConfig.json.billing_required, false);
    assert.equal(billingConfig.json.plan.monthly_unit_amount, 400);
    assert.equal(billingConfig.json.plan.annual_monthly_unit_amount, 199);
    assert.equal(billingConfig.json.plan.checkout_configured, false);

    const missingConnectionAuth = await httpJson(
      baseUrl,
      "GET",
      "/telegram/connection?install_id=ins_missing"
    );
    assert.equal(missingConnectionAuth.status, 401);
    assert.equal(missingConnectionAuth.json.error, "missing_install_auth");

    const missingPairingAuth = await httpJson(baseUrl, "POST", "/telegram/pairing", {});
    assert.equal(missingPairingAuth.status, 401);
    assert.equal(missingPairingAuth.json.error, "missing_install_auth");

    const session = await httpJson(baseUrl, "POST", "/session");
    assert.equal(session.status, 200);
    assert.match(session.json.install_id, /^ins_/);
    assert.match(session.json.session_token, /^gst_/);
    assert.equal(session.json.user_id, session.json.install_id);

    const disconnected = await httpJson(
      baseUrl,
      "GET",
      `/telegram/connection?install_id=${encodeURIComponent(session.json.install_id)}`,
      null,
      { authorization: `Bearer ${session.json.session_token}` }
    );
    assert.equal(disconnected.status, 200);
    assert.equal(disconnected.json.telegram.connected, false);
    assert.equal(disconnected.json.telegram.status, "disconnected");

    const beforeUnpairedAlertHealth = await httpJson(baseUrl, "GET", "/health");
    const unpairedAlert = await httpJson(
      baseUrl,
      "POST",
      "/alert",
      sampleAlert("unpaired"),
      authHeaders(session.json)
    );
    assert.equal(unpairedAlert.status, 409);
    assert.equal(unpairedAlert.json.error, "telegram_not_connected");
    const afterUnpairedAlertHealth = await httpJson(baseUrl, "GET", "/health");
    assert.equal(
      afterUnpairedAlertHealth.json.core_bridge.observations,
      beforeUnpairedAlertHealth.json.core_bridge.observations,
      "unpaired alert must not insert Core observations"
    );
    assert.equal(
      afterUnpairedAlertHealth.json.core_bridge.alert_envelopes,
      beforeUnpairedAlertHealth.json.core_bridge.alert_envelopes,
      "unpaired alert must not insert Core envelopes"
    );
    assert.equal(
      afterUnpairedAlertHealth.json.core_bridge.delivery_tasks,
      beforeUnpairedAlertHealth.json.core_bridge.delivery_tasks,
      "unpaired alert must not insert Core delivery tasks"
    );

    const invalidAuthAlert = await httpJson(
      baseUrl,
      "POST",
      "/alert",
      sampleAlert("invalid-auth"),
      {
        authorization: "Bearer wrong",
        "x-groupalert-install-id": session.json.install_id,
      }
    );
    assert.equal(invalidAuthAlert.status, 401);
    assert.equal(invalidAuthAlert.json.error, "invalid_install_auth");

    const pairing = await httpJson(
      baseUrl,
      "POST",
      "/telegram/pairing",
      {},
      authHeaders(session.json)
    );
    assert.equal(pairing.status, 200);
    assert.equal(pairing.json.ok, true);
    assert.equal(pairing.json.install_id, session.json.install_id);
    assert.match(pairing.json.nonce, /^[A-Za-z0-9_-]{20,}$/);
    assert.equal(pairing.json.start_command, `/start ${pairing.json.nonce}`);
    assert.equal(
      pairing.json.bot_start_url,
      `https://t.me/GroupAlertSmokeBot?start=${pairing.json.nonce}`
    );

    const invalidWebhook = await httpJson(baseUrl, "POST", "/telegram/webhook", {
      update_id: 1,
      message: {
        message_id: 1,
        from: { id: 555123 },
        chat: { id: 777999, type: "private" },
        text: "/start invalid_nonce_value_that_is_long_enough",
      },
    });
    assert.equal(invalidWebhook.status, 200);
    assert.equal(invalidWebhook.json.handled, false);
    assert.equal(invalidWebhook.json.error, "invalid_or_expired_nonce");

    const webhook = await httpJson(baseUrl, "POST", "/telegram/webhook", {
      update_id: 2,
      message: {
        message_id: 2,
        from: { id: 555123 },
        chat: { id: 777999, type: "private" },
        text: `/start ${pairing.json.nonce}`,
      },
    });
    assert.equal(webhook.status, 200);
    assert.equal(webhook.json.handled, true);
    assert.equal(webhook.json.telegram.connected, true);
    assert.equal(webhook.json.telegram.status, "connected");
    assert.equal(webhook.json.telegram.telegram_user_id, "555123");
    assert.equal(webhook.json.telegram.telegram_chat_id_tail, "7999");

    const connected = await httpJson(
      baseUrl,
      "GET",
      `/telegram/connection?install_id=${encodeURIComponent(session.json.install_id)}`,
      null,
      { authorization: `Bearer ${session.json.session_token}` }
    );
    assert.equal(connected.status, 200);
    assert.equal(connected.json.telegram.connected, true);
    assert.equal(connected.json.telegram.telegram_chat_id_tail, "7999");

    const chatTrialStatus = await httpJson(
      baseUrl,
      "GET",
      `/billing/status?install_id=${encodeURIComponent(session.json.install_id)}`,
      null,
      { authorization: `Bearer ${session.json.session_token}` }
    );
    assert.equal(chatTrialStatus.status, 200);
    assert.ok(chatTrialStatus.json.chat_trial, "connected install must expose a chat-keyed trial");
    assert.equal(chatTrialStatus.json.chat_trial.trial_active, true);
    assert.equal(chatTrialStatus.json.chat_trial.trial_days_remaining, 7);

    const reusedNonce = await httpJson(baseUrl, "POST", "/telegram/webhook", {
      update_id: 3,
      message: {
        message_id: 3,
        from: { id: 555123 },
        chat: { id: 777999, type: "private" },
        text: `/start ${pairing.json.nonce}`,
      },
    });
    assert.equal(reusedNonce.status, 200);
    assert.equal(reusedNonce.json.handled, false);

    const beforeNoBotAlertHealth = await httpJson(baseUrl, "GET", "/health");
    const pairedAlertWithoutBot = await httpJson(
      baseUrl,
      "POST",
      "/alert",
      sampleAlert("paired-no-bot"),
      authHeaders(session.json)
    );
    assert.equal(pairedAlertWithoutBot.status, 502);
    assert.equal(pairedAlertWithoutBot.json.error, "GROUPALERT_BOT_TOKEN_missing");
    const afterNoBotAlertHealth = await httpJson(baseUrl, "GET", "/health");
    assert.equal(
      afterNoBotAlertHealth.json.core_bridge.observations,
      beforeNoBotAlertHealth.json.core_bridge.observations,
      "failed Telegram send must not insert Core observations"
    );
    assert.equal(
      afterNoBotAlertHealth.json.core_bridge.alert_envelopes,
      beforeNoBotAlertHealth.json.core_bridge.alert_envelopes,
      "failed Telegram send must not insert Core envelopes"
    );
    assert.equal(
      afterNoBotAlertHealth.json.core_bridge.delivery_tasks,
      beforeNoBotAlertHealth.json.core_bridge.delivery_tasks,
      "failed Telegram send must not insert Core delivery tasks"
    );

    const finalHealth = await httpJson(baseUrl, "GET", "/health");
    assert.equal(finalHealth.status, 200);
    assert.equal(finalHealth.json.installs, 1);
    assert.equal(finalHealth.json.telegram_connections, 1);
    assert.equal(finalHealth.json.pending_pairing_nonces, 0);
  });

  await withRelay(async (baseUrl) => {
    const health = await httpJson(baseUrl, "GET", "/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.billing.billing_required, true);
    assert.equal(health.json.billing.plan.monthly_unit_amount, 400);
    assert.equal(health.json.billing.plan.annual_monthly_unit_amount, 199);
    assert.equal(health.json.billing.plan.annual_unit_amount, 2388);
    assert.equal(health.json.billing.plan.trial_period_days, 7);

    const session = await httpJson(baseUrl, "POST", "/session");
    assert.equal(session.status, 200);

    const inactiveStatus = await httpJson(
      baseUrl,
      "GET",
      `/billing/status?install_id=${encodeURIComponent(session.json.install_id)}`,
      null,
      { authorization: `Bearer ${session.json.session_token}` }
    );
    assert.equal(inactiveStatus.status, 200);
    assert.equal(inactiveStatus.json.entitlement.active, false);
    assert.equal(inactiveStatus.json.entitlement.status, "inactive");

    const blockedAlert = await httpJson(
      baseUrl,
      "POST",
      "/alert",
      sampleAlert("billing-blocked"),
      authHeaders(session.json)
    );
    // Connection is the first hard gate now, so an unconnected install is
    // blocked before billing is even consulted.
    assert.equal(blockedAlert.status, 409);
    assert.equal(blockedAlert.json.error, "telegram_not_connected");

    const checkoutWithoutStripe = await httpJson(
      baseUrl,
      "POST",
      "/billing/checkout",
      { install_id: session.json.install_id, plan: "monthly" },
      authHeaders(session.json)
    );
    assert.equal(checkoutWithoutStripe.status, 503);
    assert.equal(checkoutWithoutStripe.json.error, "stripe_not_configured");

    const checkoutWebhook = await httpJson(baseUrl, "POST", "/billing/webhook", {
      id: "evt_checkout_trial",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_groupalert",
          status: "complete",
          mode: "subscription",
          customer: "cus_test_groupalert",
          subscription: "sub_test_groupalert",
          client_reference_id: session.json.install_id,
          metadata: {
            install_id: session.json.install_id,
            user_id: session.json.user_id,
          },
        },
      },
    });
    assert.equal(checkoutWebhook.status, 200);
    assert.equal(checkoutWebhook.json.handled, true);
    assert.equal(checkoutWebhook.json.subscription.status, "trialing");

    const trialStatus = await httpJson(
      baseUrl,
      "GET",
      `/billing/status?install_id=${encodeURIComponent(session.json.install_id)}`,
      null,
      { authorization: `Bearer ${session.json.session_token}` }
    );
    assert.equal(trialStatus.status, 200);
    assert.equal(trialStatus.json.entitlement.active, true);
    assert.equal(trialStatus.json.entitlement.status, "trialing");

    const unpairedButPaidAlert = await httpJson(
      baseUrl,
      "POST",
      "/alert",
      sampleAlert("billing-trial-unpaired"),
      authHeaders(session.json)
    );
    assert.equal(unpairedButPaidAlert.status, 409);
    assert.equal(unpairedButPaidAlert.json.error, "telegram_not_connected");
  }, {
    GROUPALERT_BILLING_REQUIRED: "true",
    GROUPALERT_BILLING_ALLOW_UNSIGNED_WEBHOOKS: "true",
  });

  await withRelay(async (baseUrl) => {
    const health = await httpJson(baseUrl, "GET", "/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.bot_configured, true);
    assert.equal(health.json.bot_username_configured, true);
    assert.equal(health.json.telegram_webhook_configured, false);

    const session = await httpJson(baseUrl, "POST", "/session");
    assert.equal(session.status, 200);
    const blockedPairing = await httpJson(
      baseUrl,
      "POST",
      "/telegram/pairing",
      {},
      authHeaders(session.json)
    );
    assert.equal(blockedPairing.status, 503);
    assert.equal(blockedPairing.json.error, "telegram_webhook_url_missing");
  }, {
    GROUPALERT_BOT_TOKEN: "dummy-token-for-local-config-test",
    GROUPALERT_REQUIRE_TELEGRAM_WEBHOOK_URL: "true",
    GROUPALERT_TELEGRAM_WEBHOOK_URL: "",
  });

  const updatesFixtureFile = path.join(os.tmpdir(), `groupalert-telegram-updates-${Date.now()}.json`);
  try {
    await withRelay(async (baseUrl) => {
      const session = await httpJson(baseUrl, "POST", "/session");
      assert.equal(session.status, 200);
      const pairing = await httpJson(baseUrl, "POST", "/telegram/pairing", {}, authHeaders(session.json));
      assert.equal(pairing.status, 200);

      fs.writeFileSync(updatesFixtureFile, JSON.stringify({
        ok: true,
        result: [
          {
            update_id: 99001,
            message: {
              message_id: 44,
              from: { id: 555321, username: "local_poll_user", language_code: "en" },
              chat: { id: 321777, type: "private" },
              text: `/start ${pairing.json.nonce}`,
            },
          },
        ],
      }));

      const connected = await httpJson(
        baseUrl,
        "GET",
        `/telegram/connection?install_id=${encodeURIComponent(session.json.install_id)}`,
        null,
        { authorization: `Bearer ${session.json.session_token}` }
      );
      assert.equal(connected.status, 200);
      assert.equal(connected.json.telegram.connected, true);
      assert.equal(connected.json.telegram.telegram_username, "local_poll_user");

      const health = await httpJson(baseUrl, "GET", "/health");
      assert.equal(health.json.telegram_connections, 1);
      assert.equal(health.json.pending_pairing_nonces, 0);
    }, {
      GROUPALERT_BOT_TOKEN: "dummy-token-for-local-poll-test",
      GROUPALERT_TELEGRAM_GET_UPDATES_FIXTURE_FILE: updatesFixtureFile,
      GROUPALERT_TELEGRAM_WEBHOOK_URL: "",
    });
  } finally {
    try { fs.unlinkSync(updatesFixtureFile); } catch (_error) { /* ignore */ }
  }

  // Path B: state (session + connection + chat trial) survives a relay restart
  // when a state file is configured.
  const stateFile = path.join(os.tmpdir(), `groupalert-relay-state-${Date.now()}.json`);
  let persistedSession = null;
  try {
    await withRelay(async (baseUrl) => {
      const session = await httpJson(baseUrl, "POST", "/session");
      persistedSession = session.json;
      const pairing = await httpJson(baseUrl, "POST", "/telegram/pairing", {}, authHeaders(session.json));
      const webhook = await httpJson(baseUrl, "POST", "/telegram/webhook", {
        update_id: 10,
        message: { message_id: 10, from: { id: 42 }, chat: { id: 8675309, type: "private" }, text: `/start ${pairing.json.nonce}` },
      });
      assert.equal(webhook.json.telegram.connected, true);
    }, { GROUPALERT_RELAY_STATE_FILE: stateFile });

    // Fresh relay process, same state file: the session and connection persist.
    await withRelay(async (baseUrl) => {
      const reconnected = await httpJson(
        baseUrl,
        "GET",
        `/telegram/connection?install_id=${encodeURIComponent(persistedSession.install_id)}`,
        null,
        { authorization: `Bearer ${persistedSession.session_token}` }
      );
      assert.equal(reconnected.status, 200, "session must survive relay restart");
      assert.equal(reconnected.json.telegram.connected, true, "connection must survive relay restart");

      const trial = await httpJson(
        baseUrl,
        "GET",
        `/billing/status?install_id=${encodeURIComponent(persistedSession.install_id)}`,
        null,
        { authorization: `Bearer ${persistedSession.session_token}` }
      );
      assert.ok(trial.json.chat_trial, "chat trial must survive relay restart");
      assert.equal(trial.json.chat_trial.trial_active, true);
    }, { GROUPALERT_RELAY_STATE_FILE: stateFile });
  } finally {
    try { fs.unlinkSync(stateFile); } catch (_error) { /* ignore */ }
  }

  console.log("relay pairing smoke test: PASS");
}

main().catch((error) => {
  console.error(`relay pairing smoke test: ${error.stack || error.message || error}`);
  process.exit(1);
});
