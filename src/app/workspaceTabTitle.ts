const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const IPV4_IN_TEXT = /(?:^|[^0-9.])((?:\d{1,3}\.){3}\d{1,3})(?=$|[^0-9.])/g;
const IPV6_GROUP = /^[0-9a-f]{1,4}$/i;

function isIpv4(value: string): boolean {
  return IPV4.test(value) && value.split(".").every((part) => Number(part) <= 255);
}

function ipv6GroupCount(section: string): number | null {
  if (!section) return 0;
  let count = 0;
  const parts = section.split(":");
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (!part) return null;
    if (index === parts.length - 1 && part.includes(".")) {
      if (!isIpv4(part)) return null;
      count += 2;
    } else if (IPV6_GROUP.test(part)) {
      count += 1;
    } else {
      return null;
    }
  }
  return count;
}

function isIpv6(value: string): boolean {
  let address = value;
  const zone = address.indexOf("%");
  if (zone >= 0) {
    if (zone === address.length - 1) return false;
    address = address.slice(0, zone);
  }
  if (!address.includes(":") || /[^0-9a-f:.]/i.test(address)) return false;
  const compressed = address.indexOf("::");
  if (compressed >= 0 && compressed !== address.lastIndexOf("::")) return false;
  if (compressed >= 0) {
    const left = address.slice(0, compressed);
    const right = address.slice(compressed + 2);
    if (left.endsWith(":") || right.startsWith(":")) return false;
    const leftCount = ipv6GroupCount(left);
    const rightCount = ipv6GroupCount(right);
    return leftCount !== null && rightCount !== null && leftCount + rightCount < 8;
  }
  if (address.startsWith(":") || address.endsWith(":")) return false;
  return ipv6GroupCount(address) === 8;
}

/** A bare IPv4/IPv6 address, optionally bracketed or carrying an IPv6 zone. */
export function isIpAddress(value: string): boolean {
  let label = value.trim();
  if (label.startsWith("[") && label.endsWith("]")) label = label.slice(1, -1);
  return isIpv4(label) || isIpv6(label);
}

/** Whether a tab label carries an IP address that should stay fully readable. */
export function containsIpAddress(value: string): boolean {
  IPV4_IN_TEXT.lastIndex = 0;
  for (const match of value.matchAll(IPV4_IN_TEXT)) {
    if (isIpv4(match[1]!)) return true;
  }
  return value.split(/[^0-9a-f:.%]+/i).some((token) => isIpAddress(token));
}
