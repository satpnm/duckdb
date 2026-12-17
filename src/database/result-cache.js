export class ResultCache {
  #results = new Map();
  #bytes = 0;
  #ownerBytes = new Map();

  constructor(config) {
    this.maxBytes = config.MAX_TOTAL_RESULT_CACHE_MB * 1048576;
    this.maxOwnerBytes = config.MAX_SESSION_RESULT_CACHE_MB * 1048576;
    this.retention = config.QUERY_RESULT_RETENTION_MINUTES * 60000;
  }

  remember(owner, sessionId, result) {
    this.sweep();
    const bytes = Buffer.byteLength(JSON.stringify(result));
    if (bytes > Math.min(this.maxBytes, this.maxOwnerBytes)) return;
    for (const [key, entry] of this.#results) {
      if ((this.#ownerBytes.get(owner) ?? 0) + bytes <= this.maxOwnerBytes) break;
      if (owner === entry.owner) this.delete(owner, key);
    }
    while (this.#bytes + bytes > this.maxBytes) {
      const [key, entry] = this.#results.entries().next().value;
      this.delete(entry.owner, key);
    }
    this.#results.set(result.queryId, {
      owner,
      sessionId,
      result,
      bytes,
      expires: Date.now() + this.retention,
    });
    this.#bytes += bytes;
    this.#ownerBytes.set(owner, (this.#ownerBytes.get(owner) ?? 0) + bytes);
  }

  read(owner, id) {
    const entry = this.#results.get(id);
    if (!entry || owner !== entry.owner) return;
    if (entry.expires <= Date.now()) {
      this.delete(owner, id);
      return;
    }
    return entry.result;
  }

  delete(owner, id) {
    const entry = this.#results.get(id);
    if (!entry || owner !== entry.owner) return false;
    this.#results.delete(id);
    this.#bytes -= entry.bytes;
    const remaining = this.#ownerBytes.get(owner) - entry.bytes;
    if (remaining) this.#ownerBytes.set(owner, remaining);
    else this.#ownerBytes.delete(owner);
    return true;
  }

  clear(owner, sessionId) {
    for (const [id, entry] of this.#results) {
      if (entry.owner === owner && (!sessionId || entry.sessionId === sessionId)) this.delete(owner, id);
    }
  }

  sweep() {
    const now = Date.now();
    for (const [id, entry] of this.#results) {
      if (entry.expires <= now) this.delete(entry.owner, id);
    }
  }
}
