export class CheckpointManager {
  config;
  checkpoint;
  onError;
  timer;
  periodic;
  stopped = false;
  retries = 0;
  state;
  writes = 0;
  lastSuccess;
  lastAttempt;
  nextAttempt;
  durationMs;
  successes = 0;
  failures = 0;
  deferrals = 0;
  completedAttempts = [];
  scheduledReason;
  onState = () => {};
  constructor(config, checkpoint, onError) {
    this.config = config;
    this.checkpoint = checkpoint;
    this.onError = onError;
    this.state = config.DUCKDB_READ_ONLY ? 'disabled' : 'idle';
  }
  get status() {
    return {
      state: this.state,
      lastSuccess: this.lastSuccess,
      lastAttempt: this.lastAttempt,
      nextAttempt: this.nextAttempt,
      durationMs: this.durationMs,
      pendingWrites: this.writes,
      successes: this.successes,
      failures: this.failures,
      deferrals: this.deferrals,
    };
  }
  get history() {
    return this.completedAttempts.slice();
  }
  start() {
    if (!this.config.AUTO_CHECKPOINT_ENABLED || this.config.DUCKDB_READ_ONLY || this.periodic) return;
    this.periodic = setInterval(() => {
      if (this.writes > 0) this.schedule(0, 'periodic');
    }, this.config.CHECKPOINT_INTERVAL_SECONDS * 1000);
    this.periodic.unref();
  }
  committedWrite() {
    if (this.config.DUCKDB_READ_ONLY) return;
    this.writes++;
    if (this.config.AUTO_CHECKPOINT_ENABLED && this.config.CHECKPOINT_AFTER_WRITE) {
      const wait =
        this.writes >= this.config.CHECKPOINT_WRITE_THRESHOLD
          ? 0
          : this.config.CHECKPOINT_DEBOUNCE_SECONDS * 1000;
      this.schedule(wait, 'write');
    }
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearInterval(this.periodic);
    this.timer = undefined;
    this.periodic = undefined;
    this.nextAttempt = undefined;
  }
  async run(reason = 'manual') {
    if (this.config.DUCKDB_READ_ONLY) return 'disabled';
    if (this.state === 'running') return 'deferred';
    this.state = 'running';
    this.lastAttempt = new Date().toISOString();
    const started = performance.now();
    const writes = this.writes;
    let outcome = 'failed';
    this.onState('checkpoint.started', { reason, startedAt: this.lastAttempt });
    try {
      if (!(await this.checkpoint())) {
        this.deferrals++;
        this.state = outcome = 'deferred';
        this.schedule(this.config.CHECKPOINT_RETRY_DELAY_SECONDS * 1000, reason);
        return 'deferred';
      }
      this.durationMs = Math.round(performance.now() - started);
      this.lastSuccess = new Date().toISOString();
      this.state = outcome = 'completed';
      this.successes++;
      this.writes = Math.max(0, this.writes - writes);
      this.retries = 0;
      clearTimeout(this.timer);
      this.timer = undefined;
      this.nextAttempt = undefined;
      if (this.writes > 0 && this.config.AUTO_CHECKPOINT_ENABLED) this.schedule(0, 'write');
      return 'completed';
    } catch (error) {
      this.state = 'failed';
      this.failures++;
      this.onError(error);
      if (this.retries < this.config.CHECKPOINT_MAX_RETRIES) {
        this.schedule(this.config.CHECKPOINT_RETRY_DELAY_SECONDS * 1000 * 2 ** this.retries++, 'retry');
      }
      throw error;
    } finally {
      const attempt = {
        reason,
        state: outcome,
        at: this.lastAttempt,
        durationMs: Math.round(performance.now() - started),
      };
      this.completedAttempts.unshift(attempt);
      if (this.completedAttempts.length > 100) this.completedAttempts.pop();
      this.onState(`checkpoint.${this.state}`, attempt);
    }
  }
  schedule(ms, reason) {
    if (this.stopped || this.state === 'running') return;
    const next = Date.now() + ms;
    const debounce = reason === 'write' && this.scheduledReason === 'write' && ms > 0;
    if (!debounce && this.timer && this.nextAttempt && Date.parse(this.nextAttempt) <= next) return;
    clearTimeout(this.timer);
    this.nextAttempt = new Date(next).toISOString();
    this.scheduledReason = reason;
    if (this.state === 'idle' || this.state === 'completed') this.state = 'scheduled';
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.nextAttempt = undefined;
      void this.run(reason).catch(() => {});
    }, ms);
    this.timer.unref();
  }
}
