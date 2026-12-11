import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const HOOK_SCRIPT_PATH = path.resolve("media", "attention", "report-activity.ps1");
const PROCESS_TIMEOUT_MS = 10_000;
// The first cold powershell.exe spawn on Windows runners can take many seconds (#277).
const COLD_PROCESS_TIMEOUT_MS = 30_000;
const WARMUP_TIMEOUT_MS = 60_000;
const describeOnWindows = process.platform === "win32" ? describe : describe.skip;

/** Phase timestamps (ms since epoch) of the most recent runHook call, for failure diagnostics. */
const hookPhases: { spawnStart?: number; exit?: number } = {};

interface ScriptResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function runHook(
  payload: Readonly<Record<string, unknown>> | string | Buffer,
  environment: Readonly<Record<string, string | undefined>>,
  setupCommand?: string
): Promise<ScriptResult> {
  const childEnvironment: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(childEnvironment)) {
    if (["CLAUDE_WORKSPACES_STOP_REPLY_PORT", "CLAUDE_WORKSPACES_STOP_REPLY_TOKEN"].includes(name.toUpperCase())) {
      delete childEnvironment[name];
    }
  }
  for (const [name, value] of Object.entries(environment)) {
    if (value === undefined) {
      delete childEnvironment[name];
    } else {
      childEnvironment[name] = value;
    }
  }
  return new Promise<ScriptResult>((resolve, reject) => {
    hookPhases.spawnStart = Date.now();
    hookPhases.exit = undefined;
    const child = spawn("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      ...(setupCommand === undefined ? ["-File", HOOK_SCRIPT_PATH] : [
        "-Command", `${setupCommand}\n& $env:ATTENTION_TEST_HOOK_SCRIPT`
      ])
    ], {
      env: { ...childEnvironment, ATTENTION_TEST_HOOK_SCRIPT: HOOK_SCRIPT_PATH },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (stdout += chunk));
    child.stderr.on("data", (chunk: string) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (exitCode) => {
      hookPhases.exit = Date.now();
      // This provider startup diagnostic precedes the hook in sandboxed Windows hosts.
      const hookStderr = stderr.replace(/^Attempting to perform the InitializeDefaultDrives operation on the 'FileSystem' provider failed\.\r?\n/u, "");
      resolve({ exitCode, stdout, stderr: hookStderr });
    });
    child.stdin.end(typeof payload === "string" || Buffer.isBuffer(payload) ? payload : JSON.stringify(payload));
  });
}

/** Locks the real publication file at encoding construction, before the writer opens it. */
function lockSignalFile(releaseOnRetry: boolean): string {
  return `
function New-Object {
    [CmdletBinding()]
    param([string] $TypeName, [object[]] $ArgumentList)
    if ($TypeName -eq 'System.Text.UTF8Encoding') {
        $script:publicationJson = (Get-Variable -Name signalJson -Scope 1).Value
        $publicationPath = (Get-Variable -Name temporaryPath -Scope 1).Value
        $script:publicationFileLock = [System.IO.File]::Open($publicationPath,
            [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::None)
    }
    Microsoft.PowerShell.Utility\\New-Object -TypeName $TypeName -ArgumentList $ArgumentList
}
function Start-Sleep {
    [CmdletBinding()]
    param([int] $Milliseconds)
    [System.IO.File]::WriteAllText($env:ATTENTION_TEST_RETRY_MARKER, $script:publicationJson)
    ${releaseOnRetry ? "$script:publicationFileLock.Dispose()" : "# Keep the lock through every retry."}
    Microsoft.PowerShell.Utility\\Start-Sleep -Milliseconds $Milliseconds
}
`;
}


const nativeReplySession = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function relayEnvironment(channel: string): Record<string, string> {
  return {
    CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel,
    CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1",
    CLAUDE_WORKSPACES_STOP_REPLY_PORT: "62001",
    CLAUDE_WORKSPACES_STOP_REPLY_TOKEN: "b".repeat(64),
    ATTENTION_TEST_RELAY_MARKER: path.join(channel, "relay.json")
  };
}

