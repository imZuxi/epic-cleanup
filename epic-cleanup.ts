import readline from "readline";

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function ask(q: string): Promise<string> {
  return new Promise((r) => rl.question(q, r));
}

const BASE = "https://friends-public-service-prod.ol.epicgames.com";
const ACCOUNT_BASE = "https://account-public-service-prod.ol.epicgames.com";
const OAUTH_URL = `${ACCOUNT_BASE}/account/api/oauth/token`;

const CLIENT = "98f7e42c2e3a4f86a74eb43fbb41ed39:0a2449a2-001a-451e-afec-3e812901c4d7";
const CLIENT_BASIC = btoa(CLIENT);

interface Friend {
  accountId: string;
  displayName?: string;
  created: string;
  favorite: boolean;
}

interface FriendsSummary {
  friends: Friend[];
}

interface AccountInfo {
  id: string;
  displayName: string;
}

interface OAuthToken {
  access_token: string;
  account_id: string;
  displayName: string;
  expires_at: string;
}

interface DeviceAuthResponse {
  verification_uri: string;
  verification_uri_complete: string;
  user_code: string;
  device_code: string;
  interval: number;
  expires_in: number;
}

interface PresenceEntry {
  accountId: string;
  status: string;
  last_online?: string;
}

async function getClientToken(): Promise<string> {
  const res = await fetch(OAUTH_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${CLIENT_BASIC}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Client credentials failed (${res.status}): ${text}`);
  }
  const data = await res.json();
  return data.access_token;
}

async function startDeviceAuth(clientToken: string): Promise<DeviceAuthResponse> {
  const res = await fetch(
    `${ACCOUNT_BASE}/account/api/oauth/deviceAuthorization`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientToken}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "",
    }
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Device auth start failed (${res.status}): ${text}`);
  }
  return res.json();
}

async function pollDeviceAuth(deviceCode: string, interval: number): Promise<OAuthToken> {
  while (true) {
    await Bun.sleep(interval * 1000);
    const res = await fetch(OAUTH_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${CLIENT_BASIC}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: `grant_type=device_code&device_code=${encodeURIComponent(deviceCode)}`,
    });

    if (res.ok) {
      return res.json();
    }

    const data = await res.json();
    if (data.errorCode === "errors.com.epicgames.account.oauth.authorization_pending") {
      process.stdout.write(".");
      continue;
    }
    throw new Error(`Device auth failed: ${data.errorMessage || JSON.stringify(data)}`);
  }
}

async function getFriends(token: string, accountId: string): Promise<Friend[]> {
  const res = await fetch(
    `${BASE}/friends/api/v1/${accountId}/summary`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to fetch friends (${res.status}): ${text}`);
  }
  const data: FriendsSummary = await res.json();
  return data.friends;
}

async function getLastOnline(
  token: string,
  accountIds: string[]
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const chunks: string[][] = [];
  for (let i = 0; i < accountIds.length; i += 100) {
    chunks.push(accountIds.slice(i, i + 100));
  }
  for (const chunk of chunks) {
    const params = chunk.map((id) => `accountId=${id}`).join("&");
    const res = await fetch(
      `https://presence-public-service-prod.ol.epicgames.com/presence/api/v1/_/${chunk[0]}/last-online?${params}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (res.ok) {
      const entries: PresenceEntry[] = await res.json();
      if (Array.isArray(entries)) {
        for (const e of entries) {
          if (e.last_online) map.set(e.accountId, e.last_online);
        }
      } else if (typeof entries === "object") {
        for (const [id, info] of Object.entries(entries as Record<string, any>)) {
          if (Array.isArray(info)) {
            const latest = info.sort((a: any, b: any) =>
              new Date(b.last_online).getTime() - new Date(a.last_online).getTime()
            )[0];
            if (latest?.last_online) map.set(id, latest.last_online);
          } else if (info?.last_online) {
            map.set(id, info.last_online);
          }
        }
      }
    }
  }
  return map;
}

