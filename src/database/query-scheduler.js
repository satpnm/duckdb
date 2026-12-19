export class QueryQueueError extends Error {
  code;
  constructor(code) {
    const messages = {
      QUEUE_FULL: 'The database query queue is full',
      SESSION_LIMIT: 'The database query-session limit has been reached',
      SHUTTING_DOWN: 'The database is shutting down',
    };
    super(messages[code] ?? 'The database is unavailable');
    this.code = code;
  }
}
export class QueryScheduler {
  concurrency;
  queueLimit;
  queue = [];
  idleWaiters = new Set();
  active = 0;
  exclusive = false;
  accepting = true;
  constructor(concurrency, queueLimit) {
    this.concurrency = concurrency;
    this.queueLimit = queueLimit;
  }
  get status() {
    return {
      active: this.active,
      queued: this.queue.length,
      accepting: this.accepting,
      maintenance: this.exclusive,
    };
  }
  async acquire(signal) {
    signal?.throwIfAborted();
    if (!this.accepting) throw new QueryQueueError('SHUTTING_DOWN');
    if (!this.exclusive && this.active < this.concurrency) return this.admit();
    if (this.queue.length >= this.queueLimit) throw new QueryQueueError('QUEUE_FULL');
    return new Promise((resolve, reject) => {
      const abort = () => {
        const index = this.queue.indexOf(waiter);
        if (index >= 0) this.queue.splice(index, 1);
        waiter.reject(signal?.reason);
      };
      const cleanup = () => signal?.removeEventListener('abort', abort);
      const waiter = {
        grant: () => {
          cleanup();
          resolve(this.admit());
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      };
      this.queue.push(waiter);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  tryExclusive() {
    if (this.active > 0 || this.exclusive || this.queue.length > 0) return undefined;
    this.exclusive = true;
    return () => {
      this.exclusive = false;
      this.advance();
    };
  }
  stop() {
    this.accepting = false;
    for (const waiter of this.queue.splice(0)) waiter.reject(new QueryQueueError('SHUTTING_DOWN'));
  }
  async idle(signal) {
    signal?.throwIfAborted();
    if (this.active === 0 && !this.exclusive) return;
    await new Promise((resolve, reject) => {
      const complete = () => {
        this.idleWaiters.delete(complete);
        signal?.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        this.idleWaiters.delete(complete);
        reject(signal?.reason);
      };
      this.idleWaiters.add(complete);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  admit() {
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.advance();
    };
  }
  advance() {
    while (this.accepting && !this.exclusive && this.active < this.concurrency && this.queue.length > 0) {
      this.queue.shift()?.grant();
    }
    if (this.active === 0 && !this.exclusive) {
      for (const complete of this.idleWaiters) complete();
    }
  }
}
