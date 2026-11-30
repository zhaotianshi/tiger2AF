// Google Authenticator's migration QR encodes a protobuf MigrationPayload.
// Its repeated field 1 holds OtpParameters (secret, name, issuer, algorithm, digits, type).
function* fields(bytes) {
  let position = 0;
  function readVarint() {
    let value = 0;
    for (let shift = 0; shift < 70 && position < bytes.length; shift += 7) {
      const byte = bytes[position++];
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new Error('Invalid protobuf integer');
  }
  while (position < bytes.length) {
    const tag = readVarint();
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (!field || field > 0x1fffffff) throw new Error('Invalid protobuf field');
    if (wire === 0) {
      yield [field, readVarint()];
      continue;
    }
    let length;
    if (wire === 2) length = readVarint();
    else if (wire === 1) length = 8;
    else if (wire === 5) length = 4;
    else throw new Error('Invalid protobuf wire type');
    if (length > bytes.length - position) throw new Error('Truncated protobuf');
    if (wire === 2) yield [field, bytes.subarray(position, position + length)];
    position += length;
  }
}

function toBase32(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let buffer = 0;
  let result = '';
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(buffer >>> bits) & 31];
    }
  }
  if (bits) result += alphabet[(buffer << (5 - bits)) & 31];
  return result;
}

export function readGoogleTransfer(encoded) {
  if (!encoded || encoded.length > 8192) throw new Error('Invalid transfer data');
  const binary = atob(encoded.replaceAll(' ', '+').replaceAll('-', '+').replaceAll('_', '/'));
  const accounts = [];
  let batchSize = 1;
  for (const [field, value] of fields(Uint8Array.from(binary, (char) => char.charCodeAt(0)))) {
    if (field === 1 && value instanceof Uint8Array) accounts.push(value);
    if (field === 3) batchSize = value;
  }
  if (!accounts.length) throw new Error('Missing account');
  if (batchSize > 1 || accounts.length > 1) return { error: '请在 Google 验证器导出时只勾选一个账号，再扫描。' };

  const entry = new Map(fields(accounts[0]));
  if (entry.get(6) !== 2 || ![0, 1].includes(entry.get(4) ?? 0) || ![0, 1].includes(entry.get(5) ?? 0)) {
    return { error: '此条目需要使用 6 位、基于时间、SHA-1 的验证码。' };
  }
  const bytes = entry.get(1);
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 640) throw new Error('Invalid secret');
  const decode = new TextDecoder('utf-8', { fatal: true });
  return { secret: toBase32(bytes), label: decode.decode(entry.get(2)).trim(), issuer: decode.decode(entry.get(3)).trim() };
}