async function resolveDisplayNames(
  token: string,
  accountIds: string[]
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const chunks: string[][] = [];
  for (let i = 0; i < accountIds.length; i += 100) {
    chunks.push(accountIds.slice(i, i + 100));
  }
  for (const chunk of chunks) {
    const params = chunk.map((id) => `accountId=${id}`).join("&");
    const res = await fetch(
      `${ACCOUNT_BASE}/account/api/public/account?${params}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (res.ok) {
      const accounts: AccountInfo[] = await res.json();
      for (const acc of accounts) {
        map.set(acc.id, acc.displayName);
      }
    }
  }
  return map;
}

async function removeFriend(
  token: string,
  accountId: string,
  friendId: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(
    `${BASE}/friends/api/v1/${accountId}/friends/${friendId}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (res.ok || res.status === 204) return { ok: true };
  const text = await res.text();
  return { ok: false, error: `${res.status}: ${text}` };
}

async function killSession(token: string): Promise<void> {
  await fetch(
    `${ACCOUNT_BASE}/account/api/oauth/sessions/kill/${token}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    }
  );
}

function formatDate(dateStr: string | undefined): string {
  if (!dateStr) return "Unknown";
  const d = new Date(dateStr);
  const now = Date.now();
  const diffDays = Math.floor((now - d.getTime()) / (1000 * 60 * 60 * 24));
  const dateFormatted = d.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  if (diffDays === 0) return `${dateFormatted} (today)`;
  if (diffDays === 1) return `${dateFormatted} (yesterday)`;
  if (diffDays < 30) return `${dateFormatted} (${diffDays} days ago)`;
  if (diffDays < 365) return `${dateFormatted} (${Math.floor(diffDays / 30)} months ago)`;
  return `${dateFormatted} (${Math.floor(diffDays / 365)}y ago)`;
}

async function main() {
  console.log("=== Epic Games Friends List Cleanup ===\n");

  console.log("Getting client token...");
  let clientToken: string;
  try {
    clientToken = await getClientToken();
  } catch (e: any) {
    console.error("Failed:", e.message);
    rl.close();
    return;
  }

  console.log("Starting device login...\n");
  let deviceAuth: DeviceAuthResponse;
  try {
    deviceAuth = await startDeviceAuth(clientToken);
  } catch (e: any) {
    console.error("Failed:", e.message);
    rl.close();
    return;
  }

  console.log("Open this URL in your browser:\n");
  console.log(`  ${deviceAuth.verification_uri_complete}\n`);
  console.log(`  Or go to: ${deviceAuth.verification_uri}`);
  console.log(`  Code: ${deviceAuth.user_code}\n`);

  await ask("Log in and approve, then press Enter...");

  console.log("Verifying");
  let tokenData: OAuthToken;
  try {
    tokenData = await pollDeviceAuth(deviceAuth.device_code, deviceAuth.interval || 5);
    console.log(`\nAuthenticated as: ${tokenData.displayName}\n`);
  } catch (e: any) {
    console.error("\nAuth failed:", e.message);
    rl.close();
    return;
  }

  const token = tokenData.access_token;
  const accountId = tokenData.account_id;

  console.log("Fetching friends list...");
  let friends: Friend[];
  try {
    friends = await getFriends(token, accountId);
  } catch (e: any) {
    console.error("Failed to fetch friends:", e.message);
    await killSession(token);
    rl.close();
    return;
  }

  console.log(`Found ${friends.length} friends.`);
  console.log("Resolving display names...");

  const allIds = friends.map((f) => f.accountId);
  const idsWithoutNames = friends.filter((f) => !f.displayName).map((f) => f.accountId);

  const [nameMap, lastOnlineMap] = await Promise.all([
    idsWithoutNames.length > 0
      ? resolveDisplayNames(token, idsWithoutNames)
      : Promise.resolve(new Map<string, string>()),
    getLastOnline(token, allIds),
  ]);

  const enriched = friends.map((f) => ({
    ...f,
    displayName: f.displayName || nameMap.get(f.accountId) || f.accountId,
    lastOnline: lastOnlineMap.get(f.accountId),
  }));

  // Sort by last online — unknown/oldest first so you see inactive people first
  enriched.sort((a, b) => {
    if (!a.lastOnline && !b.lastOnline) return 0;
    if (!a.lastOnline) return -1;
    if (!b.lastOnline) return 1;
    return new Date(a.lastOnline).getTime() - new Date(b.lastOnline).getTime();
  });

  const isGarbageName = (name: string) =>
    /^[0-9a-f]{20,}$/.test(name) || /^HiddenID[A-Z0-9]+$/.test(name);

  let hitlist = new Set<string>();
  try {
    const hitlistFile = await Bun.file("hitlist.txt").text();
    hitlist = new Set(
      hitlistFile.split("\n").map((l) => l.trim()).filter(Boolean)
    );
    console.log(`Loaded hitlist: ${hitlist.size} names`);
  } catch {
    console.log("No hitlist.txt found, skipping.");
  }

  const isAutoRemove = (name: string) =>
    isGarbageName(name) || hitlist.has(name);

  const autoRemove = enriched.filter((f) => isAutoRemove(f.displayName));
  const manual = enriched.filter((f) => !isAutoRemove(f.displayName));

  if (autoRemove.length > 0) {
    console.log(`\nAuto-removing ${autoRemove.length} unresolved/hidden accounts first...\n`);
    let autoRemoved = 0;
    let autoFailed = 0;
    for (const f of autoRemove) {
      const result = await removeFriend(token, accountId, f.accountId);
      if (result.ok) {
        autoRemoved++;
        console.log(`  ✓ Removed ${f.displayName}`);
      } else {
        if (result.error?.includes("429") || result.error?.includes("throttl")) {
          console.log(`  ⏳ Rate limited, waiting 30s...`);
          await Bun.sleep(30000);
          const retry = await removeFriend(token, accountId, f.accountId);
          if (retry.ok) {
            autoRemoved++;
            console.log(`  ✓ Removed ${f.displayName} (retry)`);
          } else {
            autoFailed++;
            console.log(`  ✗ Failed: ${f.displayName} — ${retry.error}`);
          }
        } else {
          autoFailed++;
          console.log(`  ✗ Failed: ${f.displayName} — ${result.error}`);
        }
      }
      await Bun.sleep(3000);
    }
    console.log(`\nAuto-remove done! Removed: ${autoRemoved}, Failed: ${autoFailed}`);
  }

  console.log(`\nNow going through ${manual.length} named friends one by one.`);
  console.log("For each friend: [k] keep, [r] remove, [q] quit\n");
  console.log("-".repeat(60));

  const toRemove: typeof enriched = [];
  const toKeep: typeof enriched = [];

  for (let i = 0; i < manual.length; i++) {
    const f = manual[i];
    const progress = `[${i + 1}/${manual.length}]`;
    const fav = f.favorite ? " ★" : "";

    console.log(`\n${progress} ${f.displayName}${fav}`);
    console.log(`  Added:       ${formatDate(f.created)}`);
    console.log(`  Last online: ${formatDate(f.lastOnline)}`);

    let choice = "";
    while (choice !== "k" && choice !== "r" && choice !== "q") {
      choice = (await ask("  (k)eep / (r)emove / (q)uit? ")).trim().toLowerCase();
    }

    if (choice === "q") {
      console.log("\nStopped early. Only processing decisions made so far.");
      break;
    }

    if (choice === "r") {
      toRemove.push(f);
    } else {
      toKeep.push(f);
    }
  }

  if (toRemove.length === 0) {
    console.log("\nNothing to remove!");
    await killSession(token);
    rl.close();
    return;
  }

  console.log(`\n${"=".repeat(60)}`);
  console.log(`\nSummary:`);
  console.log(`  Keeping:  ${toKeep.length}`);
  console.log(`  Removing: ${toRemove.length}\n`);

  console.log("Will remove:");
  for (const f of toRemove) {
    console.log(`  - ${f.displayName}`);
  }

  const confirm = (await ask(`\nProceed with removal? (yes/no): `)).trim().toLowerCase();
  if (confirm !== "yes" && confirm !== "y") {
    console.log("Cancelled. No changes made.");
    await killSession(token);
    rl.close();
    return;
  }

  console.log("\nRemoving friends...");
  let removed = 0;
  let failed = 0;

  for (const f of toRemove) {
    const result = await removeFriend(token, accountId, f.accountId);
    if (result.ok) {
      removed++;
      console.log(`  ✓ Removed ${f.displayName}`);
    } else {
      // Rate limited — wait longer and retry once
      if (result.error?.includes("429") || result.error?.includes("throttl")) {
        console.log(`  ⏳ Rate limited, waiting 30s...`);
        await Bun.sleep(30000);
        const retry = await removeFriend(token, accountId, f.accountId);
        if (retry.ok) {
          removed++;
          console.log(`  ✓ Removed ${f.displayName} (retry)`);
        } else {
          failed++;
          console.log(`  ✗ Failed: ${f.displayName} — ${retry.error}`);
        }
      } else {
        failed++;
        console.log(`  ✗ Failed: ${f.displayName} — ${result.error}`);
      }
    }
    await Bun.sleep(3000);
  }

  console.log(`\nDone! Removed: ${removed}, Failed: ${failed}, Kept: ${toKeep.length}`);

  await killSession(token);
  console.log("Session killed.");
  rl.close();
}

main();