/** Replace only the HTTP client. Construct the real bounded request without opening a socket. */
const mockStopClient = String.raw`
function New-Object {
    [CmdletBinding()]
    param([string] $TypeName, [object[]] $ArgumentList)
    if ($TypeName -ne 'System.Net.Http.HttpClient') {
        Microsoft.PowerShell.Utility\New-Object -TypeName $TypeName -ArgumentList $ArgumentList
        return
    }
    $client = [pscustomobject]@{ Handler = $ArgumentList[0]; Timeout = [TimeSpan]::Zero }
    Add-Member -InputObject $client -MemberType ScriptMethod -Name SendAsync -Value {
        param($Request, $Completion)
        $observed = [ordered]@{
            method = $Request.Method.Method
            uri = $Request.RequestUri.AbsoluteUri
            authorizationMatchesFixture = $Request.Headers.Authorization.Scheme -ceq 'Bearer' -and
                $Request.Headers.Authorization.Parameter -ceq $env:CLAUDE_WORKSPACES_STOP_REPLY_TOKEN
            contentType = $Request.Content.Headers.ContentType.ToString()
            contentLength = $Request.Content.Headers.ContentLength
            proxy = $this.Handler.UseProxy
            redirects = $this.Handler.AllowAutoRedirect
            credentials = $this.Handler.UseDefaultCredentials
            cookies = $this.Handler.UseCookies
            timeoutMs = $this.Timeout.TotalMilliseconds
            completion = $Completion.ToString()
            request = $Request.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        }
        [System.IO.File]::WriteAllText($env:ATTENTION_TEST_RELAY_MARKER, (
            ConvertTo-Json -InputObject $observed -Depth 4 -Compress
        ), [System.Text.UTF8Encoding]::new($false))
        if ($env:ATTENTION_TEST_FAIL_RELAY -eq 'yes') { throw 'PRIVATE_RELAY_ERROR' }
        $task = [pscustomobject]@{}
        Add-Member -InputObject $task -MemberType ScriptMethod -Name Wait -Value {
            param($TimeoutMs)
            return $TimeoutMs -eq 750
        }
        Add-Member -InputObject $task -MemberType ScriptMethod -Name GetAwaiter -Value { return $this }
        Add-Member -InputObject $task -MemberType ScriptMethod -Name GetResult -Value {
            $response = [System.Net.Http.HttpResponseMessage]::new([System.Net.HttpStatusCode]::Found)
            $response.Content = [System.Net.Http.StringContent]::new('PRIVATE_RELAY_DECISION')
            return $response
        }
        return $task
    }
    Add-Member -InputObject $client -MemberType ScriptMethod -Name Dispose -Value {}
    return $client
}
`;

