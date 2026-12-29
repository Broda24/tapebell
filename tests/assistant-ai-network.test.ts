import assert from "node:assert/strict";
import type { LookupAddress } from "node:dns";
import test from "node:test";
import {
  createPublicLookup,
  isPrivateAddress,
  isPublicAddress,
  type DnsAddressResolver,
} from "../apps/api/src/assistant/network";

function runLookup(
  lookup: ReturnType<typeof createPublicLookup>,
  hostname: string,
  options: { all?: boolean } = {},
): Promise<{
  error: NodeJS.ErrnoException | null;
  address: string | LookupAddress[];
  family?: number;
}> {
  return new Promise((resolve) => {
    lookup(hostname, options, (error, address, family) =>
      resolve({ error, address, family }),
    );
  });
}

test("address guard blocks private, internal, reserved and invalid hosts", () => {
  const blocked = [
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "100.127.255.254",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "192.0.0.1",
    "192.0.2.1",
    "192.88.99.1",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd12::1",
    "fe80::1",
    "fec0::1",
    "ff02::1",
    "100::1",
    "2001:db8::1",
    "2001:2::1",
    "2001:10::1",
    "2001::1",
    "2002::1",
    "64:ff9b::7f00:1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "3fff::1",
    "fe80::1%eth0",
    "not-an-ip",
    "",
  ];
  for (const address of blocked) {
    assert.equal(isPrivateAddress(address), true, address);
    assert.equal(isPublicAddress(address), false, address);
  }
});

test("address guard allows public IPv4, IPv6 and mapped public IPv4", () => {
  const allowed = [
    "1.1.1.1",
    "8.8.8.8",
    "93.184.216.34",
    "100.63.255.255",
    "100.128.0.1",
    "172.15.255.255",
    "172.32.0.1",
    "192.169.0.1",
    "198.17.0.1",
    "198.20.0.1",
    "2001:4860:4860::8888",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
    "::ffff:808:808",
  ];
  for (const address of allowed) {
    assert.equal(isPrivateAddress(address), false, address);
    assert.equal(isPublicAddress(address), true, address);
  }
});

test("socket lookup validates the current DNS answer and blocks private targets", async () => {
  let calls = 0;
  const resolver: DnsAddressResolver = (_hostname, options, callback) => {
    calls++;
    assert.equal(options.all, true);
    assert.equal(options.verbatim, true);
    callback(null, [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.7", family: 4 },
    ]);
  };
  const lookup = createPublicLookup(resolver);
  const result = await runLookup(lookup, "api.example.com", { all: true });
  assert.equal(calls, 1);
  assert.ok(result.error);
  assert.equal(result.error.code, "EACCES");
  assert.equal(result.address, "");
});

test("socket lookup rejects rebinding to a private answer on a later connection", async () => {
  const answers = [
    [{ address: "93.184.216.34", family: 4 }],
    [{ address: "127.0.0.1", family: 4 }],
  ];
  const resolver: DnsAddressResolver = (_hostname, _options, callback) => {
    callback(null, answers.shift() ?? []);
  };
  const lookup = createPublicLookup(resolver);
  const first = await runLookup(lookup, "api.example.com");
  assert.equal(first.error, null);
  assert.equal(first.address, "93.184.216.34");
  assert.equal(first.family, 4);

  const second = await runLookup(lookup, "api.example.com");
  assert.ok(second.error);
  assert.equal(second.error.code, "EACCES");
  assert.equal(second.address, "");
});

test("socket lookup returns only validated public addresses for both lookup modes", async () => {
  const publicAnswers = [
    { address: "2606:4700:4700::1111", family: 6 },
    { address: "93.184.216.34", family: 4 },
  ];
  const resolver: DnsAddressResolver = (_hostname, _options, callback) => {
    callback(null, publicAnswers);
  };
  const lookup = createPublicLookup(resolver);

  const all = await runLookup(lookup, "api.example.com", { all: true });
  assert.equal(all.error, null);
  assert.deepEqual(all.address, publicAnswers);

  const one = await runLookup(lookup, "api.example.com");
  assert.equal(one.error, null);
  assert.equal(one.address, "2606:4700:4700::1111");
  assert.equal(one.family, 6);
});

test("socket lookup fails closed on resolver errors and empty answers", async () => {
  const failedResolver: DnsAddressResolver = (
    _hostname,
    _options,
    callback,
  ) => {
    const error = new Error("resolver failed") as NodeJS.ErrnoException;
    error.code = "EAI_AGAIN";
    callback(error, []);
  };
  const failed = await runLookup(
    createPublicLookup(failedResolver),
    "api.example.com",
  );
  assert.ok(failed.error);
  assert.equal(failed.error.code, "EAI_AGAIN");

  const emptyResolver: DnsAddressResolver = (_hostname, _options, callback) => {
    callback(null, []);
  };
  const empty = await runLookup(
    createPublicLookup(emptyResolver),
    "api.example.com",
  );
  assert.ok(empty.error);
  assert.equal(empty.error.code, "ENOTFOUND");
});
