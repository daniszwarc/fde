import { test } from "node:test";
import assert from "node:assert/strict";
import { assertPublicUrl, isPublicIp } from "../src/netguard.ts";

test("isPublicIp: public addresses", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "104.18.0.1", "172.32.0.1", "172.15.255.255", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
    assert.equal(isPublicIp(ip), true, ip);
  }
});

test("isPublicIp: loopback, private, link-local, metadata, CGNAT, multicast, reserved", () => {
  for (const ip of [
    "127.0.0.1", "127.255.255.254", "0.0.0.0", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "100.127.255.255", "224.0.0.1", "239.255.255.255", "255.255.255.255", "198.18.0.1", "192.0.0.1",
  ]) assert.equal(isPublicIp(ip), false, ip);
});

test("isPublicIp: IPv6 loopback, unique-local, link-local, multicast, documentation and mapped/embedded private v4", () => {
  for (const ip of [
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "2001:db8::1", "2002:7f00:1::1",
    "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "64:ff9b::7f00:1", "0:0:0:0:0:ffff:7f00:1",
  ]) assert.equal(isPublicIp(ip), false, ip);
});

test("isPublicIp: garbage is not public", () => {
  for (const ip of ["", "not-an-ip", "999.1.1.1", "1.2.3", "1.2.3.4.5", "::g", "1::2::3"]) assert.equal(isPublicIp(ip), false, ip);
});

const resolveTo = (...addrs: string[]) => async () => addrs;

test("assertPublicUrl accepts a public https URL and returns it parsed", async () => {
  const u = await assertPublicUrl("https://example.com/careers?x=1", resolveTo("93.184.216.34"));
  assert.equal(u.hostname, "example.com");
});

test("assertPublicUrl blocks non-http schemes, credentials and odd ports", async () => {
  const ok = resolveTo("93.184.216.34");
  await assert.rejects(assertPublicUrl("file:///etc/passwd", ok), /only http/);
  await assert.rejects(assertPublicUrl("ftp://example.com/", ok), /only http/);
  await assert.rejects(assertPublicUrl("javascript:alert(1)", ok), /only http|not a valid/);
  await assert.rejects(assertPublicUrl("https://user:pw@example.com/", ok), /credentials/);
  await assert.rejects(assertPublicUrl("http://example.com:8080/", ok), /non-standard port/);
  await assert.rejects(assertPublicUrl("not a url", ok), /not a valid URL/);
  await assertPublicUrl("https://example.com:443/", ok); // explicit default port is fine
});

test("assertPublicUrl blocks hosts that resolve to private space, even if only ONE address is private", async () => {
  await assert.rejects(assertPublicUrl("https://evil.example/", resolveTo("127.0.0.1")), /non-public address \(127\.0\.0\.1\)/);
  await assert.rejects(assertPublicUrl("https://evil.example/", resolveTo("93.184.216.34", "10.0.0.5")), /10\.0\.0\.5/);
  await assert.rejects(assertPublicUrl("https://evil.example/", resolveTo("169.254.169.254")), /non-public/);
});

test("assertPublicUrl blocks literal IPs without any DNS lookup, and unresolvable hosts", async () => {
  const neverCalled = async () => { throw new Error("DNS must not be consulted for literal IPs"); };
  await assert.rejects(assertPublicUrl("http://127.0.0.1/", neverCalled), /non-public/);
  await assert.rejects(assertPublicUrl("http://[::1]/", neverCalled), /non-public/);
  await assert.rejects(assertPublicUrl("http://169.254.169.254/latest/meta-data/", neverCalled), /non-public/);
  await assert.rejects(assertPublicUrl("https://nxdomain.example/", async () => { throw new Error("ENOTFOUND"); }), /could not resolve/);
  await assert.rejects(assertPublicUrl("https://empty.example/", async () => []), /could not resolve/);
});