describeOnWindows("attention hook PowerShell script", () => {
  before(async function () {
    this.timeout(WARMUP_TIMEOUT_MS);
    // Pay the cold powershell.exe + System.Net.Http load once; failures are ignored so the real tests still assert.
    await new Promise<void>((resolve) => {
      const child = spawn("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-Command", "Add-Type -AssemblyName System.Net.Http"
      ], { windowsHide: true, stdio: "ignore" });
      child.once("error", () => resolve());
      child.once("close", () => resolve());
    });
  });

  it("relays only the completed Stop reply to a bounded direct loopback client", async function () {
    this.timeout(COLD_PROCESS_TIMEOUT_MS);
    const testStart = Date.now();
    let failed = false;
    const channel = await mkdtemp(path.join(tmpdir(), "attention relay "));
    const environment = relayEnvironment(channel);
    const last_assistant_message = "Use `C:/café/☕.md`.\r\n```sh\r\nprintf 'λ'\r\n```\r\n😀 � \\ud800";
    try {
      const input = JSON.stringify({
        hook_event_name: "Stop", session_id: nativeReplySession, last_assistant_message,
        transcript_path: "PRIVATE_TRANSCRIPT", prompt: "PRIVATE_PROMPT", stop_hook_active: true
      }).replace("😀", "\\ud83d\\ude00");
      const result = await runHook(input, { ...environment, HTTPS_PROXY: "http://invalid.test:9" }, mockStopClient);
      assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
      const observation = JSON.parse(await readFile(environment.ATTENTION_TEST_RELAY_MARKER!, "utf8"));
      const { request, ...transport } = observation;
      assert.deepEqual(transport, {
        method: "POST", uri: "http://127.0.0.1:62001/stop", authorizationMatchesFixture: true,
        contentType: "application/json; charset=utf-8", contentLength: Buffer.byteLength(request),
        proxy: false, redirects: false, credentials: false, cookies: false, timeoutMs: 750,
        completion: "ResponseHeadersRead"
      });
      assert.deepEqual(JSON.parse(request), { hook_event_name: "Stop", session_id: nativeReplySession, last_assistant_message });
      const signal = (await readdir(channel)).find(name => name.endsWith(".signal.json"));
      assert.ok(signal);
      const activity = await readFile(path.join(channel, signal), "utf8");
      assert.doesNotMatch(activity, /PRIVATE_|last_assistant_message|café/u);
      assert.equal(JSON.parse(activity).hookEventName, "Stop");
    } catch (error) {
      failed = true;
      const { spawnStart, exit } = hookPhases;
      const phases = `phases (ms): setup-to-spawn=${spawnStart === undefined ? "n/a" : spawnStart - testStart}, ` +
        `spawn-to-exit=${spawnStart === undefined || exit === undefined ? "n/a (no exit)" : exit - spawnStart}, ` +
        `elapsed-so-far=${Date.now() - testStart}`;
      if (error instanceof Error) {
        error.message += `\n${phases}`;
        throw error;
      }
      throw new Error(`${String(error)}\n${phases}`, { cause: error });
    } finally {
      const cleanupStart = Date.now();
      await rm(channel, { recursive: true, force: true });
      if (failed) console.log(`relay failure: cleanup (rm) took ${Date.now() - cleanupStart}ms`);
    }
  });

  it("sends a qualified gap for missing or inadmissible text and reports activity if relaying fails", async function () {
    this.timeout(25_000);
    const channel = await mkdtemp(path.join(tmpdir(), "attention relay gaps "));
    const environment = relayEnvironment(channel);
    const marker = environment.ATTENTION_TEST_RELAY_MARKER!;
    try {
      const envelope = { hook_event_name: "Stop", session_id: nativeReplySession };
      const values = [undefined, ["in a list"], " \r\n", "nul\0byte", "\ud800", "☕".repeat(44_000)];
      const malformedUtf8 = Buffer.concat([
        Buffer.from(`{"hook_event_name":"Stop","session_id":"${nativeReplySession}","last_assistant_message":"invalid`),
        Buffer.from([0xff]),
        Buffer.from('"}')
      ]);
      const inputs = [...values.map(last_assistant_message => ({ ...envelope, last_assistant_message })), malformedUtf8];
      for (const input of inputs) {
        const result = await runHook(input, { ...environment, ATTENTION_TEST_FAIL_RELAY: "yes" }, mockStopClient);
        assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
        const { request } = JSON.parse(await readFile(marker, "utf8"));
        assert.deepEqual(JSON.parse(request), { hook_event_name: "Stop", session_id: nativeReplySession });
        await rm(marker);
      }
      assert.equal((await readdir(channel)).filter(name => name.endsWith(".signal.json")).length, inputs.length);
    } finally {
      await rm(channel, { recursive: true, force: true });
    }
  });

  it("does not relay unqualified events or malformed per-launch credentials", async function () {
    this.timeout(25_000);
    const channel = await mkdtemp(path.join(tmpdir(), "attention relay reject "));
    const environment = relayEnvironment(channel);
    const stop = { hook_event_name: "Stop", session_id: nativeReplySession, last_assistant_message: "PRIVATE_REPLY" };
    try {
      for (const [payload, overrides] of [
        [{ ...stop, hook_event_name: "Notification" }, {}],
        [{ ...stop, agent_id: "worker-1" }, {}],
        [{ ...stop, agent_id: null }, {}],
        [{ ...stop, session_id: "invalid-session" }, {}],
        [stop, { CLAUDE_WORKSPACES_STOP_REPLY_PORT: "65536" }],
        [stop, { CLAUDE_WORKSPACES_STOP_REPLY_PORT: "80/elsewhere" }],
        [stop, { CLAUDE_WORKSPACES_STOP_REPLY_TOKEN: "B".repeat(64) }]
      ] as const) {
        const result = await runHook(payload, { ...environment, ...overrides }, mockStopClient);
        assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
        assert.equal((await readdir(channel)).includes("relay.json"), false);
      }
    } finally {
      await rm(channel, { recursive: true, force: true });
    }
  });

  it("marks only the native lifecycle events that represent a clear", async function () {
    this.timeout(PROCESS_TIMEOUT_MS);
    const channel = await mkdtemp(path.join(tmpdir(), "attention clear "));
    try {
      const environment = {
        CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel, CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1"
      };
      for (const payload of [
        { hook_event_name: "SessionEnd", reason: "clear", expected: true },
        { hook_event_name: "SessionStart", source: "clear", expected: true },
        { hook_event_name: "SessionEnd", reason: "other", expected: undefined },
        { hook_event_name: "SessionStart", source: "resume", expected: undefined },
        { hook_event_name: "UserPromptSubmit", source: "clear", expected: undefined }
      ]) {
        const { expected, ...input } = payload;
        const result = await runHook({ session_id: "claude-session-1", ...input }, environment);
        assert.equal(result.exitCode, 0, result.stderr);
        const [file] = await readdir(channel);
        assert.ok(file);
        const signalPath = path.join(channel, file);
        assert.equal(JSON.parse(await readFile(signalPath, "utf8")).clearLifecycle, expected);
        await rm(signalPath);
      }
    } finally {
      await rm(channel, { recursive: true, force: true });
    }
  });

  it("preserves generation metadata for paired starts and confirmed child completions", async function () {
    this.timeout(10_000);
    const channel = await mkdtemp(path.join(tmpdir(), "attention generation "));
    try {
      for (const hook_event_name of ["SubagentStart", "TurnComplete"]) {
        const result = await runHook({ session_id: "claude-session-1", hook_event_name, agent_id: "agent-1",
          agent_generation: "worker-uuid.1", completion_reporter_ready: true,
          completion_reason: "answer", is_aborted: false }, {
          CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel, CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1"
        });
        assert.equal(result.exitCode, 0, result.stderr);
      }
      const values = await Promise.all((await readdir(channel)).map(async file =>
        JSON.parse(await readFile(path.join(channel, file), "utf8"))));
      assert.equal(values.length, 2);
      assert(values.every(value => value.agentGeneration === "worker-uuid.1" && value.agentId === "agent-1"));
    } finally { await rm(channel, { recursive: true, force: true }); }
  });
  it("rejects malformed generation metadata without publishing a signal", async function () {
    this.timeout(15_000);
    const channel = await mkdtemp(path.join(tmpdir(), "attention invalid generation "));
    try {
      for (const agent_generation of [null, 42, "", "with space", "x\n", "non-ascii-é", "a".repeat(129)]) {
        const result = await runHook({ session_id: "claude-session-1", hook_event_name: "SubagentStart",
          agent_id: "agent-1", agent_generation }, {
          CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel, CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1"
        });
        assert.equal(result.exitCode, 1);
        assert.match(result.stderr, /Hook payload is invalid/u);
        assert.deepEqual(await readdir(channel), []);
      }
    } finally { await rm(channel, { recursive: true, force: true }); }
  });
  it("classifies malformed JSON as invalid payload without leaking input or writing files", async function () {
    this.timeout(PROCESS_TIMEOUT_MS);
    const channel = await mkdtemp(path.join(tmpdir(), "attention malformed JSON "));
    try {
      for (const payload of ["{", '{"secret":"PRIVATE_RESPONSE"']) {
        const result = await runHook(payload, {
          CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel,
          CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1"
        });
        assert.equal(result.exitCode, 1);
        assert.match(result.stderr, /Hook payload is invalid/u);
        assert.doesNotMatch(result.stderr, /PRIVATE_RESPONSE|Signal write failed/u);
        assert.deepEqual(await readdir(channel), []);
      }
    } finally { await rm(channel, { recursive: true, force: true }); }
  });

  it("publishes confirmed parent and agent completion without response content", async function () {
    this.timeout(30_000);
    const channel = await mkdtemp(path.join(tmpdir(), "attention confirmed completion "));
    try {
      for (const agent_id of [undefined, "agent-1"]) {
        const result = await runHook({
          session_id: "claude-session-1", hook_event_name: "TurnComplete", agent_id,
          completion_reporter_ready: true, completion_reason: "aborted", is_aborted: true,
          answer: "PRIVATE_RESPONSE", transcript_path: "PRIVATE_PATH"
        }, {
          CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel,
          CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1"
        });
        assert.equal(result.exitCode, 0, result.stderr);
      }
      const files = await readdir(channel);
      assert.equal(files.length, 2);
      const signals = await Promise.all(files.map(async (file) => {
        const json = await readFile(path.join(channel, file), "utf8");
        assert.doesNotMatch(json, /PRIVATE|answer|transcript_path/);
        return JSON.parse(json);
      }));
      assert.deepEqual(signals.map((value) => value.agentId).sort(), ["agent-1", undefined].sort());
      for (const value of signals) {
        assert.equal(value.completionReporterReady, true);
        assert.equal(value.completionReason, "aborted");
        assert.equal(value.isAborted, true);
      }
    } finally {
      await rm(channel, { recursive: true, force: true });
    }
  });

  it("correlates reporter readiness to the current Claude session", async function () {
    this.timeout(30_000);
    const channel = await mkdtemp(path.join(tmpdir(), "attention reporter readiness "));
    try {
      for (const readiness of ["claude-session-1", "previous-session"]) {
        const result = await runHook({ session_id: "claude-session-1", hook_event_name: "UserPromptSubmit" }, {
          CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel,
          CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1",
          CLAUDE_WORKSPACES_COMPLETION_SESSION: readiness
        });
        assert.equal(result.exitCode, 0, result.stderr);
      }
      const values = await Promise.all((await readdir(channel)).map(async (file) =>
        JSON.parse(await readFile(path.join(channel, file), "utf8"))));
      assert.deepEqual(values.map((value) => value.completionReporterReady).sort(), [false, true]);
    } finally {
      await rm(channel, { recursive: true, force: true });
    }
  });
  it("recovers a stop signal after a transient filesystem sharing violation", async function () {
    this.timeout(PROCESS_TIMEOUT_MS);
    const channel = await mkdtemp(path.join(tmpdir(), "attention retry "));
    try {
      const result = await runHook({
        session_id: "claude-session-1", hook_event_name: "SubagentStop", agent_id: "agent-1"
      }, {
        CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel,
        CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1",
        ATTENTION_TEST_RETRY_MARKER: path.join(channel, "retry-observed")
      }, lockSignalFile(true));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const files = await readdir(channel);
      const signalFiles = files.filter((name) => name.endsWith(".signal.json"));
      assert.equal(signalFiles.length, 1);
      assert.equal(files.some((name) => name.endsWith(".tmp")), false);
      const raw = await readFile(path.join(channel, signalFiles[0]!), "utf8");
      assert.equal(raw, await readFile(path.join(channel, "retry-observed"), "utf8"));
      const written = JSON.parse(raw);
      assert.equal(written.hookEventName, "SubagentStop");
      assert.equal(written.agentId, "agent-1");
    } finally {
      await rm(channel, { recursive: true, force: true });
    }
  });

  it("reports exhausted publication retries without leaking signal data", async function () {
    this.timeout(PROCESS_TIMEOUT_MS);
    const channel = await mkdtemp(path.join(tmpdir(), "attention persistent retry "));
    try {
      const result = await runHook({
        session_id: "private-session", hook_event_name: "SubagentStop", agent_id: "private-agent",
        last_assistant_message: "private response"
      }, {
        CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel,
        CLAUDE_WORKSPACES_SESSION_ID: "private-managed-session",
        ATTENTION_TEST_RETRY_MARKER: path.join(channel, "retry-observed")
      }, lockSignalFile(false));
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /Signal write failed after 3 attempts/u);
      assert.doesNotMatch(result.stderr, /private|attention persistent retry/u);
      assert.equal((await readdir(channel)).some((name) => name.endsWith(".signal.json")), false);
    } finally {
      await rm(channel, { recursive: true, force: true });
    }
  });

  for (const hookEventName of ["SubagentStart", "SubagentStop"]) {
    it(`rejects malformed ${hookEventName} identities without writing signals`, async function () {
      this.timeout(30_000);
      const channel = await mkdtemp(path.join(tmpdir(), "attention invalid agent "));
      try {
        for (const agent_id of [undefined, " ", 5]) {
          const result = await runHook({
            session_id: "claude-session-1", hook_event_name: hookEventName, agent_id
          }, {
            CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel,
            CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1"
          });
          assert.notEqual(result.exitCode, 0);
          assert.match(result.stderr, /Hook payload is invalid/u);
          assert.deepEqual(await readdir(channel), []);
        }
      } finally {
        await rm(channel, { recursive: true, force: true });
      }
    });

    it(`reports ${hookEventName} with the agent identity and no transcript content`, async function () {
      this.timeout(PROCESS_TIMEOUT_MS);
      const channel = await mkdtemp(path.join(tmpdir(), "attention agent lifecycle "));
      try {
        const result = await runHook({
          session_id: "claude-session-1", hook_event_name: hookEventName,
          agent_id: "agent-1", agent_type: "general-purpose",
          last_assistant_message: "private response", agent_transcript_path: "private path"
        }, {
          CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel,
          CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1"
        });
        assert.equal(result.exitCode, 0, result.stderr);
        const files = await readdir(channel);
        assert.equal(files.length, 1);
        const raw = await readFile(path.join(channel, files[0]!), "utf8");
        const signal = JSON.parse(raw);
        assert.equal(signal.agentId, "agent-1");
        assert.equal(signal.hookEventName, hookEventName);
        assert.doesNotMatch(raw, /private/u);
      } finally {
        await rm(channel, { recursive: true, force: true });
      }
    });
  }

  it("writes one atomic signal correlated to both managed and Claude session ids", async function () {
    // Losing either identity makes one host unable to safely route concurrent session activity.
    this.timeout(PROCESS_TIMEOUT_MS);
    const parent = await mkdtemp(path.join(tmpdir(), "attention hook success "));
    const channel = path.join(parent, "host channel");
    await mkdir(channel);
    try {
      const result = await runHook({
        session_id: "claude-session-1",
        hook_event_name: "Notification",
        notification_type: "permission_prompt"
      }, {
        CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel,
        CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1"
      });

      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const files = await readdir(channel);
      assert.equal(files.filter((name) => name.endsWith(".signal.json")).length, 1);
      assert.equal(files.some((name) => name.endsWith(".tmp")), false);
      const signalName = files.find((name) => name.endsWith(".signal.json"));
      assert.ok(signalName);
      const signal = JSON.parse(await readFile(path.join(channel, signalName), "utf8"));
      assert.deepEqual({
        schemaVersion: signal.schemaVersion,
        managedSessionId: signal.managedSessionId,
        claudeSessionId: signal.claudeSessionId,
        hookEventName: signal.hookEventName,
        notificationType: signal.notificationType
      }, {
        schemaVersion: 1,
        managedSessionId: "managed-session-1",
        claudeSessionId: "claude-session-1",
        hookEventName: "Notification",
        notificationType: "permission_prompt"
      });
      assert.match(signal.createdAt, /^\d{4}-\d{2}-\d{2}T/u);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("ignores subagent Stop events instead of marking the parent session waiting", async function () {
    // Settings hooks also run in subagents, so their Stop must not change the parent session state.
    this.timeout(PROCESS_TIMEOUT_MS);
    const parent = await mkdtemp(path.join(tmpdir(), "attention hook subagent stop "));
    const channel = path.join(parent, "host channel");
    await mkdir(channel);
    try {
      const result = await runHook({
        session_id: "claude-session-1",
        hook_event_name: "Stop",
        agent_id: "subagent-1",
        agent_type: "general-purpose"
      }, {
        CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel,
        CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1"
      });

      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.deepEqual(await readdir(channel), []);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("still reports a subagent notification that genuinely needs input", async function () {
    this.timeout(PROCESS_TIMEOUT_MS);
    const parent = await mkdtemp(path.join(tmpdir(), "attention hook subagent input "));
    const channel = path.join(parent, "host channel");
    await mkdir(channel);
    try {
      const result = await runHook({
        session_id: "claude-session-1",
        hook_event_name: "Notification",
        notification_type: "agent_needs_input",
        agent_id: "subagent-1",
        agent_type: "general-purpose"
      }, {
        CLAUDE_WORKSPACES_ATTENTION_CHANNEL: channel,
        CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1"
      });

      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const files = await readdir(channel);
      assert.equal(files.filter((name) => name.endsWith(".signal.json")).length, 1);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("fails loudly when the extension host channel was removed", async function () {
    // An orphaned PTY must expose the channel-deletion race instead of silently losing activity.
    this.timeout(PROCESS_TIMEOUT_MS);
    const parent = await mkdtemp(path.join(tmpdir(), "attention hook removed "));
    const missingChannel = path.join(parent, "removed channel");
    try {
      const result = await runHook({
        session_id: "claude-session-1",
        hook_event_name: "Stop"
      }, {
        CLAUDE_WORKSPACES_ATTENTION_CHANNEL: missingChannel,
        CLAUDE_WORKSPACES_SESSION_ID: "managed-session-1"
      });

      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /attention channel is unavailable/i);
      assert.equal((await readdir(parent)).length, 0);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("fails loudly when Claude scrubs the routing environment", async function () {
    // Environment scrubbing otherwise produces a silent feature failure with no signal to inspect.
    this.timeout(PROCESS_TIMEOUT_MS);
    const result = await runHook({
      session_id: "claude-session-1",
      hook_event_name: "UserPromptSubmit"
    }, {
      CLAUDE_WORKSPACES_ATTENTION_CHANNEL: undefined,
      CLAUDE_WORKSPACES_SESSION_ID: undefined
    });

    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /attention channel environment is unavailable/i);
  });
});
