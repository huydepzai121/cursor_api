import type { AccountConfig } from "./accounts-config.js";

export type AcquiredAccount = {
  account: AccountConfig;
  release: () => void;
};

export class AccountPoolError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "account_not_found"
      | "no_accounts"
      | "queue_timeout",
  ) {
    super(message);
    this.name = "AccountPoolError";
  }
}

type QueueEntry = {
  resolve: (value: AcquiredAccount) => void;
  reject: (reason: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
};

type AccountState = {
  config: AccountConfig;
  active: number;
  queue: QueueEntry[];
};

export class AccountPool {
  private readonly accounts: Map<string, AccountState> = new Map();
  private roundRobinIndex = 0;

  constructor(accounts: AccountConfig[]) {
    for (const config of accounts) {
      this.accounts.set(config.id, { config, active: 0, queue: [] });
    }
  }

  /**
   * Acquire an account slot. If accountId is specified, use that account.
   * Otherwise, select the least-busy enabled account.
   * Returns a promise that resolves when a slot is available.
   */
  acquire(opts?: {
    accountId?: string;
    timeoutMs?: number;
  }): Promise<AcquiredAccount> {
    const { accountId, timeoutMs } = opts ?? {};

    // Resolve target account
    let state: AccountState | undefined;

    if (accountId) {
      state = this.accounts.get(accountId);
      if (!state || !state.config.enabled) {
        return Promise.reject(
          new AccountPoolError(
            `Account not found: ${accountId}`,
            "account_not_found",
          ),
        );
      }
    } else {
      state = this.selectLeastBusy();
      if (!state) {
        return Promise.reject(
          new AccountPoolError("No available accounts", "no_accounts"),
        );
      }
    }

    // Try immediate dispatch
    if (state.active < state.config.maxConcurrent) {
      state.active++;
      const release = this.createRelease(state);
      return Promise.resolve({ account: state.config, release });
    }

    // Queue the request
    return new Promise<AcquiredAccount>((resolve, reject) => {
      const entry: QueueEntry = { resolve, reject };

      if (typeof timeoutMs === "number" && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          const idx = state.queue.indexOf(entry);
          if (idx !== -1) {
            state.queue.splice(idx, 1);
            reject(
              new AccountPoolError(
                "Queue timeout — all accounts busy",
                "queue_timeout",
              ),
            );
          }
        }, timeoutMs);
      }

      state.queue.push(entry);
    });
  }

  private selectLeastBusy(): AccountState | undefined {
    const enabled = [...this.accounts.values()].filter(
      (s) => s.config.enabled,
    );
    if (enabled.length === 0) return undefined;

    // Find minimum load
    let minLoad = Infinity;
    for (const s of enabled) {
      const load = s.active + s.queue.length;
      if (load < minLoad) minLoad = load;
    }

    // Collect ties
    const ties = enabled.filter((s) => s.active + s.queue.length === minLoad);

    // Round-robin among ties
    const selected = ties[this.roundRobinIndex % ties.length];
    this.roundRobinIndex = (this.roundRobinIndex + 1) % ties.length;
    return selected;
  }

  private createRelease(state: AccountState): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.active--;
      this.dispatch(state);
    };
  }

  private dispatch(state: AccountState): void {
    while (state.queue.length > 0 && state.active < state.config.maxConcurrent) {
      const entry = state.queue.shift()!;
      if (entry.timer) clearTimeout(entry.timer);
      state.active++;
      const release = this.createRelease(state);
      entry.resolve({ account: state.config, release });
    }
  }
}
