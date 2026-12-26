import assert from "node:assert/strict";
import { test } from "node:test";
import { containsIpAddress, isIpAddress } from "./workspaceTabTitle.ts";

test("recognizes complete IPv4 and IPv6 addresses, including bracketed and zoned forms", () => {
  for (const value of [
    "118.31.169.7",
    "0.0.0.0",
    "255.255.255.255",
    "001.002.003.004",
    "::",
    "::1",
    "fe80::1",
    "2001:db8:85a3::8a2e:370:7334",
    "1:2:3:4:5:6:7:8",
    "1:2:3:4:5:6:192.0.2.1",
    "::ffff:192.0.2.1",
    "[2001:db8::1]",
    "[fe80::1%en0]",
    "fe80::1%en0",
  ]) {
    assert.equal(isIpAddress(value), true, value);
  }
});

test("rejects partial, invalid and non-address titles", () => {
  for (const value of [
    "",
    "project",
    "118.31.169",
    "118.31.169.256",
    "118.31.169.7.1",
    "v1.2.3.4",
    "118.31.169.7:22",
    "2001:db8::1::2",
    "2001:db8:85a3:0:0:8a2e:370",
    "1:2:3:4:5:6:7:8::",
    "1:2:3:4:5:6:7:192.0.2.1",
    "gggg::1",
    "2001:db8::1%",
  ]) {
    assert.equal(isIpAddress(value), false, value);
  }
});

test("finds addresses inside workspace tab titles without matching prefixes or hostnames", () => {
  for (const value of [
    "118.31.169.7",
    "SFTP · 118.31.169.7",
    "prod（118.31.169.169）",
    "root@118.31.169.7:22",
    "主机 [2001:db8::1]:22",
    "地址：2001:db8:85a3::8a2e:370:7334",
  ]) {
    assert.equal(containsIpAddress(value), true, value);
  }
  for (const value of [
    "project",
    "staging-observability-archive-01.example.test",
    "118.31.169.7.example.test",
    "version 1.2.3.999",
    "SFTP · Aliyun",
  ]) {
    assert.equal(containsIpAddress(value), false, value);
  }
});
