/**
 * Optional account queue: a service of the user's own picks the LLM account for one review.
 * Robin asks once before the model work and reports once when it ends. Nothing here may fail
 * the review, and no log line carries the address, a raw error, a body, the key or a signature.
 */
import { createHmac } from "node:crypto";
import * as core from "@actions/core";
import type { UsageLedger } from "./usage-report";
import { readPackageVersion } from "./version";

export type LeaseOutcome = "completed" | "failed" | "cancelled" | "refused";
export interface LlmAccount { baseUrl: string; apiKey: string; model: string }
export interface AccountLease extends LlmAccount { id: string; account: string; reasoningEffort?: string }
export interface LeaseRequest { repository: string; prNumber: number; runId: string; runAttempt: string; command: "review" | "summary" }

/** One budget for the whole ask: both tries and reading the answer. */
const ASK_TIMEOUT_MS = 10_000;
const REPORT_TIMEOUT_MS = 5_000;
const CANCEL_ASK_WAIT_MS = 3_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
const ACCOUNT_NAME = /^\P{Cc}{1,128}$/u;
const MODEL_NAME = /^\P{Cc}{1,256}$/u;
const EFFORT_NAME = /^\P{Cc}{1,64}$/u;

interface ActiveLease { id: string; receivedAt: number; attemptsBefore: number }

export class AccountQueue {
  private isCancelled = false;
  private readonly exclude: string[] = [];
  private active?: ActiveLease;
  private asking?: Promise<AccountLease | undefined>;
  private reported: Promise<void> = Promise.resolve();

  constructor(
    private readonly address: string,
    private readonly signingKey: string,
    private readonly request: LeaseRequest,
    private readonly usage: UsageLedger
  ) {}

  get cancelled(): boolean {
    return this.isCancelled;
  }

  /** The leased account, or undefined when the configured inputs are to be used. */
  lease(): Promise<AccountLease | undefined> {
    if (this.isCancelled) return Promise.resolve(undefined);
    this.asking = this.ask();
    return this.asking;
  }

  /** Reports the end of the active lease once; without one, waits for a report already sent. */
  release(outcome: LeaseOutcome, httpStatus: number | null = null): Promise<void> {
    const lease = this.active;
    if (!lease) return this.reported;
    this.active = undefined;
    if (this.isCancelled) {
      outcome = "cancelled";
      httpStatus = null;
    }
    if (outcome === "refused") this.exclude.push(lease.id);
    this.reported = this.report(lease, outcome, httpStatus);
    return this.reported;
  }

  async cancel(): Promise<void> {
    this.isCancelled = true;
    if (this.asking) {
      // An ask in flight may be granting a lease right now.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.asking, new Promise((resolve) => { timer = setTimeout(resolve, CANCEL_ASK_WAIT_MS); })]);
      clearTimeout(timer);
    }
    await this.release("cancelled");
  }

  private async ask(): Promise<AccountLease | undefined> {
    if (/[?#]/.test(this.address) || !isHttpsUrl(this.address)) {
      return noLease("llm-queue-url must be an https URL without user info, query or fragment");
    }
    const body = JSON.stringify({
      version: 1,
      repository: this.request.repository,
      pr_number: this.request.prNumber,
      run_id: this.request.runId,
      run_attempt: this.request.runAttempt,
      command: this.request.command,
      robin_version: readPackageVersion() ?? "unknown",
      exclude: this.exclude,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ASK_TIMEOUT_MS);
    try {
      // One try includes reading a 200: a connection that breaks there is a network error too.
      const ask = async () => {
        const answer = await this.send("lease", body, controller.signal);
        return { status: answer.status, text: answer.status === 200 ? await answer.text() : "" };
      };
      let response = await ask().catch((error) => {
        if (controller.signal.aborted) throw error;
        return undefined;
      });
      if (!response || response.status >= 500) response = await ask();
      if (response.status === 204) return noLease("no account is free", core.info);
      if (response.status !== 200) return noLease(`HTTP ${response.status}`);
      const lease = this.readLease(response.text);
      if (!lease) return noLease("the answer did not match the protocol");
      this.active = { id: lease.id, receivedAt: Date.now(), attemptsBefore: this.usage.attemptCount };
      const effort = lease.reasoningEffort ? ` and reasoning effort "${lease.reasoningEffort}"` : "";
      core.info(`Account queue: running on account "${lease.account}" with model "${lease.model}"${effort}.`);
      return lease;
    } catch {
      return noLease(controller.signal.aborted ? `no answer within ${ASK_TIMEOUT_MS / 1000} s` : "network error");
    } finally {
      clearTimeout(timer);
      // Closes a body nobody read, which would otherwise keep the process alive.
      controller.abort();
    }
  }

  private readLease(text: string): AccountLease | undefined {
    let answer: Record<string, unknown>;
    try {
      answer = Object(JSON.parse(text));
    } catch {
      // The parse error can quote the body, so it is dropped.
      return undefined;
    }
    const { lease_id: id, account, model, api_key: apiKey, base_url: baseUrl, expires_at: expiresAt } = answer;
    const effort = answer.reasoning_effort ?? "";
    // Masked before any other check: an answer that is rejected still carried the key.
    if (typeof apiKey === "string" && apiKey) {
      core.setSecret(apiKey);
      this.usage.addSecret(apiKey);
    }
    if (
      typeof id !== "string" || !UUID.test(id) || this.exclude.includes(id) ||
      typeof account !== "string" || !ACCOUNT_NAME.test(account) ||
      typeof model !== "string" || !MODEL_NAME.test(model) || !model.trim() ||
      typeof apiKey !== "string" || !PRINTABLE_ASCII.test(apiKey) ||
      typeof baseUrl !== "string" || !PRINTABLE_ASCII.test(baseUrl) || !isHttpsUrl(baseUrl) ||
      typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt)) ||
      typeof effort !== "string" || (effort.trim() !== "" && !EFFORT_NAME.test(effort))
    ) return undefined;
    const reasoningEffort = effort.trim();
    return { id, account, model, apiKey, baseUrl, ...(reasoningEffort ? { reasoningEffort } : {}) };
  }

  private async report(lease: ActiveLease, outcome: LeaseOutcome, httpStatus: number | null): Promise<void> {
    const body = JSON.stringify({
      version: 1,
      lease_id: lease.id,
      outcome,
      http_status: httpStatus,
      usage: { ...this.usage.totalsSince(lease.attemptsBefore), duration_ms: Date.now() - lease.receivedAt },
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REPORT_TIMEOUT_MS);
    let failure: string | undefined;
    try {
      const response = await this.send("release", body, controller.signal);
      if (!response.ok) failure = `HTTP ${response.status}`;
    } catch {
      failure = controller.signal.aborted ? `no answer within ${REPORT_TIMEOUT_MS / 1000} s` : "network error";
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    if (failure) core.warning(`Account queue: could not report the end of the lease (${failure}, non-fatal).`);
  }

  private async send(call: "lease" | "release", body: string, signal: AbortSignal): Promise<Response> {
    const url = new URL(`${this.address.replace(/\/+$/, "")}/v1/${call}`);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", this.signingKey)
      .update(`${timestamp}\nPOST\n${url.pathname}\n${body}`)
      .digest("hex");
    return fetch(url.href, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-robin-timestamp": timestamp,
        "x-robin-signature": `v1=${signature}`,
      },
      body,
      redirect: "manual",
      signal,
    });
  }
}

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function noLease(reason: string, log: (message: string) => void = core.warning): undefined {
  log(`Account queue: ${reason}; using the configured LLM inputs.`);
  return undefined;
}
