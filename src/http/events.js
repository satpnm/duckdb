export class EventStreams {
  #streams = new Map();

  attach(owner, res) {
    let streams = this.#streams.get(owner);
    if (!streams) {
      streams = new Set();
      this.#streams.set(owner, streams);
    }
    if (streams.size >= 6) return false;
    streams.add(res);
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    res.write(': connected\n\n');
    const timer = setInterval(() => this.#write(res, ': heartbeat\n\n'), 15000);
    timer.unref();
    res.on('close', () => {
      clearInterval(timer);
      streams.delete(res);
      if (streams.size === 0 && this.#streams.get(owner) === streams) this.#streams.delete(owner);
    });
    return true;
  }

  publish(owner, event, detail) {
    const message = `event: ${event}\ndata: ${JSON.stringify(detail)}\n\n`;
    for (const stream of this.#streams.get(owner) ?? []) this.#write(stream, message);
  }

  broadcast(event, detail) {
    for (const owner of this.#streams.keys()) this.publish(owner, event, detail);
  }

  close(owner) {
    for (const stream of this.#streams.get(owner) ?? []) stream.end();
  }

  closeAll() {
    for (const owner of this.#streams.keys()) {
      this.publish(owner, 'application.shutdown', {});
      this.close(owner);
    }
  }

  #write(res, data) {
    if (!res.destroyed && !res.writableEnded && !res.write(data)) res.destroy();
  }
}
